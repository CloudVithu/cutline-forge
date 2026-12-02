/**
 * A fake Jira / Confluence backend behind the real makeProductApi, so tests
 * exercise response parsing too. Routes match on product, method and path.
 */
import type { Route } from '@forge/api';
import { makeProductApi, type ProductApi, type RawResponse } from '../../src/adapters/productApi';

export interface FakeRequest {
  product: 'jira' | 'confluence';
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

export type FakeReply = { status: number; body?: unknown } | Error;
type Handler = (req: FakeRequest) => FakeReply;

export class FakeBackend {
  readonly calls: FakeRequest[] = [];
  private readonly routes: { product: string; method: string; pattern: RegExp; handler: Handler }[] = [];
  readonly api: ProductApi;

  constructor() {
    const send = (product: 'jira' | 'confluence') => async (path: Route, init: { method: string; body?: string }): Promise<RawResponse> => {
      const [p, q = ''] = path.value.split('?');
      const req: FakeRequest = { product, method: init.method, path: p!, query: new URLSearchParams(q), body: init.body ? JSON.parse(init.body) : undefined };
      this.calls.push(req);
      const r = [...this.routes].reverse().find((x) => x.product === product && x.method === init.method && x.pattern.test(req.path));
      const reply: FakeReply = r ? r.handler(req) : { status: 404, body: { errorMessages: [`No fake route for ${init.method} ${req.path}`] } };
      if (reply instanceof Error) throw reply;
      const text = reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
      return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, text: async () => text };
    };
    this.api = makeProductApi({ requestJira: send('jira'), requestConfluence: send('confluence') });
  }

  on(product: 'jira' | 'confluence', method: string, pattern: RegExp, handler: Handler | FakeReply): this {
    this.routes.push({ product, method, pattern, handler: typeof handler === 'function' ? handler : () => handler });
    return this;
  }

  jira(method: string, pattern: RegExp, handler: Handler | FakeReply): this {
    return this.on('jira', method, pattern, handler);
  }

  confluence(method: string, pattern: RegExp, handler: Handler | FakeReply): this {
    return this.on('confluence', method, pattern, handler);
  }

  writes(): FakeRequest[] {
    return this.calls.filter((c) => c.method !== 'GET' && !(c.method === 'POST' && c.path === '/rest/api/3/search/jql'));
  }

  /**
   * Answers "key in (...)" searches like Jira does for this user: every key
   * except the hidden ones (issue security). Other searches get no results.
   */
  withIssueSecurity(hidden: string[] = []): this {
    this.jira('POST', /^\/rest\/api\/3\/search\/jql$/, (req) => {
      const m = /^key in \(([^)]*)\)$/.exec((req.body as { jql: string }).jql);
      const keys = m ? m[1]!.split(',').filter((k) => !hidden.includes(k)) : [];
      return { status: 200, body: { issues: keys.map((key) => ({ key, fields: { summary: `Summary of ${key}` } })) } };
    });
    return this;
  }

  /** A user with the given name and permissions. */
  withUser(accountId = 'acc-1', displayName = 'Pat Planner', perms: Record<string, boolean> = {}): this {
    const all = { BROWSE_PROJECTS: true, CREATE_ISSUES: true, EDIT_ISSUES: true, LINK_ISSUES: true, ADD_COMMENTS: true, ADMINISTER_PROJECTS: false, ADMINISTER: false, ...perms };
    this.jira('GET', /^\/rest\/api\/3\/myself$/, { status: 200, body: { accountId, displayName } });
    this.jira('GET', /^\/rest\/api\/3\/mypermissions$/, () => ({
      status: 200,
      body: { permissions: Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { key: k, havePermission: v }])) },
    }));
    return this;
  }
}

export interface FakeIssue {
  key: string;
  summary?: string;
  priority?: string;
  labels?: string[];
  components?: string[];
  blocks?: string[];
  blockedBy?: string[];
  fields?: Record<string, unknown>;
}

export function jiraIssue(i: FakeIssue) {
  const links = [
    ...(i.blockedBy ?? []).map((k) => ({ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: k } })),
    ...(i.blocks ?? []).map((k) => ({ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: k } })),
  ];
  return {
    key: i.key,
    fields: {
      summary: i.summary ?? `Summary of ${i.key}`,
      priority: i.priority ? { name: i.priority } : null,
      labels: i.labels ?? [],
      components: (i.components ?? []).map((name) => ({ name })),
      issuelinks: links,
      status: { name: 'To Do' },
      ...(i.fields ?? {}),
    },
  };
}
