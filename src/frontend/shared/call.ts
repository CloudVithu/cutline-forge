import { invoke } from '@forge/bridge';

/** Calls a resolver function and returns its body, unwrapping invoke metadata if present. */
export async function call<T>(functionKey: string, payload: Record<string, unknown> = {}): Promise<T> {
  const r = (await invoke(functionKey, payload)) as unknown;
  if (r !== null && typeof r === 'object' && 'body' in r && Object.keys(r).every((k) => k === 'body' || k === 'metadata')) {
    return (r as { body: T }).body;
  }
  return r as T;
}
