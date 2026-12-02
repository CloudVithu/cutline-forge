/**
 * Weekly personal-data reporting.
 *
 * Phase 1 stores no Atlassian account ids: the saved plan holds team names,
 * epic keys and numbers only. If a later phase stores account ids, it must
 * write one record per account under ACCOUNT_PREFIX so this job reports it
 * and deletes it when the account is closed.
 */
export const ACCOUNT_PREFIX = 'cutline:account:';

export interface StoredAccount {
  accountId: string;
  updatedAt: string;
}

export interface PrivacyDeps {
  listAccounts(): Promise<StoredAccount[]>;
  report(accounts: StoredAccount[]): Promise<{ accountId: string; status: 'updated' | 'closed' }[]>;
  deleteAccount(accountId: string): Promise<void>;
}

/** Reports in batches of 90 (the platform limit) and deletes closed accounts. */
export async function runPrivacyCycle(deps: PrivacyDeps): Promise<{ reported: number; deleted: number }> {
  const accounts = await deps.listAccounts();
  let deleted = 0;
  for (let i = 0; i < accounts.length; i += 90) {
    const updates = await deps.report(accounts.slice(i, i + 90));
    for (const u of updates) {
      if (u.status === 'closed') {
        await deps.deleteAccount(u.accountId);
        deleted++;
      }
    }
  }
  return { reported: accounts.length, deleted };
}
