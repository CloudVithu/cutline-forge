import { NeedsAuthenticationError } from '@forge/api';
import { describe, expect, it } from 'vitest';
import { adfDocument, extractTables, heading, nodeText, paragraph, table, type AdfNode } from '../src/adapters/adf';
import {
  buildDecisionDocument,
  decodeTinyLinkCode,
  encodeTinyLinkCode,
  importRoundFromConfluencePage,
  listConfluenceSpaces,
  parseMoneyToCents,
  parsePageRef,
  publishCutlineDecisionToConfluence,
  roundFromAdf,
} from '../src/adapters/confluenceAdapter';
import { computeEpicCounterfactuals } from '../src/engine/counterfactuals';
import { auditRound } from '../src/engine/fairnessAudit';
import { solveCutline } from '../src/engine/mesDag';
import { clonePresetRound, PRESETS } from '../src/presets';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import type { CutlineAllocationResult, PlanningRound } from '../src/types/cutline';
import { FakeBackend } from './helpers/fakeApi';

const SITE = 'https://acme.atlassian.net';

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(r.message);
  return r;
}

function qbrDoc(opts: { budgets?: boolean; extraRows?: string[][] } = {}): AdfNode {
  const content: AdfNode[] = [
    heading(1, 'Q3 QBR'),
    paragraph('Intro text that is not a table.'),
    table(
      ['Key', 'Title', 'Team', 'Cost', 'Blocked By', 'Marketing', 'Sales', 'HR'],
      [
        ['MKT-1', 'Roadshow', 'Marketing', '$160,000', 'OPS-1', '10', '4', ''],
        ['OPS-1', 'Vendor onboarding', 'Sales', '35K', '', '', '', ''],
        ['HR-1', 'Manager training', 'HR', '$95,000.50', '', '', '', '6'],
        ['SAL-1', 'CPQ tool', 'Sales', '150000', '', '2', '9', ''],
        ...(opts.extraRows ?? []),
      ],
    ),
  ];
  if (opts.budgets !== false) {
    content.push(
      heading(2, 'Department Budgets'),
      table(
        ['Department', 'Budget'],
        [
          ['Marketing', '$150,000'],
          ['Sales', '$150,000'],
          ['HR', '$100,000'],
          ['Total', '$400,000'],
        ],
      ),
    );
  }
  return adfDocument(...content) as AdfNode;
}

function pageBackend(doc: AdfNode = qbrDoc(), opts: { title?: string; pageId?: string; status?: number } = {}) {
  const b = new FakeBackend();
  b.jira('GET', /^\/rest\/api\/3\/serverInfo$/, { status: 200, body: { baseUrl: SITE } });
  b.confluence('GET', /^\/wiki\/api\/v2\/pages\/\d+$/, (req) => {
    if (opts.status) return { status: opts.status };
    if (opts.pageId && !req.path.endsWith(`/${opts.pageId}`)) return { status: 404 };
    return { status: 200, body: { id: req.path.split('/').pop(), title: opts.title ?? 'Q3 QBR', body: { atlas_doc_format: { value: JSON.stringify(doc) } } } };
  });
  return b;
}

describe('ADF helpers', () => {
  it('extracts tables as rows of plain text', () => {
    const tables = extractTables(qbrDoc() as AdfNode);
    expect(tables).toHaveLength(2);
    expect(tables[0]![0]).toEqual(['Key', 'Title', 'Team', 'Cost', 'Blocked By', 'Marketing', 'Sales', 'HR']);
    expect(tables[0]![1]![3]).toBe('$160,000');
  });

  it('reads text from mentions, hard breaks and status lozenges', () => {
    const n: AdfNode = {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Owner ' },
        { type: 'mention', attrs: { text: '@Pat' } },
        { type: 'hardBreak' },
        { type: 'status', attrs: { text: 'DONE' } },
      ],
    };
    expect(nodeText(n)).toBe('Owner @Pat DONE');
  });

  it('never emits empty text nodes', () => {
    expect(paragraph('')).toEqual({ type: 'paragraph' });
    expect(paragraph('', 'x').content).toHaveLength(1);
  });

  it('builds documents with version 1', () => {
    expect(adfDocument()).toEqual({ type: 'doc', version: 1, content: [] });
  });
});

describe('short links and page references', () => {
  it.each(['1', '65601', '3473409', '2152792065', '4294967295', '98304123456', '12345678901234567'])(
    'round-trips page id %s through a /wiki/x/ code',
    (id) => {
      const code = encodeTinyLinkCode(id);
      expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeTinyLinkCode(code)).toBe(id);
    },
  );

  it('decodes a known short code', () => {
    // 65601 = 0x00010041 -> bytes 41 00 01 00 -> "QQABAA==" -> "QQAB".
    expect(encodeTinyLinkCode('65601')).toBe('QQAB');
    expect(decodeTinyLinkCode('QQAB')).toBe('65601');
  });

  it('reads "-" as "/" and "_" as "+" (Confluence\'s mapping, not base64url)', () => {
    // 4227858431 = 0xFBFFFFFF -> bytes ff ff ff fb 00.. -> "////+wAAAAA=" -> "////+w" -> "----_w".
    const code = encodeTinyLinkCode('4227858431');
    expect(code).toBe('----_w');
    expect(decodeTinyLinkCode(code)).toBe('4227858431');
    // The base64url reading ("-" as "+", "_" as "/") would be a different page.
    const base64url = Buffer.from('++++/w'.padEnd(12, 'A'), 'base64').readBigUInt64LE(0).toString();
    expect(base64url).not.toBe('4227858431');
  });

  it.each(['', 'way-too-long-code', 'abc$', 'AAAA'])('rejects the code "%s"', (code) => {
    expect(decodeTinyLinkCode(code)).toBeNull();
  });

  it.each([
    ['123456', 'id', ['123456']],
    [`${SITE}/wiki/spaces/OPS/pages/98765/Q3+QBR`, 'url', ['98765']],
    [`${SITE}/wiki/spaces/OPS/pages/98765`, 'url', ['98765']],
    [`${SITE}/wiki/spaces/OPS/pages/edit-v2/98765`, 'url', ['98765']],
    [`${SITE}/wiki/pages/viewpage.action?pageId=4242`, 'url', ['4242']],
    [`${SITE}/wiki/x/QQAB`, 'url', ['65601']],
  ])('parses %s', (input, kind, ids) => {
    const r = parsePageRef(input);
    expect(r.kind).toBe(kind);
    if (r.kind !== 'invalid') expect([r.pageId]).toEqual(ids);
  });

  it.each(['http://acme.atlassian.net/wiki/spaces/OPS/pages/1', 'not a link', `${SITE}/browse/OPS-1`, '0', '-5'])('rejects %s', (input) => {
    expect(parsePageRef(input).kind).toBe('invalid');
  });
});

describe('parseMoneyToCents', () => {
  it.each([
    ['$1,234.56', 123456],
    ['1234', 123400],
    ['$120K', 12_000_000],
    ['1.2M', 120_000_000],
    ['0.5b', 50_000_000_000],
    [' 80 000 ', 8_000_000],
    ['USD 500', 50_000],
    ['500 USD', 50_000],
    ['', null],
    ['lots', null],
    ['$1.2.3', null],
    ['12%', null],
  ])('%s -> %s', (raw, cents) => {
    expect(parseMoneyToCents(raw)).toBe(cents);
  });
});

describe('listConfluenceSpaces', () => {
  it('lists spaces', async () => {
    const b = new FakeBackend().confluence('GET', /spaces/, { status: 200, body: { results: [{ id: 131073, key: 'OPS', name: 'Operations' }] } });
    expect(await listConfluenceSpaces(b.api)).toEqual({ available: true, spaces: [{ id: '131073', key: 'OPS', name: 'Operations' }], warning: null });
    expect(b.calls[0]!.query.get('limit')).toBe('25');
  });

  it.each([401, 403, 404])('says Confluence is unavailable on HTTP %i', async (status) => {
    const b = new FakeBackend().confluence('GET', /spaces/, { status });
    const r = await listConfluenceSpaces(b.api);
    expect(r.available).toBe(false);
    expect(r.spaces).toEqual([]);
    expect(r.warning).toContain('Jira features still work');
  });

  it('reports other errors without crashing', async () => {
    const b = new FakeBackend().confluence('GET', /spaces/, { status: 500, body: { message: 'down' } });
    expect((await listConfluenceSpaces(b.api)).warning).toContain('down');
  });

  it('passes the missing-consent error through', async () => {
    const b = new FakeBackend().confluence('GET', /spaces/, new NeedsAuthenticationError('consent', 'confluence'));
    await expect(listConfluenceSpaces(b.api)).rejects.toThrow('consent');
  });
});

describe('importRoundFromConfluencePage', () => {
  it('imports a QBR page by URL from this site', async () => {
    const b = pageBackend();
    const r = await importRoundFromConfluencePage(`${SITE}/wiki/spaces/OPS/pages/98765/Q3`, b.api);
    if (!r.ok) throw new Error(r.message);
    expect(r.pageId).toBe('98765');
    expect(r.pageTitle).toBe('Q3 QBR');
    expect(r.round.source).toBe('live');
    expect(r.round.totalBudgetCents).toBe(40_000_000);
    expect(b.calls.map((c) => c.path)).toEqual(['/rest/api/3/serverInfo', '/wiki/api/v2/pages/98765']);
    expect(b.calls[1]!.query.get('body-format')).toBe('atlas_doc_format');
  });

  it('refuses links to another site without opening them', async () => {
    const b = pageBackend();
    const r = await importRoundFromConfluencePage('https://evil.example.com/wiki/spaces/OPS/pages/98765', b.api);
    expect(!r.ok && r.code).toBe('FOREIGN_SITE');
    expect(b.calls.some((c) => c.product === 'confluence')).toBe(false);
  });

  it('refuses a look-alike host', async () => {
    const r = await importRoundFromConfluencePage('https://acme.atlassian.net.evil.io/wiki/spaces/OPS/pages/1', pageBackend().api);
    expect(!r.ok && r.code).toBe('FOREIGN_SITE');
  });

  it('refuses a URL when the site address cannot be confirmed', async () => {
    const b = pageBackend();
    b.jira('GET', /serverInfo/, { status: 500 });
    const r = await importRoundFromConfluencePage(`${SITE}/wiki/spaces/OPS/pages/1`, b.api);
    expect(!r.ok && r.code).toBe('SITE_UNKNOWN');
  });

  it('accepts a plain page id without a site check', async () => {
    const b = pageBackend();
    const r = await importRoundFromConfluencePage('98765', b.api);
    expect(r.ok).toBe(true);
    expect(b.calls.some((c) => c.path.includes('serverInfo'))).toBe(false);
  });

  it('opens a short link', async () => {
    const r = await importRoundFromConfluencePage(`${SITE}/wiki/x/${encodeTinyLinkCode('65601')}`, pageBackend().api);
    expect(r.ok && r.pageId).toBe('65601');
  });

  it('opens exactly one page for a short link and never retries another reading after a 404', async () => {
    const code = encodeTinyLinkCode('4227858431');
    const otherReading = Buffer.from(code.replace(/-/g, '+').replace(/_/g, '/').padEnd(12, 'A'), 'base64').readBigUInt64LE(0).toString();
    // Only the base64url reading exists in this fake: Cutline must not fall back to it.
    const b = pageBackend(qbrDoc(), { pageId: otherReading });
    const r = await importRoundFromConfluencePage(`${SITE}/wiki/x/${code}`, b.api);
    expect(!r.ok && r.code).toBe('PAGE_NOT_AVAILABLE');
    const pageCalls = b.calls.filter((c) => c.product === 'confluence');
    expect(pageCalls.map((c) => c.path)).toEqual(['/wiki/api/v2/pages/4227858431']);
  });

  it.each([403, 404])('does not reveal whether a page exists on HTTP %i', async (status) => {
    const r = await importRoundFromConfluencePage('98765', pageBackend(qbrDoc(), { status }).api);
    expect(!r.ok && r.message).toBe('That page does not exist or you do not have permission to view it.');
  });

  it('rejects input that is not a page reference', async () => {
    const r = await importRoundFromConfluencePage('hello', pageBackend().api);
    expect(!r.ok && r.code).toBe('INVALID_INPUT');
  });
});

describe('roundFromAdf', () => {
  const ok = (doc: AdfNode) => {
    const r = roundFromAdf(doc, '1', 'QBR');
    if (!r.ok) throw new Error(r.message);
    return r;
  };

  it('reads teams and budgets from the Department Budgets table (skipping Total)', () => {
    const r = ok(qbrDoc());
    expect(r.round.departments).toEqual([
      { id: 'MARKETING', name: 'Marketing', budgetShareCents: 15_000_000 },
      { id: 'SALES', name: 'Sales', budgetShareCents: 15_000_000 },
      { id: 'HR', name: 'HR', budgetShareCents: 10_000_000 },
    ]);
  });

  it('reads costs in every money style', () => {
    const cost = (id: string) => ok(qbrDoc()).round.initiatives.find((x) => x.id === id)!.costCents;
    expect(cost('MKT-1')).toBe(16_000_000);
    expect(cost('OPS-1')).toBe(3_500_000);
    expect(cost('HR-1')).toBe(9_500_050);
    expect(cost('SAL-1')).toBe(15_000_000);
  });

  it('reads team point columns and blockers', () => {
    const r = ok(qbrDoc());
    const mkt = r.round.initiatives.find((x) => x.id === 'MKT-1')!;
    expect(mkt.rawDepartmentPoints).toEqual({ MARKETING: 10, SALES: 4 });
    expect(mkt.blockedByIds).toEqual(['OPS-1']);
    expect(mkt.primaryDepartmentId).toBe('MARKETING');
    expect(r.round.initiatives.find((x) => x.id === 'OPS-1')!.rawDepartmentPoints).toEqual({});
  });

  it('the imported plan solves and pulls the blocker in with the roadshow', () => {
    const res = solved(ok(qbrDoc()).round);
    if (res.fundedIds.includes('MKT-1')) expect(res.fundedIds).toContain('OPS-1');
  });

  it('defaults the budget to half the ask, split equally, when there is no budgets table', () => {
    const r = ok(qbrDoc({ budgets: false }));
    const ask = r.round.initiatives.reduce((a, x) => a + x.costCents, 0);
    expect(r.round.totalBudgetCents).toBe(Math.floor(ask / 2));
    expect(r.round.departments.reduce((a, d) => a + d.budgetShareCents, 0)).toBe(r.round.totalBudgetCents);
    expect(r.importWarnings.join(' ')).toContain('half of the total ask');
  });

  it('skips bad and duplicate keys with warnings', () => {
    const r = ok(qbrDoc({ extraRows: [['bad key!', 'X', 'HR', '1', '', '', '', ''], ['HR-1', 'Dup', 'HR', '1', '', '', '', '']] }));
    expect(r.round.initiatives).toHaveLength(4);
    expect(r.importWarnings.join(' ')).toContain('not a usable key');
    expect(r.importWarnings.join(' ')).toContain('appears twice');
  });

  it('sets unreadable costs to $0 with a warning', () => {
    const r = ok(qbrDoc({ extraRows: [['FIN-1', 'Mystery', 'HR', 'TBD', '', '', '', '1']] }));
    expect(r.round.initiatives.find((x) => x.id === 'FIN-1')!.costCents).toBe(0);
    expect(r.importWarnings.join(' ')).toContain('FIN-1: cost "TBD"');
  });

  it('drops unknown blockers with a warning instead of failing', () => {
    const r = ok(qbrDoc({ extraRows: [['FIN-2', 'Close', 'HR', '$1', 'NOPE-9, FIN-2', '', '', '1']] }));
    expect(r.round.initiatives.find((x) => x.id === 'FIN-2')!.blockedByIds).toEqual([]);
    expect(r.importWarnings.join(' ')).toContain('NOPE-9');
  });

  it('assigns unknown teams to the first team with a warning', () => {
    const r = ok(qbrDoc({ extraRows: [['FIN-3', 'Audit', 'Finance', '$5', '', '', '', '']] }));
    expect(r.round.initiatives.find((x) => x.id === 'FIN-3')!.primaryDepartmentId).toBe('MARKETING');
    expect(r.importWarnings.join(' ')).toContain('Team "Finance" is not in the budgets table');
  });

  it('rounds fractional points with a warning', () => {
    const r = ok(qbrDoc({ extraRows: [['FIN-4', 'Thing', 'HR', '$5', '', '2.6', '', '']] }));
    expect(r.round.initiatives.find((x) => x.id === 'FIN-4')!.rawDepartmentPoints).toEqual({ MARKETING: 3 });
    expect(r.importWarnings.join(' ')).toContain('rounded to 3');
  });

  it('gives each initiative 3 points from its own team when there are no point columns', () => {
    const doc = adfDocument(table(['ID', 'Summary', 'Department', 'Budget'], [['A-1', 'One', 'Ops', '$10'], ['A-2', 'Two', 'Legal', '$20']])) as AdfNode;
    const r = ok(doc);
    expect(r.round.initiatives.map((x) => x.rawDepartmentPoints)).toEqual([{ OPS: 3 }, { LEGAL: 3 }]);
    expect(r.importWarnings.join(' ')).toContain('3 points from its own team');
  });

  it('ignores an empty text column instead of turning it into a team', () => {
    const doc = adfDocument(
      table(['Key', 'Title', 'Team', 'Cost', 'Comments'], [['A-1', 'One', 'Ops', '$10', ''], ['A-2', 'Two', 'Legal', '$20', ' ']]),
    ) as AdfNode;
    const r = ok(doc);
    expect(r.round.departments.map((d) => d.name)).toEqual(['Ops', 'Legal']);
    expect(r.importWarnings.join(' ')).toContain('Column "Comments" is empty, so it was ignored.');
  });

  it('refuses a published Cutline decision page for every preset, with a clear reason', () => {
    for (const p of PRESETS) {
      const round = clonePresetRound(p.id)!;
      const result = solved(round);
      const doc = buildDecisionDocument({ spaceId: '1', title: 't', round, result, audit: auditRound(round, result) }) as AdfNode;
      const r = roundFromAdf(doc, '1', 't');
      expect(r.ok, p.id).toBe(false);
      expect(!r.ok && r.code, p.id).toBe('DECISION_PAGE');
      expect(!r.ok && r.message, p.id).toContain('not a planning table');
    }
  });

  it('still imports a planning table that only shares some decision-page column names', () => {
    const doc = adfDocument(
      table(['Key', 'Initiative', 'Cost', 'Team'], [['A-1', 'One', '$10', 'Ops']]),
      table(['Team', 'Fair share'], [['Ops', '$10']]),
    ) as AdfNode;
    expect(ok(doc).round.initiatives).toHaveLength(1);
  });

  it('reports a page without an initiatives table', () => {
    const r = roundFromAdf(adfDocument(paragraph('Nothing here')) as AdfNode, '1', 'x');
    expect(!r.ok && r.code).toBe('NO_TABLE');
  });

  it('reports a dependency loop as a warning, not a crash', () => {
    const doc = adfDocument(table(['Key', 'Title', 'Team', 'Cost', 'Blocked By'], [['A-1', 'One', 'Ops', '$10', 'A-2'], ['A-2', 'Two', 'Ops', '$10', 'A-1']])) as AdfNode;
    const r = ok(doc);
    expect(r.importWarnings.join(' ')).toContain('block each other in a loop');
  });
});

describe('Jira smart links in QBR tables', () => {
  const card = (url: string): AdfNode => ({ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url } }] });
  const cellRow = (cells: (string | AdfNode)[], header = false): AdfNode => ({
    type: 'tableRow',
    content: cells.map((c) => ({ type: header ? 'tableHeader' : 'tableCell', content: [typeof c === 'string' ? paragraph(c) : c] })),
  });

  it.each([
    ['https://acme.atlassian.net/browse/MKT-201', 'MKT-201'],
    ['https://acme.atlassian.net/browse/MKT-201?focusedCommentId=1', 'MKT-201'],
    ['https://acme.atlassian.net/browse/OPS_2-7/', 'OPS_2-7'],
    ['https://acme.atlassian.net/browse/MKT-201#comments', 'MKT-201'],
    ['https://acme.atlassian.net/wiki/spaces/OPS', 'https://acme.atlassian.net/wiki/spaces/OPS'],
    ['https://acme.atlassian.net/browse/mkt-201', 'https://acme.atlassian.net/browse/mkt-201'],
  ])('reads the smart link %s as %s', (url, expected) => {
    expect(nodeText(card(url))).toBe(expected);
  });

  it('imports rows whose keys and blockers are Jira smart links', () => {
    const doc = adfDocument({
      type: 'table',
      content: [
        cellRow(['Key', 'Title', 'Team', 'Cost', 'Blocked By'], true),
        cellRow([card('https://acme.atlassian.net/browse/MKT-201'), 'EMEA roadshow', 'Marketing', '$160,000', card('https://acme.atlassian.net/browse/OPS-101')]),
        cellRow([card('https://acme.atlassian.net/browse/OPS-101'), 'Vendor onboarding', 'Marketing', '$35,000', '']),
      ],
    }) as AdfNode;
    const r = roundFromAdf(doc, '1', 'QBR');
    if (!r.ok) throw new Error(r.message);
    expect(r.round.initiatives.map((x) => x.id)).toEqual(['MKT-201', 'OPS-101']);
    expect(r.round.initiatives[0]!.blockedByIds).toEqual(['OPS-101']);
    expect(r.importWarnings.join(' ')).not.toContain('not a usable key');
  });
});

describe('publishCutlineDecisionToConfluence', () => {
  const round = q3GtmOps;
  const result = solved(round);
  const audit = auditRound(round, result);
  const cfs = computeEpicCounterfactuals(round, result, { onlyIds: result.unfundedIds });
  const input = { spaceId: '131073', title: 'Q3 cutline decision', round, result, audit, counterfactuals: cfs };

  function publishBackend() {
    return new FakeBackend()
      .confluence('POST', /^\/wiki\/api\/v2\/pages$/, { status: 200, body: { id: '555', version: { number: 1 }, _links: { webui: '/spaces/OPS/pages/555' } } })
      .confluence('GET', /^\/wiki\/api\/v2\/pages\/777$/, { status: 200, body: { id: '777', version: { number: 4 } } })
      .confluence('PUT', /^\/wiki\/api\/v2\/pages\/777$/, (req) => ({ status: 200, body: { id: '777', version: (req.body as { version: unknown }).version } }));
  }

  it('creates a new page in ADF', async () => {
    const b = publishBackend();
    const r = await publishCutlineDecisionToConfluence({ ...input, parentPageId: '42' }, b.api);
    expect(r.ok && r.created).toBe(true);
    expect(r.ok && r.pageId).toBe('555');
    const body = b.calls[0]!.body as { spaceId: string; parentId: string; status: string; title: string; body: { representation: string; value: string } };
    expect(body.spaceId).toBe('131073');
    expect(body.parentId).toBe('42');
    expect(body.status).toBe('current');
    expect(body.body.representation).toBe('atlas_doc_format');
    expect(JSON.parse(body.body.value).type).toBe('doc');
  });

  it('returns a full link to the new page, preferring the short link (LT-21)', async () => {
    const b = new FakeBackend().confluence('POST', /^\/wiki\/api\/v2\/pages$/, {
      status: 200,
      body: { id: '5210134', version: { number: 1 }, _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/SD/pages/5210134/Q3', tinyui: '/x/FoBP' } },
    });
    const r = await publishCutlineDecisionToConfluence(input, b.api);
    expect(r.ok && r.url).toBe('https://acme.atlassian.net/wiki/x/FoBP');
  });

  it('gives no link when Confluence does not say where the page is', async () => {
    const r = await publishCutlineDecisionToConfluence(input, publishBackend().api);
    expect(r.ok && r.url).toBeNull();
  });

  it('updates an existing page at the next version', async () => {
    const b = publishBackend();
    const r = await publishCutlineDecisionToConfluence({ ...input, existingPageId: '777' }, b.api);
    expect(r.ok && r.version).toBe(5);
    expect(r.ok && r.created).toBe(false);
    const put = b.calls.find((c) => c.method === 'PUT')!.body as { version: { number: number; message: string }; id: string };
    expect(put.version.number).toBe(5);
    expect(put.id).toBe('777');
  });

  it('reports a missing page to update', async () => {
    const b = publishBackend().confluence('GET', /^\/wiki\/api\/v2\/pages\/778$/, { status: 404 });
    const r = await publishCutlineDecisionToConfluence({ ...input, existingPageId: '778' }, b.api);
    expect(!r.ok && r.code).toBe('PAGE_NOT_AVAILABLE');
    expect(b.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it.each([
    [{ spaceId: 'abc' }, 'Choose a Confluence space.'],
    [{ parentPageId: 'x' }, 'The parent page id is not valid.'],
    [{ existingPageId: '0' }, 'The page id to update is not valid.'],
    [{ title: '   ' }, 'The page title must be 1 to 255 characters.'],
  ])('rejects bad input %o without calling Confluence', async (patch, message) => {
    const b = publishBackend();
    const r = await publishCutlineDecisionToConfluence({ ...input, ...patch }, b.api);
    expect(!r.ok && r.message).toBe(message);
    expect(b.calls).toHaveLength(0);
  });

  it('refuses a plan with no snapshot code', async () => {
    const r = await publishCutlineDecisionToConfluence({ ...input, result: { ...result, snapshotCode: null } }, publishBackend().api);
    expect(!r.ok && r.code).toBe('NO_SNAPSHOT');
  });

  describe('the decision document', () => {
    const docNode = buildDecisionDocument(input) as AdfNode;
    const words = nodeText(docNode);
    const tables = extractTables(docNode);

    it('opens with a summary banner', () => {
      expect(docNode.content![0]!.type).toBe('panel');
      expect(words).toContain('10 of 16 initiatives funded, 6 deferred.');
      expect(words).toContain('Budget used: $888,000 of $900,000.');
      expect(words).toContain(`Snapshot code: ${result.snapshotCode}`);
      expect(words).toContain('not financial or legal advice');
    });

    it('has the three tables: funded split, team ledger, deferred trims', () => {
      expect(tables.map((t) => t[0]![0])).toEqual(['Key', 'Team', 'Key']);
      expect(tables[0]!).toHaveLength(1 + 10);
      expect(tables[1]!).toHaveLength(1 + 6);
      expect(tables[2]!).toHaveLength(1 + 6);
    });

    it('lists the exact co-pays and the blocker note', () => {
      const hub = tables[0]!.find((r) => r[0] === 'CS-401')!;
      expect(hub[3]).toBe('Marketing $30,745.96, Sales $38,611.21, Customer Support $10,642.83');
      expect(tables[0]!.find((r) => r[0] === 'OPS-101')![4]).toBe('Required by MKT-201');
    });

    it('lists the exact trim target for HR-108', () => {
      expect(tables[2]!.find((r) => r[0] === 'HR-108')![4]).toBe('Trim $46,251.00 (to $48,749.00)');
    });

    it('balances the team ledger to the total spent', () => {
      const spent = tables[1]!.slice(1).map((r) => parseMoneyToCents(r[2]!)!);
      expect(spent.reduce((a, b) => a + b, 0)).toBe(result.totalSpentCents);
    });

    it('shows "No cost split ($0.00)" for a free funded initiative', () => {
      const free = JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound;
      free.initiatives.find((x) => x.id === 'OPS-101')!.costCents = 0;
      const res = solved(free);
      const t = extractTables(buildDecisionDocument({ ...input, round: free, result: res, audit: auditRound(free, res) }) as AdfNode);
      const row = t[0]!.find((r) => r[0] === 'OPS-101')!;
      expect(row[2]).toBe('$0.00');
      expect(row[3]).toBe('No cost split ($0.00)');
    });

    it('says "Not calculated" when no trim targets were supplied', () => {
      const t = extractTables(buildDecisionDocument({ ...input, counterfactuals: [] }) as AdfNode);
      expect(t[2]!.slice(1).every((r) => r[4] === 'Not calculated')).toBe(true);
    });
  });
});
