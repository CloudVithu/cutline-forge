/**
 * Storage keys. Anything tied to a person is keyed by the account id that
 * Forge reports for the caller, never by an id sent from the browser.
 */
export const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;
export const PROJECT_KEY_FOR_STORAGE = /^[A-Z][A-Z0-9_]{1,9}$/;

export const ACCOUNT_PREFIX = 'cutline:account:';
export const WORKING_PREFIX = 'cutline:working-round:v1:';
export const UNDO_PREFIX = 'cutline:working-undo:v1:';
export const PROJECT_ROUND_PREFIX = 'cutline:project-round:v1:';
export const PROJECT_BALLOTS_PREFIX = 'cutline:project-ballots:v1:';
/** Phase 1 kept one shared plan for everyone; it is no longer read and is removed by the privacy job. */
export const LEGACY_ACTIVE_ROUND_KEY = 'cutline:active-round:v1';

function checkAccount(accountId: string): string {
  if (!ACCOUNT_ID_PATTERN.test(accountId)) throw new Error('Invalid account id.');
  return accountId;
}
function checkProject(projectKey: string): string {
  if (!PROJECT_KEY_FOR_STORAGE.test(projectKey)) throw new Error('Invalid project key.');
  return projectKey;
}

export const accountKey = (accountId: string) => `${ACCOUNT_PREFIX}${checkAccount(accountId)}`;
export const workingKey = (accountId: string) => `${WORKING_PREFIX}${checkAccount(accountId)}`;
export const undoKey = (accountId: string) => `${UNDO_PREFIX}${checkAccount(accountId)}`;
export const projectRoundKey = (projectKey: string) => `${PROJECT_ROUND_PREFIX}${checkProject(projectKey)}`;
export const projectBallotsKey = (projectKey: string) => `${PROJECT_BALLOTS_PREFIX}${checkProject(projectKey)}`;
