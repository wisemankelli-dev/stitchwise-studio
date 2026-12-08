/**
 * One-time migration of the old browser-only project store.
 *
 * Before patterns belonged to the account, `api.getProjects()` read and wrote
 * `localStorage['stitchwise_projects']` — so whatever a customer saved lived in
 * one browser and was gone on another device or after clearing it. Anything
 * still sitting in that key is uploaded to the account once, and only then
 * removed locally.
 *
 * Idempotent twice over:
 *   1. a flag records that this browser has already migrated, so a second run
 *      does nothing at all;
 *   2. a project whose name is already on the account is skipped, so a retry
 *      after a half-finished run cannot create a duplicate.
 */

export const LEGACY_PROJECTS_KEY = 'stitchwise_projects';
export const LEGACY_PROJECTS_MIGRATED_KEY = 'stitchwise_projects_migrated';

export interface LegacyProjectMigration {
  /** How many legacy projects were uploaded to the account. */
  uploaded: number;
  /** How many were already on the account (or unusable) and were not sent. */
  skipped: number;
  /** True once the local copy has been removed. */
  cleared: boolean;
}

export interface LegacyProjectMigrationDeps {
  /** The raw `localStorage['stitchwise_projects']` value, or null. */
  readLegacy: () => string | null;
  /** Removes the local copy. */
  clearLegacy: () => void;
  /** True when this browser has already run the migration. */
  alreadyMigrated: () => boolean;
  /** Records that the migration ran. */
  markMigrated: () => void;
  /** Names of the projects already on the account. */
  accountNames: string[];
  /** Creates one project on the account. Throws when the server refuses. */
  create: (name: string, data: string) => Promise<unknown>;
}

/** Reads the legacy list, tolerating a corrupt or non-array value. */
function parseLegacy(raw: string | null): Record<string, unknown>[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(p => p && typeof p === 'object') : [];
  } catch {
    return [];
  }
}

export async function migrateLegacyProjects(
  deps: LegacyProjectMigrationDeps,
): Promise<LegacyProjectMigration> {
  const nothing: LegacyProjectMigration = { uploaded: 0, skipped: 0, cleared: false };

  if (deps.alreadyMigrated()) return nothing;

  const legacy = parseLegacy(deps.readLegacy());
  if (legacy.length === 0) {
    // Nothing to move — still record it so the check is not repeated forever.
    deps.markMigrated();
    return nothing;
  }

  const onAccount = new Set(deps.accountNames.filter(Boolean));
  let uploaded = 0;
  let skipped = 0;

  for (const project of legacy) {
    const name =
      typeof project.name === 'string' && project.name.trim()
        ? project.name.trim()
        : 'Untitled Pattern';

    if (onAccount.has(name)) {
      skipped += 1;
      continue;
    }

    // A throw here leaves the flag unset and the local copy in place, so the
    // next run retries instead of silently dropping her work.
    await deps.create(name, JSON.stringify(project));
    onAccount.add(name);
    uploaded += 1;
  }

  deps.markMigrated();
  deps.clearLegacy();
  return { uploaded, skipped, cleared: true };
}
