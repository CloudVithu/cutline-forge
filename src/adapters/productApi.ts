/**
 * The only door to Jira and Confluence REST APIs. Every request runs as the
 * signed-in user (`asUser()`), so Cutline can never see or change anything
 * the user could not see or change themselves.
 *
 * HTTP errors come back as `{ ok: false, status, error }` instead of
 * throwing. Forge's missing-consent error (NEEDS_AUTHENTICATION_ERR) is
 * re-thrown untouched so the Forge UI can show its "Allow access" prompt.
 */
import type { Route } from '@forge/api';

export interface ProductResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

export interface ProductRequestInit {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
}

export interface ProductApi {
  jira<T = unknown>(path: Route, init?: ProductRequestInit): Promise<ProductResponse<T>>;
  confluence<T = unknown>(path: Route, init?: ProductRequestInit): Promise<ProductResponse<T>>;
}

/** The subset of a fetch Response that Forge returns. */
export interface RawResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export interface RawRequester {
  requestJira(path: Route, init: { method: string; headers: Record<string, string>; body?: string }): Promise<RawResponse>;
  requestConfluence(path: Route, init: { method: string; headers: Record<string, string>; body?: string }): Promise<RawResponse>;
}

export function isNeedsAuthenticationError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const x = e as { name?: unknown; code?: unknown };
  return x.name === 'NEEDS_AUTHENTICATION_ERR' || x.code === 'NEEDS_AUTHENTICATION_ERR';
}

function errorText(status: number, data: unknown, raw: string): string {
  if (data && typeof data === 'object') {
    const d = data as { errorMessages?: unknown; errors?: unknown; message?: unknown; title?: unknown };
    const parts: string[] = [];
    if (Array.isArray(d.errorMessages)) parts.push(...d.errorMessages.map(String));
    if (d.errors && typeof d.errors === 'object' && !Array.isArray(d.errors)) {
      for (const [k, v] of Object.entries(d.errors as Record<string, unknown>)) parts.push(`${k}: ${String(v)}`);
    }
    if (Array.isArray(d.errors)) {
      for (const e of d.errors) parts.push(typeof e === 'object' && e && 'title' in e ? String((e as { title: unknown }).title) : String(e));
    }
    if (typeof d.message === 'string') parts.push(d.message);
    if (parts.length > 0) return `HTTP ${status}: ${parts.join('; ')}`;
  }
  return `HTTP ${status}${raw ? `: ${raw.slice(0, 200)}` : ''}`;
}

async function call<T>(
  send: (path: Route, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<RawResponse>,
  path: Route,
  init: ProductRequestInit = {},
): Promise<ProductResponse<T>> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  const req: { method: string; headers: Record<string, string>; body?: string } = { method, headers };
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    req.body = JSON.stringify(init.body);
  }
  let res: RawResponse;
  try {
    res = await send(path, req);
  } catch (e) {
    if (isNeedsAuthenticationError(e)) throw e;
    return { ok: false, status: 0, data: null, error: e instanceof Error ? e.message : String(e) };
  }
  const raw = await res.text().catch(() => '');
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }
  if (!res.ok) return { ok: false, status: res.status, data: data as T | null, error: errorText(res.status, data, raw) };
  return { ok: true, status: res.status, data: data as T | null, error: null };
}

/** Wraps a raw requester (Forge's asUser(), or a fake in tests). */
export function makeProductApi(raw: RawRequester): ProductApi {
  return {
    jira: (path, init) => call(raw.requestJira.bind(raw), path, init),
    confluence: (path, init) => call(raw.requestConfluence.bind(raw), path, init),
  };
}
