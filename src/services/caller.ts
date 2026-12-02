/**
 * Who is calling. The account id comes only from the Forge invocation
 * context (or, failing that, from Jira's /myself endpoint called as the
 * user). Account ids in request payloads are never trusted.
 */
import { route } from '@forge/api';
import { isNeedsAuthenticationError, type ProductApi } from '../adapters/productApi';
import { ACCOUNT_ID_PATTERN } from './keys';

export interface InvocationContext {
  accountId?: unknown;
  principal?: { accountId?: unknown } | null;
  extension?: {
    project?: { key?: unknown } | null;
    issue?: { key?: unknown } | null;
  } | null;
  [other: string]: unknown;
}

function valid(x: unknown): string | null {
  return typeof x === 'string' && ACCOUNT_ID_PATTERN.test(x) ? x : null;
}

export async function resolveCallerAccountId(context: InvocationContext | null | undefined, api?: ProductApi): Promise<string | null> {
  const fromContext = valid(context?.principal?.accountId) ?? valid(context?.accountId);
  if (fromContext) return fromContext;
  if (!api) return null;
  try {
    const me = await api.jira<{ accountId?: string }>(route`/rest/api/3/myself`);
    return me.ok ? valid(me.data?.accountId) : null;
  } catch (e) {
    if (isNeedsAuthenticationError(e)) throw e;
    return null;
  }
}

export function contextProjectKey(context: InvocationContext | null | undefined): string | null {
  const k = context?.extension?.project?.key;
  return typeof k === 'string' ? k : null;
}

export function contextIssueKey(context: InvocationContext | null | undefined): string | null {
  const k = context?.extension?.issue?.key;
  return typeof k === 'string' ? k : null;
}
