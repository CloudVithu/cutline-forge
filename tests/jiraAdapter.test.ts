import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NeedsAuthenticationError, route } from '@forge/api';
import { describe, expect, it } from 'vitest';
import {
  DEFERRED_LABEL,
  FUNDED_LABEL,
  STANDARD_DEPARTMENTS,
  buildSyncComment,
  departmentIdFromName,
  equalShares,
  getCallerProfile,
  listAccessibleProjects,
  scanJiraProjectInitiatives,
  seedSampleInitiativesToJira,
  syncApprovedCutlineToJira,
} from '../src/adapters/jiraAdapter';
import { adfDocument, bulletList, nodeText, paragraph } from '../src/adapters/adf';
import { computeEpicCounterfactuals } from '../src/engine/counterfactuals';
import { solveCutline } from '../src/engine/mesDag';
import { buildRoundModel } from '../src/engine/roundModel';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import type { CutlineAllocationResult, PlanningRound } from '../src/types/cutline';
import { adfProblems } from './helpers/adfCheck';
import { FakeBackend, jiraIssue, type FakeIssue } from './helpers/fakeApi';

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(r.message);
  return r;
}

function scanBackend(epics: FakeIssue[], opts: { topLevel?: FakeIssue[]; fields?: unknown[]; epicStatus?: number; more?: boolean } = {}) {
  const b = new FakeBackend().withUser();
  b.jira('GET', /^\/rest\/api\/3\/field$/, { status: 200, body: opts.fields ?? [] });
  b.jira('POST', /^\/rest\/api\/3\/search\/jql$/, (req) => {
    const jql = (req.body as { jql: string }).jql;
    if (jql.includes('issuetype = Epic')) {
      if (opts.epicStatus) return { status: opts.epicStatus, body: { errorMessages: ['The value Epic does not exist for the field issuetype.'] } };
      return { status: 200, body: { issues: epics.map(jiraIssue), ...(opts.more ? { nextPageToken: 'next' } : {}) } };
    }
    return { status: 200, body: { issues: (opts.topLevel ?? []).map(jiraIssue) } };
  });
  return b;
}

const scan = (b: FakeBackend, extra: Partial<Parameters<typeof scanJiraProjectInitiatives>[0]> = {}) =>
  scanJiraProjectInitiatives({ projectKey: 'OPS', totalBudgetCents: 50_000_000, ...extra }, b.api);

async function scanOk(b: FakeBackend, extra: Partial<Parameters<typeof scanJiraProjectInitiatives>[0]> = {}) {
  const r = await scan(b, extra);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
}

describe('productApi wrapper', () => {
  it('parses JSON bodies', async () => {
    const b = new FakeBackend().jira('GET', /\/x$/, { status: 200, body: { a: 1 } });
    expect(await b.api.jira(route`/x`)).toEqual({ ok: true, status: 200, data: { a: 1 }, error: null });
  });

  it('turns Jira error bodies into readable errors', async () => {
    const b = new FakeBackend().jira('GET', /\/x$/, { status: 400, body: { errorMessages: ['Bad JQL'], errors: { summary: 'required' } } });
    const r = await b.api.jira(route`/x`);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('HTTP 400: Bad JQL; summary: required');
  });

  it('turns Confluence error bodies into readable errors', async () => {
    const b = new FakeBackend().confluence('GET', /\/x$/, { status: 409, body: { errors: [{ title: 'Version conflict' }] } });
    expect((await b.api.confluence(route`/x`)).error).toBe('HTTP 409: Version conflict');
  });

  it('survives empty and non-JSON bodies', async () => {
    const b = new FakeBackend().jira('PUT', /\/x$/, { status: 204 }).jira('GET', /\/y$/, { status: 502, body: '<html>bad gateway</html>' });
    expect(await b.api.jira(route`/x`, { method: 'PUT', body: {} })).toEqual({ ok: true, status: 204, data: null, error: null });
    expect((await b.api.jira(route`/y`)).error).toBe('HTTP 502: <html>bad gateway</html>');
  });

  it('reports network failures as status 0 instead of throwing', async () => {
    const b = new FakeBackend().jira('GET', /\/x$/, new Error('socket hang up'));
    expect(await b.api.jira(route`/x`)).toEqual({ ok: false, status: 0, data: null, error: 'socket hang up' });
  });

  it('passes the missing-consent error through untouched', async () => {
    const e = new NeedsAuthenticationError('consent needed', 'jira');
    const b = new FakeBackend().jira('GET', /\/x$/, e);
    await expect(b.api.jira(route`/x`)).rejects.toBe(e);
  });

  it('sends JSON with a content type only when there is a body', async () => {
    const b = new FakeBackend().jira('POST', /\/x$/, { status: 201, body: {} });
    await b.api.jira(route`/x`, { method: 'POST', body: { k: 'v' } });
    expect(b.calls[0]!.body).toEqual({ k: 'v' });
  });
});

describe('getCallerProfile', () => {
  it('maps Jira permissions', async () => {
    const b = new FakeBackend().withUser('acc-9', 'Sam', { EDIT_ISSUES: false, ADMINISTER: true });
    const r = await getCallerProfile(b.api);
    expect(r.ok && r.profile).toEqual({
      accountId: 'acc-9',
      displayName: 'Sam',
      canBrowse: true,
      canCreateIssues: true,
      canEditIssues: false,
      canLinkIssues: true,
      canAddComments: true,
      canAdministerProject: false,
      isJiraAdmin: true,
    });
  });

  it('asks about one project when given a key', async () => {
    const b = new FakeBackend().withUser();
    await getCallerProfile(b.api, 'OPS');
    const q = b.calls.find((c) => c.path === '/rest/api/3/mypermissions')!.query;
    expect(q.get('projectKey')).toBe('OPS');
    expect(q.get('permissions')).toContain('CREATE_ISSUES');
  });

  it.each(['ops', 'O', 'TOO-LONG', 'AB CD', '../x'])('rejects the project key %s without calling Jira', async (k) => {
    const b = new FakeBackend().withUser();
    const r = await getCallerProfile(b.api, k);
    expect(r.ok).toBe(false);
    expect(b.calls).toHaveLength(0);
  });

  it('fails cleanly when /myself fails', async () => {
    const b = new FakeBackend().jira('GET', /myself/, { status: 401 });
    const r = await getCallerProfile(b.api);
    expect(r.ok).toBe(false);
  });
});

describe('listAccessibleProjects', () => {
  it('lists up to 25 projects and says when there are more', async () => {
    const b = new FakeBackend().jira('GET', /project\/search/, {
      status: 200,
      body: { isLast: false, values: [{ id: 10000, key: 'OPS', name: 'Operations', projectTypeKey: 'business' }] },
    });
    const r = await listAccessibleProjects(b.api);
    expect(r.ok && r.projects).toEqual([{ id: '10000', key: 'OPS', name: 'Operations', projectTypeKey: 'business' }]);
    expect(r.ok && r.truncated).toBe(true);
    expect(b.calls[0]!.query.get('maxResults')).toBe('25');
  });
});

describe('scanJiraProjectInitiatives', () => {
  const epics: FakeIssue[] = [
    { key: 'OPS-1', summary: 'Shared vendor onboarding', priority: 'High', components: ['Finance'] },
    { key: 'OPS-2', summary: 'Roadshow', priority: 'Highest', components: ['Marketing'], blockedBy: ['OPS-1'] },
    { key: 'OPS-3', summary: 'Payroll upgrade', priority: 'Low', labels: ['team:people-ops'] },
    { key: 'OPS-4', summary: 'Contract tool', priority: 'Medium', components: ['Legal', 'Finance'], blocks: ['OPS-3'] },
  ];

  it('uses POST /rest/api/3/search/jql (never the retired GET search) with up to 80 results', async () => {
    const b = scanBackend(epics);
    await scanOk(b);
    const searches = b.calls.filter((c) => c.path.startsWith('/rest/api/3/search'));
    expect(searches.every((c) => c.method === 'POST' && c.path === '/rest/api/3/search/jql')).toBe(true);
    const body = searches[0]!.body as { jql: string; maxResults: number; fields: string[] };
    expect(body.maxResults).toBe(80);
    expect(body.jql).toBe('project = "OPS" AND issuetype = Epic AND statusCategory != Done ORDER BY created ASC');
    expect(body.fields).toEqual(expect.arrayContaining(['summary', 'status', 'priority', 'labels', 'components', 'issuelinks']));
  });

  it('builds a valid live round keyed by issue keys', async () => {
    const r = await scanOk(scanBackend(epics));
    expect(r.round.source).toBe('live');
    expect(r.round.initiatives.map((x) => x.id)).toEqual(['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']);
    expect(buildRoundModel(r.round).ok).toBe(true);
    expect(solveCutline(r.round).ok).toBe(true);
    expect(r.issueSource).toBe('epics');
  });

  it('reads Blocks links in both directions', async () => {
    const r = await scanOk(scanBackend(epics));
    expect(r.round.initiatives.find((x) => x.id === 'OPS-2')!.blockedByIds).toEqual(['OPS-1']);
    expect(r.round.initiatives.find((x) => x.id === 'OPS-3')!.blockedByIds).toEqual(['OPS-4']);
  });

  it('ignores links to work items outside the scan, with a warning', async () => {
    const r = await scanOk(scanBackend([{ key: 'OPS-1', blockedBy: ['ENG-9'] }, { key: 'OPS-2', blocks: ['ENG-7'] }]));
    expect(r.round.initiatives.every((x) => x.blockedByIds.length === 0)).toBe(true);
    expect(r.scanWarnings.join(' ')).toContain('OPS-1 is blocked by ENG-9');
    expect(r.scanWarnings.join(' ')).toContain('OPS-2 blocks ENG-7');
  });

  it('turns components and team: labels into teams with equal shares that add up', async () => {
    const r = await scanOk(scanBackend(epics));
    expect(r.round.departments.map((d) => d.name).sort()).toEqual(['Finance', 'Legal', 'Marketing', 'people ops']);
    expect(r.round.departments.reduce((a, d) => a + d.budgetShareCents, 0)).toBe(50_000_000);
  });

  it('gives each matching team priority points (Highest 5 ... Lowest 1)', async () => {
    const r = await scanOk(scanBackend(epics));
    const fin = r.round.departments.find((d) => d.name === 'Finance')!.id;
    const legal = r.round.departments.find((d) => d.name === 'Legal')!.id;
    expect(r.round.initiatives.find((x) => x.id === 'OPS-4')!.rawDepartmentPoints).toEqual({ [legal]: 3, [fin]: 3 });
    expect(r.round.initiatives.find((x) => x.id === 'OPS-2')!.rawDepartmentPoints).toEqual({ MARKETING: 5 });
  });

  it('falls back to the six standard teams when there are no components or team labels', async () => {
    const r = await scanOk(scanBackend([{ key: 'OPS-1', priority: 'High' }, { key: 'OPS-2', labels: ['marketing'] }]));
    expect(r.round.departments.map((d) => d.id)).toEqual(STANDARD_DEPARTMENTS.map((d) => d.id));
    expect(r.scanWarnings.join(' ')).toContain('six standard business teams');
    // A plain label that names a team counts as that team.
    expect(r.round.initiatives.find((x) => x.id === 'OPS-2')!.rawDepartmentPoints).toEqual({ MKT: 3 });
    // No team at all: every team starts with points, and the warning says so.
    expect(Object.keys(r.round.initiatives.find((x) => x.id === 'OPS-1')!.rawDepartmentPoints)).toHaveLength(6);
    expect(r.scanWarnings.join(' ')).toContain('No team matched 1 work item');
  });

  it('keeps at most 12 teams, the most common first', async () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ key: `OPS-${i + 1}`, components: [`Team ${i}`, ...(i < 3 ? ['Team 0'] : [])] }));
    const r = await scanOk(scanBackend(many));
    expect(r.round.departments).toHaveLength(12);
    expect(r.round.departments[0]!.name).toBe('Team 0');
    expect(r.scanWarnings.join(' ')).toContain('Found 14 teams');
  });

  it('reuses given teams and rescales their shares to the new total', async () => {
    const r = await scanOk(scanBackend(epics), {
      departments: [
        { id: 'FIN', name: 'Finance', budgetShareCents: 100 },
        { id: 'MKT', name: 'Marketing', budgetShareCents: 300 },
      ],
    });
    expect(r.round.departments).toEqual([
      { id: 'FIN', name: 'Finance', budgetShareCents: 12_500_000 },
      { id: 'MKT', name: 'Marketing', budgetShareCents: 37_500_000 },
    ]);
  });

  it.each([
    ['Highest', 12_000_000],
    ['High', 9_000_000],
    ['Medium', 6_000_000],
    ['Low', 3_500_000],
    ['Lowest', 2_000_000],
    [undefined, 5_000_000],
  ])('estimates cost from priority %s when there is no cost field', async (priority, cents) => {
    const r = await scanOk(scanBackend([{ key: 'OPS-1', priority }]));
    expect(r.round.initiatives[0]!.costCents).toBe(cents);
    expect(r.scanWarnings.join(' ')).toContain('Edit these before deciding');
  });

  it('prefers a dollar field named Budget', async () => {
    const b = scanBackend([{ key: 'OPS-1', priority: 'High', fields: { customfield_1: 42_500.5, customfield_2: 8 } }], {
      fields: [
        { id: 'customfield_2', name: 'Story Points', schema: { type: 'number' } },
        { id: 'customfield_1', name: 'Budget', schema: { type: 'number' } },
      ],
    });
    const r = await scanOk(b);
    expect(r.round.initiatives[0]!.costCents).toBe(4_250_050);
    expect(r.costSourceByIssue['OPS-1']).toBe('the "Budget" field');
    expect((b.calls.find((c) => c.path === '/rest/api/3/search/jql')!.body as { fields: string[] }).fields).toContain('customfield_1');
  });

  it('converts story points at $10,000 per point and says so', async () => {
    const b = scanBackend([{ key: 'OPS-1', fields: { customfield_9: 3 } }], {
      fields: [{ id: 'customfield_9', name: 'Story point estimate', schema: { type: 'number' } }],
    });
    const r = await scanOk(b);
    expect(r.round.initiatives[0]!.costCents).toBe(3_000_000);
    expect(r.scanWarnings.join(' ')).toContain('Story point estimate at $10,000 per point');
  });

  it.each(['Cost', 'Estimate ($)'])('recognises a dollar field named %s', async (name) => {
    const b = scanBackend([{ key: 'OPS-1', fields: { customfield_5: 1000 } }], { fields: [{ id: 'customfield_5', name, schema: { type: 'number' } }] });
    expect((await scanOk(b)).round.initiatives[0]!.costCents).toBe(100_000);
  });

  it('falls back to top-level work items when a project has no epics', async () => {
    const b = scanBackend([], { topLevel: [{ key: 'OPS-7' }, { key: 'OPS-8' }] });
    const r = await scanOk(b);
    expect(r.issueSource).toBe('top-level work items');
    expect(r.round.initiatives.map((x) => x.id)).toEqual(['OPS-7', 'OPS-8']);
    const jqls = b.calls.filter((c) => c.path === '/rest/api/3/search/jql').map((c) => (c.body as { jql: string }).jql);
    expect(jqls[1]).toContain('issuetype not in subTaskIssueTypes()');
    expect(r.scanWarnings.join(' ')).toContain('no open epics');
  });

  it('falls back when the project has no Epic type at all (JQL error)', async () => {
    const r = await scanOk(scanBackend([], { epicStatus: 400, topLevel: [{ key: 'OPS-1' }] }));
    expect(r.issueSource).toBe('top-level work items');
  });

  it('reports when nothing is found', async () => {
    const r = await scan(scanBackend([]));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe('NO_ISSUES');
  });

  it('adds a JQL filter in brackets', async () => {
    const b = scanBackend(epics);
    await scanOk(b, { jqlFilter: 'labels = q3' });
    expect((b.calls.find((c) => c.path === '/rest/api/3/search/jql')!.body as { jql: string }).jql).toContain('AND (labels = q3) ORDER BY');
  });

  it('rejects ORDER BY in the filter', async () => {
    const r = await scan(scanBackend(epics), { jqlFilter: 'labels = q3 order by rank' });
    expect(!r.ok && r.code).toBe('INVALID_INPUT');
  });

  it('warns when more than 80 work items match', async () => {
    const r = await scanOk(scanBackend(epics, { more: true }));
    expect(r.scanWarnings.join(' ')).toContain('Only the first 80');
  });

  it.each([0, -5, 100_000_000_001, 1.5])('rejects the budget %s cents', async (total) => {
    const r = await scan(scanBackend(epics), { totalBudgetCents: total });
    expect(!r.ok && r.code).toBe('INVALID_INPUT');
  });

  it('applies saved ballots by issue key', async () => {
    const r = await scanOk(scanBackend(epics), {
      departments: [{ id: 'MKT', name: 'Marketing', budgetShareCents: 1 }],
      ballots: [{ accountId: 'a', displayName: 'A', departmentId: 'MKT', pointsByInitiative: { 'OPS-3': 9 }, updatedAt: '2026-12-01' }],
    });
    expect(r.round.initiatives.find((x) => x.id === 'OPS-3')!.rawDepartmentPoints).toEqual({ MKT: 9 });
    expect(r.round.initiatives.find((x) => x.id === 'OPS-2')!.rawDepartmentPoints).toEqual({});
    expect(r.scanWarnings.join(' ')).toContain('Ballots applied for: MKT');
  });
});

describe('sample epics scanned back from Jira (live test LT-12, LT-13, LT-15)', () => {
  /** Seeds the Q3 example into a fake space and returns the work items as a later scan would read them. */
  async function seededIssues(priority = 'Critical'): Promise<{ issues: FakeIssue[]; createdKeys: Record<string, string> }> {
    const b = new FakeBackend().withUser('acc-1', 'Pat');
    b.jira('GET', /^\/rest\/api\/3\/issue\/createmeta\/CUT\/issuetypes$/, { status: 200, body: { issueTypes: [{ id: '3', name: 'Epic' }] } });
    let n = 1;
    const created: { key: string; fields: { summary: string; labels: string[]; description: unknown } }[] = [];
    b.jira('POST', /^\/rest\/api\/3\/issue$/, (req) => {
      const key = `CUT-${n++}`;
      created.push({ key, fields: (req.body as { fields: { summary: string; labels: string[]; description: unknown } }).fields });
      return { status: 201, body: { id: key, key } };
    });
    const links: { blocker: string; dependent: string }[] = [];
    b.jira('POST', /^\/rest\/api\/3\/issueLink$/, (req) => {
      const body = req.body as { inwardIssue: { key: string }; outwardIssue: { key: string } };
      links.push({ blocker: body.inwardIssue.key, dependent: body.outwardIssue.key });
      return { status: 201 };
    });
    b.jira('GET', /^\/rest\/api\/3\/issue\/CUT-\d+$/, (req) => {
      const key = req.path.split('/').pop()!;
      return { status: 200, body: { key, fields: { issuelinks: links.filter((l) => l.dependent === key).map((l) => ({ inwardIssue: { key: l.blocker } })) } } };
    });
    const r = await seedSampleInitiativesToJira('CUT', 'q3-gtm-ops', b.api);
    if (!r.ok) throw new Error(r.message);
    const issues = created.map((c) => ({
      key: c.key,
      summary: c.fields.summary,
      priority,
      labels: c.fields.labels,
      blockedBy: links.filter((l) => l.dependent === c.key).map((l) => l.blocker),
      fields: { description: c.fields.description },
    }));
    return { issues, createdKeys: r.createdKeys };
  }

  const scanCut = (issues: FakeIssue[]) =>
    scanJiraProjectInitiatives({ projectKey: 'CUT', totalBudgetCents: 90_000_000 }, scanBackend(issues).api).then((r) => {
      if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
      return r;
    });

  it('asks Jira for the description so it can read cost lines', async () => {
    const b = scanBackend([{ key: 'OPS-1' }]);
    await scanOk(b);
    expect((b.calls.find((c) => c.path === '/rest/api/3/search/jql')!.body as { fields: string[] }).fields).toContain('description');
  });

  it('gets back the example costs, team names and team points from a freshly seeded space', async () => {
    const { issues, createdKeys } = await seededIssues();
    const r = await scanCut(issues);
    const deptName = (id: string) => r.round.departments.find((d) => d.id === id)!.name;
    expect(r.round.departments.map((d) => d.name).sort()).toEqual(q3GtmOps.departments.map((d) => d.name).sort());
    for (const x of q3GtmOps.initiatives) {
      const scanned = r.round.initiatives.find((i) => i.id === createdKeys[x.id])!;
      expect(scanned.costCents, x.id).toBe(x.costCents);
      const presetName = (id: string) => q3GtmOps.departments.find((d) => d.id === id)!.name;
      expect(deptName(scanned.primaryDepartmentId), x.id).toBe(presetName(x.primaryDepartmentId));
      const want = Object.fromEntries(Object.entries(x.rawDepartmentPoints).filter(([, v]) => v > 0).map(([d, v]) => [presetName(d), v]));
      const got = Object.fromEntries(Object.entries(scanned.rawDepartmentPoints).map(([d, v]) => [deptName(d), v]));
      expect(got, x.id).toEqual(want);
    }
    expect(r.scanWarnings.join(' ')).toContain('Cost for 16 work item(s) was read from the "Estimated cost:" line in the description');
    expect(r.scanWarnings).toContain('Starting points for all 16 work item(s) come from the "Team points:" line in the description, until teams cast their own ballots.');
    const solvedScan = solved(r.round);
    expect(solvedScan.fundedIds.length).toBeGreaterThan(0);
    expect(solvedScan.fundedIds.length).toBeLessThan(16);
  });

  it('reads the cost and owning team of sample epics created before the Team points line existed', async () => {
    const description = adfDocument(
      paragraph('Sample epic created by Cutline from the "Q3 six-team planning ($900K)" example. The numbers are made up for demos.'),
      bulletList(['Owning team: Marketing', 'Estimated cost: $160,000.00']),
    );
    const r = await scanCut([
      { key: 'CUT-1', priority: 'Critical', labels: ['cutline-sample', 'team:mkt'], fields: { description } },
      { key: 'CUT-2', priority: 'Critical', labels: ['cutline-sample', 'team:cs'], fields: { description: adfDocument(bulletList(['Owning team: Customer Support', 'Estimated cost: $80,000.00'])) } },
    ]);
    expect(r.round.departments.map((d) => d.name)).toEqual(['Customer Support', 'Marketing']);
    const mkt = r.round.departments.find((d) => d.name === 'Marketing')!.id;
    const one = r.round.initiatives.find((x) => x.id === 'CUT-1')!;
    expect(one.costCents).toBe(16_000_000);
    expect(one.primaryDepartmentId).toBe(mkt);
    expect(one.rawDepartmentPoints).toEqual({ [mkt]: 5 });
  });

  it.each([
    ['Critical', 12_000_000, 5],
    ['Blocker', 12_000_000, 5],
    ['Major', 9_000_000, 4],
    ['Minor', 3_500_000, 2],
    ['Trivial', 2_000_000, 1],
  ])('treats priority %s like the standard scale', async (priority, cents, points) => {
    const r = await scanOk(scanBackend([{ key: 'OPS-1', priority, components: ['Finance'] }]));
    expect(r.round.initiatives[0]!.costCents).toBe(cents);
    expect(Object.values(r.round.initiatives[0]!.rawDepartmentPoints)).toEqual([points]);
  });

  it('names an unrecognised priority instead of claiming the cost came from it', async () => {
    const r = await scanOk(scanBackend([{ key: 'OPS-1', priority: 'P2' }]));
    expect(r.round.initiatives[0]!.costCents).toBe(5_000_000);
    const notes = r.scanWarnings.join(' ');
    expect(notes).toContain('a default placeholder cost of $50,000 (priority "P2" is not one Cutline knows)');
    expect(notes).not.toContain('estimated from priority');
  });
});

describe('helpers', () => {
  it('makes unique, valid team ids', () => {
    const taken = new Set<string>();
    expect(departmentIdFromName('Customer Support', taken)).toBe('CUSTOMER-SUPPORT');
    expect(departmentIdFromName('customer support', taken)).toBe('CUSTOMER-SUPPORT-2');
    expect(departmentIdFromName('!!!', taken)).toBe('TEAM');
  });

  it.each([1, 3, 7, 12])('splits a budget equally across %i teams to the cent', (n) => {
    const ids = Array.from({ length: n }, (_, i) => `T${i}`);
    const s = equalShares(ids, 100_000_01);
    expect(s.reduce((a, b) => a + b, 0)).toBe(100_000_01);
    expect(Math.max(...s) - Math.min(...s)).toBeLessThanOrEqual(1);
  });
});

describe('seedSampleInitiativesToJira', () => {
  function seedBackend(perms: Record<string, boolean> = {}, opts: { epicFails?: boolean; reversed?: boolean } = {}) {
    const b = new FakeBackend().withUser('acc-1', 'Pat', perms);
    b.jira('GET', /^\/rest\/api\/3\/issue\/createmeta\/OPS\/issuetypes$/, {
      status: 200,
      body: { issueTypes: [{ id: '1', name: 'Sub-task', subtask: true }, { id: '2', name: 'Task' }, { id: '3', name: 'Epic' }] },
    });
    let n = 100;
    const links: { id: string; inward: string; outward: string }[] = [];
    b.jira('POST', /^\/rest\/api\/3\/issue$/, (req) => {
      const t = (req.body as { fields: { issuetype: { id: string } } }).fields.issuetype.id;
      if (opts.epicFails && t === '3') return { status: 400, body: { errors: { customfield_10011: 'Epic Name is required.' } } };
      return { status: 201, body: { id: String(n), key: `OPS-${n++}` } };
    });
    b.jira('POST', /^\/rest\/api\/3\/issueLink$/, (req) => {
      const body = req.body as { inwardIssue: { key: string }; outwardIssue: { key: string } };
      links.push({ id: String(900 + links.length), inward: body.inwardIssue.key, outward: body.outwardIssue.key });
      return { status: 201 };
    });
    b.jira('DELETE', /^\/rest\/api\/3\/issueLink\/\d+$/, { status: 204 });
    b.jira('GET', /^\/rest\/api\/3\/issue\/OPS-\d+$/, (req) => {
      const key = req.path.split('/').pop()!;
      // Normal Jira: the inwardIssue of a create call "blocks" the outwardIssue.
      const issuelinks = links
        .filter((l) => l.inward === key || l.outward === key)
        .map((l) => {
          const blocker = opts.reversed ? l.outward : l.inward;
          const dependent = opts.reversed ? l.inward : l.outward;
          return dependent === key ? { id: l.id, inwardIssue: { key: blocker } } : { id: l.id, outwardIssue: { key: dependent } };
        });
      return { status: 200, body: { key, fields: { issuelinks } } };
    });
    return { b, links };
  }

  it('creates every example epic and links its blocker', async () => {
    const { b, links } = seedBackend();
    const r = await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    if (!r.ok) throw new Error(r.message);
    expect(Object.keys(r.createdKeys)).toHaveLength(16);
    expect(r.issueTypeName).toBe('Epic');
    const roadshow = r.createdKeys['MKT-201']!;
    const ops = r.createdKeys['OPS-101']!;
    expect(links).toEqual([{ id: '900', inward: ops, outward: roadshow }]);
    expect(r.round.initiatives.find((x) => x.id === roadshow)!.blockedByIds).toEqual([ops]);
    expect(r.round.source).toBe('live');
    expect(r.warnings).toEqual([]);
  });

  it('labels and describes sample epics honestly', async () => {
    const { b } = seedBackend();
    await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    const first = b.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!.body as {
      fields: { summary: string; labels: string[]; description: unknown };
    };
    expect(first.fields.summary).toBe('EMEA roadshow (MKT-201)');
    expect(first.fields.labels).toEqual(['cutline-sample', 'team:marketing']);
    expect(JSON.stringify(first.fields.description)).toContain('made up for demos');
  });

  it('the seeded plan solves the same way as the example', async () => {
    const { b } = seedBackend();
    const r = await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    if (!r.ok) throw new Error(r.message);
    const seeded = solved(r.round);
    const original = solved(q3GtmOps);
    expect(seeded.fundedIds.map((k) => Object.entries(r.createdKeys).find(([, v]) => v === k)![0]).sort()).toEqual([...original.fundedIds].sort());
  });

  it('refuses without create permission and creates nothing', async () => {
    const { b } = seedBackend({ CREATE_ISSUES: false });
    const r = await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    expect(!r.ok && r.code).toBe('PERMISSION_DENIED');
    expect(b.writes()).toHaveLength(0);
  });

  it('falls back to Task when the Epic type needs extra fields', async () => {
    const { b } = seedBackend({}, { epicFails: true });
    const r = await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    if (!r.ok) throw new Error(r.message);
    expect(r.issueTypeName).toBe('Task');
    expect(r.warnings.join(' ')).toContain('Epic Name is required');
  });

  it('corrects the link direction when Jira stores it the other way round', async () => {
    const { b } = seedBackend({}, { reversed: true });
    const r = await seedSampleInitiativesToJira('OPS', 'shared-ops-enablement', b.api);
    if (!r.ok) throw new Error(r.message);
    expect(b.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    const posts = b.calls.filter((c) => c.path === '/rest/api/3/issueLink' && c.method === 'POST').map((c) => c.body as { inwardIssue: { key: string } });
    const sso = r.createdKeys['ENB-1']!;
    // First link as planned, then the corrected re-create, then the rest already swapped.
    expect(posts[0]!.inwardIssue.key).toBe(sso);
    expect(posts.slice(1).every((p) => p.inwardIssue.key !== sso)).toBe(true);
  });

  it('skips links (with a warning) when the user cannot link work items', async () => {
    const { b, links } = seedBackend({ LINK_ISSUES: false });
    const r = await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    if (!r.ok) throw new Error(r.message);
    expect(links).toHaveLength(0);
    expect(r.warnings.join(' ')).toContain('cannot link');
  });

  it('reports what was already created when Jira stops part-way', async () => {
    const { b } = seedBackend();
    let count = 0;
    b.jira('POST', /^\/rest\/api\/3\/issue$/, () => (++count > 2 ? { status: 500, body: { errorMessages: ['boom'] } } : { status: 201, body: { key: `OPS-${count}` } }));
    const r = await seedSampleInitiativesToJira('OPS', 'q3-gtm-ops', b.api);
    expect(r.ok).toBe(false);
    if (r.ok || !('createdKeys' in r)) throw new Error('expected partial failure');
    expect(Object.values(r.createdKeys)).toEqual(['OPS-1', 'OPS-2']);
    expect(r.message).toContain('OPS-1, OPS-2');
  });

  it('rejects unknown examples and bad project keys', async () => {
    const { b } = seedBackend();
    expect((await seedSampleInitiativesToJira('OPS', 'nope', b.api)).ok).toBe(false);
    expect((await seedSampleInitiativesToJira('ops', 'q3-gtm-ops', b.api)).ok).toBe(false);
    expect(b.writes()).toHaveLength(0);
  });
});

describe('syncApprovedCutlineToJira', () => {
  function liveRound(): PlanningRound {
    return { ...JSON.parse(JSON.stringify(q3GtmOps)), source: 'live' } as PlanningRound;
  }
  // q3 keys (MKT-201 etc.) are valid Jira-style keys, so the example works as a stand-in live plan.
  function syncBackend(perms: Record<string, boolean> = {}, failKey?: string) {
    const b = new FakeBackend().withUser('acc-1', 'Pat', perms);
    b.jira('PUT', /^\/rest\/api\/3\/issue\/[A-Z]+-\d+$/, (req) => (req.path.endsWith(failKey ?? '#') ? { status: 403 } : { status: 204 }));
    b.jira('POST', /^\/rest\/api\/3\/issue\/[A-Z]+-\d+\/comment$/, { status: 201, body: { id: '1' } });
    return b;
  }

  it('refuses built-in example rounds', async () => {
    const b = syncBackend();
    const r = await syncApprovedCutlineToJira(q3GtmOps, solved(q3GtmOps), b.api);
    expect(!r.ok && r.code).toBe('PRESET_ROUND');
    expect(b.calls).toHaveLength(0);
  });

  it('refuses a plan without a snapshot code', async () => {
    const b = syncBackend();
    const round = liveRound();
    const r = await syncApprovedCutlineToJira(round, { ...solved(round), snapshotCode: null }, b.api);
    expect(!r.ok && r.code).toBe('NO_SNAPSHOT');
  });

  it.each(['EDIT_ISSUES', 'ADD_COMMENTS'])('refuses without %s and writes nothing', async (perm) => {
    const b = syncBackend({ [perm]: false });
    const round = liveRound();
    const r = await syncApprovedCutlineToJira(round, solved(round), b.api);
    expect(!r.ok && r.code).toBe('PERMISSION_DENIED');
    expect(b.writes()).toHaveLength(0);
  });

  it('checks permissions in every project the plan touches', async () => {
    const b = syncBackend();
    const round = liveRound();
    await syncApprovedCutlineToJira(round, solved(round), b.api, { counterfactuals: [] });
    const projects = b.calls.filter((c) => c.path === '/rest/api/3/mypermissions').map((c) => c.query.get('projectKey'));
    expect(projects).toEqual(['CS', 'FIN', 'HR', 'LEGAL', 'MKT', 'OPS', 'SALES']);
  });

  it('labels funded and deferred work items and removes the opposite label', async () => {
    const b = syncBackend();
    const round = liveRound();
    const result = solved(round);
    const r = await syncApprovedCutlineToJira(round, result, b.api, { counterfactuals: [] });
    if (!r.ok) throw new Error(r.message);
    expect(r.updated).toBe(16);
    const put = (key: string) => b.calls.find((c) => c.method === 'PUT' && c.path === `/rest/api/3/issue/${key}`)!.body;
    expect(put('CS-401')).toEqual({ update: { labels: [{ add: FUNDED_LABEL }, { remove: DEFERRED_LABEL }] } });
    expect(put('HR-108')).toEqual({ update: { labels: [{ add: DEFERRED_LABEL }, { remove: FUNDED_LABEL }] } });
  });

  it('counts failures per work item instead of stopping', async () => {
    const b = syncBackend({}, 'HR-108');
    const round = liveRound();
    const r = await syncApprovedCutlineToJira(round, solved(round), b.api, { counterfactuals: [] });
    if (!r.ok) throw new Error(r.message);
    expect(r.failed).toBe(1);
    expect(r.results.find((x) => x.issueKey === 'HR-108')!.error).toContain('label');
  });

  it('comments with the exact cost split and the snapshot code', async () => {
    const round = liveRound();
    const result = solved(round);
    const x = round.initiatives.find((i) => i.id === 'CS-401')!;
    const t = nodeText(buildSyncComment(round, result, x, undefined) as never);
    expect(t).toContain('funded in the approved plan ($80,000.00)');
    expect(t).toContain('Customer Support: $10,642.83');
    expect(t).toContain(result.snapshotCode!);
  });

  it('comments with the exact trim target for a deferred epic', async () => {
    const round = liveRound();
    const result = solved(round);
    const [cf] = computeEpicCounterfactuals(round, result, { onlyIds: ['HR-108'] });
    const t = nodeText(buildSyncComment(round, result, round.initiatives.find((i) => i.id === 'HR-108')!, cf) as never);
    expect(t).toContain('trimmed by $46,251.00, to $48,749.00 or less');
  });

  it('says plainly when a trim would remove most of the epic (LT-20)', () => {
    const round = liveRound();
    const result = solved(round);
    const x = round.initiatives.find((i) => i.id === 'HR-109')!;
    const big = { initiativeId: 'HR-109', issueKey: 'HR-109', status: 'TRIM_AVAILABLE' as const, currentCostCents: 7_800_000, maxFundableCostCents: 759_900, requiredTrimCents: 7_040_100, limitingFactor: 'BUDGET_SHARE' as never, limitingReason: '', solverCalls: 1 };
    const t = nodeText(buildSyncComment(round, { ...result, fundedIds: result.fundedIds.filter((k) => k !== 'HR-109'), funded: result.funded.filter((f) => f.initiativeId !== 'HR-109') }, x, big) as never);
    expect(t).toContain('That is 90% of its cost; in practice this means deferring it unless the budget grows.');
  });

  it('adds no such note to a trim of less than half (HR-108: 49%)', async () => {
    const round = liveRound();
    const result = solved(round);
    const [cf] = computeEpicCounterfactuals(round, result, { onlyIds: ['HR-108'] });
    const t = nodeText(buildSyncComment(round, result, round.initiatives.find((i) => i.id === 'HR-108')!, cf) as never);
    expect(t).not.toContain('of its cost');
  });

  it('a $0 funded epic gets a valid comment with no empty list', () => {
    const round = liveRound();
    round.initiatives.find((i) => i.id === 'OPS-101')!.costCents = 0;
    const result = solved(round);
    const x = round.initiatives.find((i) => i.id === 'OPS-101')!;
    expect(result.fundedIds).toContain('OPS-101');
    const comment = buildSyncComment(round, result, x, undefined);
    expect(adfProblems(comment as never)).toEqual([]);
    expect(nodeText(comment as never)).toContain('Cost: $0.00 (no team cost split needed).');
    expect(JSON.stringify(comment)).not.toContain('bulletList');
  });

  it.each(['CS-401', 'HR-108', 'OPS-101', 'MKT-201'])('the %s comment is valid ADF', (id) => {
    const round = liveRound();
    const result = solved(round);
    const [cf] = result.fundedIds.includes(id) ? [undefined] : computeEpicCounterfactuals(round, result, { onlyIds: [id] });
    expect(adfProblems(buildSyncComment(round, result, round.initiatives.find((i) => i.id === id)!, cf) as never)).toEqual([]);
  });

  it('explains a pulled-in blocker in its comment', async () => {
    const round = liveRound();
    const result = solved(round);
    const t = nodeText(buildSyncComment(round, result, round.initiatives.find((i) => i.id === 'OPS-101')!, undefined) as never);
    expect(t).toContain('Funded because MKT-201 needs it first');
  });
});

describe('source rules', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts') || p.endsWith('.tsx')) files.push(p);
    }
  };
  walk(new URL('../src', import.meta.url).pathname);

  it('never calls asApp()', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/asApp\s*\(/);
  });

  it('never uses the retired GET /rest/api/3/search endpoint', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\/rest\/api\/3\/search(?!\/jql)/);
  });

  /** Finds each api.jira / api.confluence call and returns the text right after its opening bracket. */
  function callArguments(src: string): string[] {
    const out: string[] = [];
    const re = /\bapi\.(jira|confluence)\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      let i = m.index + m[0].length;
      if (src[i] === '<') {
        let depth = 0;
        for (; i < src.length; i++) {
          if (src[i] === '<') depth++;
          else if (src[i] === '>' && src[i - 1] !== '=') {
            depth--;
            if (depth === 0) {
              i++;
              break;
            }
          }
        }
      }
      if (src[i] === '(') out.push(src.slice(i + 1, i + 40).trimStart());
    }
    return out;
  }

  it('builds every product URL with the route template tag', () => {
    let total = 0;
    for (const f of files.filter((x) => x.includes('/adapters/') || x.includes('/services/'))) {
      for (const arg of callArguments(readFileSync(f, 'utf8'))) {
        total++;
        expect(arg.startsWith('route`'), `${f}: ${arg}`).toBe(true);
      }
    }
    // Control: the scanner must actually find the calls (there are more than 20).
    expect(total).toBeGreaterThan(20);
  });

  it('the call scanner catches a raw string URL', () => {
    expect(callArguments("await api.jira<{ a: Record<string, { b: number }> }>('/rest/api/3/myself')")).toEqual(["'/rest/api/3/myself')"]);
  });
});
