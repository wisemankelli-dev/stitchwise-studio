/**
 * "Your pattern is ready" — the buyer's delivery note.
 *
 * A purchase is fulfilled on the buyer's next login/signup (see
 * collageGrantDelivery.test.ts for the grant itself). Once the pattern has
 * actually landed, the buyer gets one email saying so, with a link to the
 * Pattern Library and the name of the pattern they bought.
 *
 * The rules this pins:
 *  - the note goes out once per purchase, never twice, even across logins;
 *  - no RESEND_API_KEY means it is skipped silently — the grant still lands;
 *  - a provider failure never un-grants the purchase, and the claim is released
 *    so a later login retries;
 *  - the copy carries the live www link and the buyer's pattern name, and never
 *    says "AI".
 *
 * Hermetic: a fake Prisma client, a fake CollageRepo and a stubbed `fetch`.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materializePendingPurchases } from "../domain/patternGrants";
import {
  GRANT_DATA_FILENAME,
  loadGrantData,
  resetGrantData,
} from "../infrastructure/data/patternGrantData";
import { PATTERN_LIBRARY_URL } from "../infrastructure/services/emailTemplates/patternReadyEmail";

const GRID_ID = "rainbow-trout";
const COLLAGE_ID = "rainbow-trout-collage";
const EMAIL = "buyer@example.com";
const USER = "user-1";

type FetchCall = { url: string; init: RequestInit };

function collagePayload() {
  return {
    layers: [
      {
        id: "bg",
        name: "Base Fabric",
        color: "#ffffff",
        pattern: "solid",
        x: 100,
        y: 100,
        width: 300,
        height: 300,
        rotation: 0,
        opacity: 1,
        zIndex: 0,
      },
    ],
    pieces: [],
    referenceArt: "data:image/png;base64,AAAA",
  };
}

function gridGrant(id: string, size: number) {
  return {
    id,
    name: "Rainbow Trout",
    gridSize: size,
    stitchCount: size * size,
    previewUrl: "",
    palette: [{ color: "#ffffff", count: size * size }],
    rows: Array.from({ length: size }, () => "0".repeat(size)),
  };
}

function stageAsset(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, GRANT_DATA_FILENAME),
    JSON.stringify({ version: 1, patterns: { [GRID_ID]: gridGrant(GRID_ID, 3) } }),
  );
  writeFileSync(join(dir, `${COLLAGE_ID}.json`), JSON.stringify(collagePayload()));
}

type FakePurchase = {
  id: string;
  email: string;
  patternId: string;
  granted: boolean;
  deliveryEmailedAt: Date | null;
};

function makePrisma(purchases: Array<{ id: string; email: string; patternId: string }>) {
  const state = {
    purchases: purchases.map<FakePurchase>((p) => ({
      ...p,
      granted: false,
      deliveryEmailedAt: null,
    })),
    patterns: [] as any[],
  };
  const prisma = {
    state,
    patternPurchase: {
      findMany: async ({ where }: any) =>
        state.purchases
          .filter((p) => p.email === where.email && p.granted === where.granted)
          .map((p) => ({ id: p.id, email: p.email, patternId: p.patternId })),
      update: async ({ where, data }: any) => {
        const purchase = state.purchases.find((p) => p.id === where.id)!;
        Object.assign(purchase, data);
        return purchase;
      },
      updateMany: async ({ where, data }: any) => {
        const matches = state.purchases.filter((p) => {
          if (where.id !== undefined && p.id !== where.id) return false;
          if (where.deliveryEmailedAt === null && p.deliveryEmailedAt !== null) return false;
          return true;
        });
        matches.forEach((p) => Object.assign(p, data));
        return { count: matches.length };
      },
    },
    embroideryPattern: {
      create: async ({ data }: any) => {
        state.patterns.push(data);
        return data;
      },
    },
  };
  return prisma as any;
}

function makeCollageRepo() {
  const projects: any[] = [];
  const repo = {
    projects,
    createProject: async (input: any) => {
      const project = { id: `project-${projects.length + 1}`, ...input };
      projects.push(project);
      return project;
    },
    getProject: async (id: string) => projects.find((p) => p.id === id) ?? null,
    listProjectsByUser: async (userId: string) => projects.filter((p) => p.userId === userId),
    updateProject: async () => {
      throw new Error("not used");
    },
    deleteProject: async () => undefined,
  };
  return repo as any;
}

function stubFetch(impl?: (call: FetchCall) => Promise<Response>): jest.Mock {
  const mock = jest.fn((url: string, init: RequestInit) => {
    return impl
      ? impl({ url, init })
      : Promise.resolve(new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }));
  });
  (global as unknown as { fetch: unknown }).fetch = mock;
  return mock;
}

function sentBody(fetchMock: jest.Mock, index = 0): Record<string, unknown> {
  const args = fetchMock.mock.calls[index] as [string, RequestInit];
  return JSON.parse(String(args[1].body)) as Record<string, unknown>;
}

const realFetch = global.fetch;
const realKey = process.env.RESEND_API_KEY;

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "pattern-ready-email-"));
  resetGrantData();
  process.env.RESEND_API_KEY = "re_test_key";
  jest.spyOn(console, "log").mockImplementation(() => undefined);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  resetGrantData();
  (global as unknown as { fetch: unknown }).fetch = realFetch;
  if (realKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = realKey;
  rmSync(scratch, { recursive: true, force: true });
});

function stagedGrantDir(): string {
  const dir = join(scratch, "grants");
  stageAsset(dir);
  loadGrantData({ env: { GRANT_DATA_DIR: dir }, cwd: scratch });
  return dir;
}

describe("pattern delivery note", () => {
  it("emails the buyer once, naming the pattern and linking the Pattern Library", async () => {
    stagedGrantDir();
    const fetchMock = stubFetch();
    const prisma = makePrisma([{ id: "p1", email: EMAIL, patternId: GRID_ID }]);

    const granted = await materializePendingPurchases(prisma, EMAIL, USER, makeCollageRepo());

    expect(granted).toBe(1);
    expect(prisma.state.patterns).toHaveLength(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = sentBody(fetchMock);
    expect(body.to).toEqual([EMAIL]);
    expect(String(body.subject)).toContain("Rainbow Trout");
    const text = String(body.text);
    expect(text).toContain("Rainbow Trout");
    expect(text).toContain(PATTERN_LIBRARY_URL);
    expect(PATTERN_LIBRARY_URL).toBe("https://www.stitchwisestudio.com/app/#/patterns");
    expect(text).toContain(EMAIL);
    // Owner rule since b173: no "AI" in customer-facing copy.
    expect(/\bAI\b/.test(String(body.subject))).toBe(false);
    expect(/\bAI\b/.test(text)).toBe(false);

    expect(prisma.state.purchases[0].deliveryEmailedAt).toBeInstanceOf(Date);
  });

  it("never sends a second note for the same purchase", async () => {
    stagedGrantDir();
    const fetchMock = stubFetch();
    const prisma = makePrisma([{ id: "p1", email: EMAIL, patternId: GRID_ID }]);
    const repo = makeCollageRepo();

    await materializePendingPurchases(prisma, EMAIL, USER, repo);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The sale is re-recorded as pending (a human re-runs the grant command).
    prisma.state.purchases[0].granted = false;
    await materializePendingPurchases(prisma, EMAIL, USER, repo);

    expect(prisma.state.purchases[0].granted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("skips the note silently when RESEND_API_KEY is absent — the grant still lands", async () => {
    stagedGrantDir();
    delete process.env.RESEND_API_KEY;
    const fetchMock = stubFetch();
    const prisma = makePrisma([{ id: "p1", email: EMAIL, patternId: GRID_ID }]);

    const granted = await materializePendingPurchases(prisma, EMAIL, USER, makeCollageRepo());

    expect(granted).toBe(1);
    expect(prisma.state.patterns).toHaveLength(1);
    expect(prisma.state.purchases[0].granted).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.state.purchases[0].deliveryEmailedAt).toBeNull();
  });

  it("a provider failure never fails the grant, and a later login retries", async () => {
    stagedGrantDir();
    let attempt = 0;
    const fetchMock = stubFetch(() => {
      attempt++;
      return attempt === 1
        ? Promise.resolve(new Response(JSON.stringify({ message: "nope" }), { status: 502 }))
        : Promise.resolve(new Response(JSON.stringify({ id: "msg_2" }), { status: 200 }));
    });
    const prisma = makePrisma([{ id: "p1", email: EMAIL, patternId: GRID_ID }]);
    const repo = makeCollageRepo();

    const granted = await materializePendingPurchases(prisma, EMAIL, USER, repo);

    expect(granted).toBe(1);
    expect(prisma.state.patterns).toHaveLength(1);
    expect(prisma.state.purchases[0].granted).toBe(true);
    // The claim was released, so the note is not lost.
    expect(prisma.state.purchases[0].deliveryEmailedAt).toBeNull();

    prisma.state.purchases[0].granted = false;
    await materializePendingPurchases(prisma, EMAIL, USER, repo);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(prisma.state.purchases[0].deliveryEmailedAt).toBeInstanceOf(Date);
  });

  it("names the collage for a collage purchase", async () => {
    stagedGrantDir();
    const fetchMock = stubFetch();
    const prisma = makePrisma([{ id: "p1", email: EMAIL, patternId: COLLAGE_ID }]);
    const repo = makeCollageRepo();

    await materializePendingPurchases(prisma, EMAIL, USER, repo);

    expect(repo.projects).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(sentBody(fetchMock).subject)).toContain("Rainbow Trout Collage");
  });
});
