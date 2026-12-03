/**
 * Personal-data handling.
 *
 * Write-ahead registry: before Cutline stores anything tied to an account
 * (working copy, undo copy, a ballot, "saved by"), it records
 * cutline:account:<accountId>. The weekly job reports every registered
 * account to Atlassian and, for closed accounts, deletes that person's
 * working and undo copies and removes their name and id from every project
 * ballot and "saved by" record.
 */
import type { ProjectBallotsRecord, ProjectRoundRecord } from '../types/workspace';
import {
  ACCOUNT_ID_PATTERN,
  ACCOUNT_PREFIX,
  LEGACY_ACTIVE_ROUND_KEY,
  UNDO_PREFIX,
  WORKING_PREFIX,
  PROJECT_BALLOTS_PREFIX,
  PROJECT_ROUND_PREFIX,
  accountKey,
  undoKey,
  workingKey,
} from './keys';
import type { CutlineStore } from './store';

export { ACCOUNT_PREFIX } from './keys';

export interface StoredAccount {
  accountId: string;
  updatedAt: string;
}

export type ReportFn = (accounts: StoredAccount[]) => Promise<{ accountId: string; status: 'updated' | 'closed' }[]>;

export async function registerAccount(store: CutlineStore, accountId: string, now: () => number = Date.now): Promise<void> {
  const rec: StoredAccount = { accountId, updatedAt: new Date(now()).toISOString() };
  await store.set(accountKey(accountId), rec);
}

export interface PurgeCounts {
  deletedKeys: number;
  ballotsRemoved: number;
  savedByCleared: number;
}

/** Removes everything Cutline stores about one account. */
export async function purgeAccount(store: CutlineStore, accountId: string): Promise<PurgeCounts> {
  const counts: PurgeCounts = { deletedKeys: 0, ballotsRemoved: 0, savedByCleared: 0 };
  for (const key of [workingKey(accountId), undoKey(accountId)]) {
    if ((await store.get(key)) !== undefined) counts.deletedKeys++;
    await store.delete(key);
  }
  for (const key of await store.listKeys(PROJECT_BALLOTS_PREFIX)) {
    const rec = await store.get<ProjectBallotsRecord>(key);
    if (rec?.ballots?.[accountId]) {
      delete rec.ballots[accountId];
      counts.ballotsRemoved++;
      await store.set(key, rec);
    }
  }
  for (const key of await store.listKeys(PROJECT_ROUND_PREFIX)) {
    const rec = await store.get<ProjectRoundRecord>(key);
    if (rec?.savedBy?.accountId === accountId) {
      rec.savedBy = null;
      counts.savedByCleared++;
      await store.set(key, rec);
    }
  }
  // The registry entry goes last, so an interrupted purge is retried next week.
  if ((await store.get(accountKey(accountId))) !== undefined) counts.deletedKeys++;
  await store.delete(accountKey(accountId));
  return counts;
}

/**
 * For an account whose profile changed: replace cached display names with a
 * neutral label, keeping its ballots, "saved by" link and registry entry.
 */
export async function refreshUpdatedAccount(store: CutlineStore, accountId: string): Promise<number> {
  let changed = 0;
  for (const key of await store.listKeys(PROJECT_BALLOTS_PREFIX)) {
    const rec = await store.get<ProjectBallotsRecord>(key);
    const b = rec?.ballots?.[accountId];
    if (rec && b && b.displayName !== 'Team member') {
      b.displayName = 'Team member';
      changed++;
      await store.set(key, rec);
    }
  }
  for (const key of await store.listKeys(PROJECT_ROUND_PREFIX)) {
    const rec = await store.get<ProjectRoundRecord>(key);
    if (rec?.savedBy?.accountId === accountId && rec.savedBy.displayName !== 'Project admin') {
      rec.savedBy.displayName = 'Project admin';
      changed++;
      await store.set(key, rec);
    }
  }
  return changed;
}

/**
 * Finds account ids that appear in stored records but not in the registry
 * (for example after a write was interrupted between the registry entry and
 * the record) and registers them, so nothing personal goes unreported.
 */
export async function sweepUnregisteredAccounts(store: CutlineStore, now: () => number = Date.now): Promise<string[]> {
  const registered = new Set<string>();
  for (const key of await store.listKeys(ACCOUNT_PREFIX)) registered.add(key.slice(ACCOUNT_PREFIX.length));
  const found = new Set<string>();
  for (const prefix of [WORKING_PREFIX, UNDO_PREFIX]) {
    for (const key of await store.listKeys(prefix)) found.add(key.slice(prefix.length));
  }
  for (const key of await store.listKeys(PROJECT_BALLOTS_PREFIX)) {
    const rec = await store.get<ProjectBallotsRecord>(key);
    for (const id of Object.keys(rec?.ballots ?? {})) found.add(id);
  }
  for (const key of await store.listKeys(PROJECT_ROUND_PREFIX)) {
    const rec = await store.get<ProjectRoundRecord>(key);
    if (rec?.savedBy?.accountId) found.add(rec.savedBy.accountId);
  }
  const added: string[] = [];
  for (const id of [...found].sort()) {
    if (registered.has(id) || !ACCOUNT_ID_PATTERN.test(id)) continue;
    await registerAccount(store, id, now);
    added.push(id);
  }
  return added;
}

export interface PrivacyCycleCounts {
  reported: number;
  closed: number;
  updated: number;
  failedBatches: number;
}

/**
 * Reports in batches of 90 (the platform limit), purges closed accounts and
 * scrubs names of updated ones. A failing batch is counted and skipped; the
 * next week's run retries it. Returns counts only, never ids or names.
 */
export async function runPrivacyCycle(deps: { store: CutlineStore; report: ReportFn; now?: () => number }): Promise<PrivacyCycleCounts> {
  const { store, report } = deps;
  await store.delete(LEGACY_ACTIVE_ROUND_KEY);
  await sweepUnregisteredAccounts(store, deps.now);
  const accounts: StoredAccount[] = [];
  for (const key of await store.listKeys(ACCOUNT_PREFIX)) {
    const rec = await store.get<StoredAccount>(key);
    if (rec?.accountId && rec.updatedAt) accounts.push({ accountId: rec.accountId, updatedAt: rec.updatedAt });
  }
  let closed = 0;
  let updated = 0;
  let failedBatches = 0;
  for (let i = 0; i < accounts.length; i += 90) {
    let updates: Awaited<ReturnType<ReportFn>>;
    try {
      updates = await report(accounts.slice(i, i + 90));
    } catch {
      failedBatches++;
      continue;
    }
    for (const u of updates) {
      if (u.status === 'closed') {
        await purgeAccount(store, u.accountId);
        closed++;
      } else if (u.status === 'updated') {
        await refreshUpdatedAccount(store, u.accountId);
        updated++;
      }
    }
  }
  return { reported: accounts.length, closed, updated, failedBatches };
}
