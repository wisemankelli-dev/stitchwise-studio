/**
 * Migration of the old browser-only project store.
 *
 * `localStorage['stitchwise_projects']` used to be the only place a project
 * lived. It is uploaded to the account once — running the migration twice must
 * leave exactly one copy on the account, and the local copy goes only after the
 * upload succeeded.
 *
 * Hermetic: localStorage is jsdom's, `create` is a fake account.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LEGACY_PROJECTS_KEY,
  LEGACY_PROJECTS_MIGRATED_KEY,
  migrateLegacyProjects,
  type LegacyProjectMigrationDeps,
} from '../services/projectMigration';

const LEGACY = [
  { id: 'local-1', name: 'Snowflake bag charm', gridSize: '16x16 Grid' },
  { id: 'local-2', name: 'Teddy ornament', gridSize: '24x24 Grid' },
];

/** An account that lives only in this test. */
function makeAccount(names: string[] = []) {
  const account = new Map<string, string>(names.map(n => [n, '{}']));
  const create = vi.fn(async (name: string, data: string) => {
    account.set(name, data);
    return { id: `acc-${account.size}`, name };
  });
  return { account, create };
}

function deps(create: LegacyProjectMigrationDeps['create']): LegacyProjectMigrationDeps {
  return {
    readLegacy: () => localStorage.getItem(LEGACY_PROJECTS_KEY),
    clearLegacy: () => localStorage.removeItem(LEGACY_PROJECTS_KEY),
    alreadyMigrated: () => localStorage.getItem(LEGACY_PROJECTS_MIGRATED_KEY) !== null,
    markMigrated: () => localStorage.setItem(LEGACY_PROJECTS_MIGRATED_KEY, new Date().toISOString()),
    accountNames: [],
    create,
  };
}

describe('legacy project migration', () => {
  beforeEach(() => localStorage.clear());

  it('uploads the local projects, then removes the local copy', async () => {
    localStorage.setItem(LEGACY_PROJECTS_KEY, JSON.stringify(LEGACY));
    const { account, create } = makeAccount();

    const result = await migrateLegacyProjects(deps(create));

    expect(result).toEqual({ uploaded: 2, skipped: 0, cleared: true });
    expect([...account.keys()]).toEqual(['Snowflake bag charm', 'Teddy ornament']);
    // The whole project rides along in `data`, nothing is dropped.
    expect(JSON.parse(account.get('Snowflake bag charm') as string)).toMatchObject({
      id: 'local-1',
      gridSize: '16x16 Grid',
    });
    expect(localStorage.getItem(LEGACY_PROJECTS_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_PROJECTS_MIGRATED_KEY)).not.toBeNull();
  });

  it('runs twice and leaves exactly one copy', async () => {
    localStorage.setItem(LEGACY_PROJECTS_KEY, JSON.stringify(LEGACY));
    const { account, create } = makeAccount();

    await migrateLegacyProjects(deps(create));
    // Put the local copy back, as a stale tab or an older build could.
    localStorage.setItem(LEGACY_PROJECTS_KEY, JSON.stringify(LEGACY));
    const second = await migrateLegacyProjects(deps(create));

    expect(create).toHaveBeenCalledTimes(2); // the first run only
    expect(second.uploaded).toBe(0);
    expect(account.size).toBe(2);
  });

  it('does not re-upload a project the account already has', async () => {
    localStorage.setItem(LEGACY_PROJECTS_KEY, JSON.stringify(LEGACY));
    const { account, create } = makeAccount(['Snowflake bag charm']);

    const result = await migrateLegacyProjects({
      ...deps(create),
      accountNames: ['Snowflake bag charm'],
    });

    expect(result.uploaded).toBe(1);
    expect(result.skipped).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(account.size).toBe(2);
  });

  it('keeps the local copy when an upload fails, so the work is not lost', async () => {
    localStorage.setItem(LEGACY_PROJECTS_KEY, JSON.stringify(LEGACY));
    const create = vi.fn(async () => {
      throw new Error('offline');
    });

    await expect(migrateLegacyProjects(deps(create))).rejects.toThrow('offline');

    expect(localStorage.getItem(LEGACY_PROJECTS_KEY)).not.toBeNull();
    expect(localStorage.getItem(LEGACY_PROJECTS_MIGRATED_KEY)).toBeNull();
  });

  it('survives a corrupt or empty store', async () => {
    const { create } = makeAccount();

    localStorage.setItem(LEGACY_PROJECTS_KEY, '{not json');
    expect(await migrateLegacyProjects(deps(create))).toEqual({
      uploaded: 0,
      skipped: 0,
      cleared: false,
    });
    expect(create).not.toHaveBeenCalled();
  });
});
