/**
 * Pattern Library grant logic (fulfillment v2).
 *
 * When a buyer pays via the Stripe payment link, the lead records a
 * PatternPurchase row against the buyer's checkout email (via the admin
 * endpoint or the record-purchase script). The purchase is then materialized
 * into the buyer's account — an EmbroideryPattern in their Designer, or a
 * CollageProject in their Collage studio — the next time an account with that
 * email signs up or logs in.
 *
 * The recovered original grids live in the private grant asset loaded at boot
 * (see infrastructure/data/patternGrantData.ts — server-side only, never exposed
 * by the public GET /api/library/patterns endpoint and never committed).
 */
import type { PrismaClient } from "@prisma/client";
import type { StitchGrid, DmcUsage } from "./stitch/types";
import { serializeGrid, serializePalette } from "./stitch/patternDataModel";
import { closestDmcColor, hexToRgb } from "./stitch/dmcColors";
import {
  COLLAGE_GRANTS,
  getCollageGrant,
  getPatternGrants,
  grantKindOf,
} from "../infrastructure/data/patternGrantData";
import type { CollageRepo } from "../infrastructure/db/collageRepo";
import { isEmailConfigured, sendEmail } from "../infrastructure/services/emailService";
import { patternReadyEmail } from "../infrastructure/services/emailTemplates/patternReadyEmail";

const CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Expand a compact grant grid (rows of palette-index chars) into a full
 * StitchCell[][] with the original hex colors. Empty recovery artifacts were
 * mapped to #ffffff at generation time, so the result matches the previews.
 */
export function expandGrantGrid(
  rows: string[],
  palette: { color: string; count: number }[],
): StitchGrid {
  return rows.map((row) => {
    const cells = new Array(row.length);
    for (let c = 0; c < row.length; c++) {
      const idx = CHARS.indexOf(row[c]);
      if (idx < 0 || idx >= palette.length) {
        throw new Error(`patternGrants: invalid palette index "${row[c]}"`);
      }
      cells[c] = { color: palette[idx].color };
    }
    return cells;
  });
}

/**
 * Build the DmcUsage palette for a granted pattern: exact per-color stitch
 * counts (derived from the grid) + nearest DMC thread code/name for the key.
 * Keeps the original hex so the chart renders exactly like the previews.
 */
export function grantPaletteToDmc(
  grid: StitchGrid,
): DmcUsage[] {
  const counts = new Map<string, number>();
  for (const row of grid) {
    for (const cell of row) {
      const color = cell.color.toLowerCase();
      counts.set(color, (counts.get(color) ?? 0) + 1);
    }
  }
  const usage: DmcUsage[] = [];
  for (const [hex, count] of counts) {
    const [r, g, b] = hexToRgb(hex);
    const dmc = closestDmcColor(r, g, b);
    usage.push({ code: dmc.code, name: dmc.name, hex, count });
  }
  usage.sort((a, b) => b.count - a.count);
  return usage;
}

/** Marker written into a granted collage's data JSON so a re-grant is detectable. */
export interface CollageGrantMarker {
  grantId: string;
  grantEmail: string;
}

function readGrantId(data: string | null | undefined): string | null {
  try {
    const parsed = JSON.parse(data || "{}");
    return typeof parsed?.grantId === "string" ? parsed.grantId : null;
  } catch {
    return null;
  }
}

/** Grant one grid pattern into the buyer's Designer. Returns true when it landed. */
async function grantGridPattern(
  prisma: PrismaClient,
  purchase: { patternId: string; email: string },
  userId: string,
): Promise<boolean> {
  const grant = getPatternGrants()[purchase.patternId];
  if (!grant) {
    console.error({ event: "pattern_grant_unknown", patternId: purchase.patternId, email: purchase.email });
    return false;
  }
  const grid = expandGrantGrid(grant.rows, grant.palette);
  const palette = grantPaletteToDmc(grid);
  const stitchCount = grid.reduce((s, row) => s + row.length, 0);
  await prisma.embroideryPattern.create({
    data: {
      name: grant.name,
      userId,
      gridData: serializeGrid(grid),
      gridSize: grant.gridSize,
      dmcPalette: serializePalette(palette),
      stitchCount,
      previewUrl: grant.previewUrl || null,
      prompt: "Purchased from the StitchWise Pattern Library",
      visibility: "PRIVATE",
    },
  });
  return true;
}

/**
 * Grant one collage into the buyer's Collage studio.
 *
 * Idempotent: a buyer who already owns a project carrying this grant's id is not
 * given a second one (re-recording a sale after a successful grant must not
 * duplicate the project). `layers` must be non-empty — the studio wipes the
 * canvas when it loads a project with no layers — so a payload without layers is
 * skipped and the purchase stays pending for a later login.
 */
async function grantCollageProject(
  collageRepo: CollageRepo | undefined,
  purchase: { patternId: string; email: string },
  userId: string,
): Promise<boolean> {
  if (!collageRepo) {
    console.error({ event: "collage_grant_repo_missing", patternId: purchase.patternId, userId });
    return false;
  }
  const def = COLLAGE_GRANTS[purchase.patternId];
  const payload = getCollageGrant(purchase.patternId);
  if (!def || !payload || !Array.isArray(payload.layers) || payload.layers.length === 0) {
    console.error({ event: "collage_grant_payload_missing", patternId: purchase.patternId, userId });
    return false;
  }

  const existing = (await collageRepo.listProjectsByUser(userId)).find(
    (project) => readGrantId(project.data) === purchase.patternId,
  );
  if (existing) {
    console.log({
      event: "collage_grant_already_present",
      patternId: purchase.patternId,
      userId,
      projectId: existing.id,
    });
    return true;
  }

  const marker: CollageGrantMarker = { grantId: purchase.patternId, grantEmail: purchase.email };
  await collageRepo.createProject({
    name: def.name,
    data: JSON.stringify({ ...payload, ...marker }),
    width: 300,
    height: 300,
    userId,
  });
  return true;
}

/** The customer-facing name of a purchasable pattern, or null when unknown. */
export function grantPatternName(patternId: string): string | null {
  const grid = getPatternGrants()[patternId];
  if (grid) return grid.name;
  const collage = COLLAGE_GRANTS[patternId];
  return collage ? collage.name : null;
}

/**
 * True once we know `PatternPurchase.deliveryEmailedAt` exists in the database
 * this process opened.
 *
 * The deploy ships a seed database that can be older than the schema (a publish
 * resets the live DB to the seed, and the migration is not run at boot), so the
 * column is added additively on first use. Failure is not fatal: the update that
 * follows simply throws, is caught by the caller, and the grant stands.
 */
let deliveryColumnReady = false;

async function ensureDeliveryColumn(prisma: PrismaClient): Promise<void> {
  if (deliveryColumnReady) return;
  const raw = (prisma as unknown as { $executeRawUnsafe?: (sql: string) => Promise<unknown> })
    .$executeRawUnsafe;
  if (typeof raw === "function") {
    try {
      await raw.call(
        prisma,
        'ALTER TABLE "PatternPurchase" ADD COLUMN "deliveryEmailedAt" DATETIME',
      );
    } catch {
      // Already there (the normal case) — nothing to do.
    }
  }
  deliveryColumnReady = true;
}

/**
 * Send the "your pattern is ready" note for one fulfilled purchase.
 *
 * Exactly once per purchase: the row is claimed (`deliveryEmailedAt` set) before
 * the provider is called, so two logins racing each other cannot both send. If
 * the provider refuses, the claim is released so a later login retries.
 *
 * Never throws and never blocks the grant: no RESEND_API_KEY means the note is
 * skipped silently (email is simply not configured), and any failure here is
 * logged and swallowed.
 */
export async function sendPatternReadyEmail(
  prisma: PrismaClient,
  purchase: { id: string; email: string; patternId: string },
): Promise<boolean> {
  if (!isEmailConfigured()) return false;
  try {
    await ensureDeliveryColumn(prisma);

    const claim = await prisma.patternPurchase.updateMany({
      where: { id: purchase.id, deliveryEmailedAt: null },
      data: { deliveryEmailedAt: new Date() },
    });
    if (!claim || claim.count === 0) return false; // already sent

    const { subject, text } = patternReadyEmail({
      patternName: grantPatternName(purchase.patternId) ?? "your pattern",
      email: purchase.email,
    });
    const result = await sendEmail({ to: purchase.email, subject, text });

    if (!result.ok) {
      await prisma.patternPurchase
        .updateMany({ where: { id: purchase.id }, data: { deliveryEmailedAt: null } })
        .catch(() => undefined);
      console.error({
        event: "pattern_ready_email_failed",
        patternId: purchase.patternId,
        reason: result.reason,
      });
      return false;
    }

    console.log({
      event: "pattern_ready_email_sent",
      patternId: purchase.patternId,
      email: purchase.email,
    });
    return true;
  } catch (err) {
    console.error({
      event: "pattern_ready_email_error",
      patternId: purchase.patternId,
      error: String(err),
    });
    return false;
  }
}

/**
 * Materialize any pending purchases for a user's email into the buyer's studios:
 * grid patterns become EmbroideryPattern records in the Designer, collages become
 * CollageProject records in the Collage studio.
 *
 * Safe to call on every login/signup, on pattern list and on collage list — it is
 * a no-op when there are no pending purchases. Never throws (grant failures are
 * logged, not fatal to auth), and one bad grant never blocks the others.
 *
 * The purchase's `kind` is derived from the grant registries (`grantKindOf`), so
 * no database column is needed. The one column this path does use,
 * `deliveryEmailedAt`, is added on first use (see `ensureDeliveryColumn`) and is
 * only ever read through an explicit `select`, so a restored database snapshot
 * that predates it still grants normally.
 */
export async function materializePendingPurchases(
  prisma: PrismaClient,
  email: string,
  userId: string,
  collageRepo?: CollageRepo,
): Promise<number> {
  try {
    const pending = await prisma.patternPurchase.findMany({
      where: { email: email.toLowerCase().trim(), granted: false },
      // Explicit columns only: a restored seed database can be older than the
      // schema, and selecting `*` would fail on a column it has not got.
      select: { id: true, email: true, patternId: true },
    });
    if (pending.length === 0) return 0;
    let granted = 0;
    for (const purchase of pending) {
      try {
        const kind = grantKindOf(purchase.patternId);
        if (!kind) {
          console.error({
            event: "pattern_grant_unknown",
            patternId: purchase.patternId,
            email: purchase.email,
          });
          continue;
        }
        const landed =
          kind === "COLLAGE"
            ? await grantCollageProject(collageRepo, purchase, userId)
            : await grantGridPattern(prisma, purchase, userId);
        if (!landed) continue;
        await prisma.patternPurchase.update({
          where: { id: purchase.id },
          data: { granted: true },
        });
        granted++;
        console.log({
          event: "pattern_granted",
          kind,
          patternId: purchase.patternId,
          email: purchase.email,
          userId,
        });
        // "Your pattern is ready" — once per purchase, after it has landed.
        // Failure here is logged and swallowed: it never un-grants a purchase.
        await sendPatternReadyEmail(prisma, purchase);
      } catch (err) {
        console.error({
          event: "pattern_grant_item_error",
          patternId: purchase.patternId,
          error: String(err),
        });
      }
    }
    return granted;
  } catch (err) {
    console.error({ event: "pattern_grant_error", error: String(err) });
    return 0;
  }
}
