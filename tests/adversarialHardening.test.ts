import { afterEach, describe, expect, it, vi } from 'vitest';
import { adfDocument, table, type AdfNode } from '../src/adapters/adf';
import { importRoundFromConfluencePage, roundFromAdf } from '../src/adapters/confluenceAdapter';
import { auditRound } from '../src/engine/fairnessAudit';
import { solveCutline } from '../src/engine/mesDag';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import { accountKey, projectBallotsKey, projectRoundKey, undoKey, workingKey } from '../src/services/keys';
import { registerAccount, runPrivacyCycle, sweepUnregisteredAccounts } from '../src/services/privacy';
import { createWorkspace, type HandlerResult } from '../src/services/workspace';
import type { CutlineAllocationResult, InitiativeSpec, PlanningRound } from '../src/types/cutline';
import type { ProjectRoundRecord, WorkingRoundRecord } from '../src/types/workspace';
import { FakeBackend } from './helpers/fakeApi';
import { randomRound } from './helpers/random';
import { MemoryStore } from './helpers/store';

const A = { accountId: 'acc-alice' };

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
}

function item(id: string, cost: number, points: Record<string, number>, extra: Partial<InitiativeSpec> = {}): InitiativeSpec {
  return { id, issueKey: id, title: `Title of ${id}`, primaryDepartmentId: 'A', costCents: cost, blockedByIds: [], rawDepartmentPoints: points, ...extra };
}

function round(items: InitiativeSpec[], shares: Record<string, number>, extra: Partial<PlanningRound> = {}): PlanningRound {
  return {
    roundId: 'hostile',
    title: 'Hostile',
    source: 'live',
    totalBudgetCents: Object.values(shares).reduce((a, b) => a + b, 0),
    normalizeBallots: true,
    enableCompletion: true,
    departments: Object.entries(shares).map(([id, s]) => ({ id, name: `Team ${id}`, budgetShareCents: s })),
    capacityPools: [],
    initiatives: items,
    ...extra,
  };
}

async function saveShared(store: MemoryStore, projectKey: string, r: PlanningRound) {
  const rec: ProjectRoundRecord = { projectKey, round: r, savedBy: { accountId: 'acc-alice', displayName: 'Alice Admin' }, savedAt: '2026-12-01T00:00:00.000Z', snapshotCode: null };
  await store.set(projectRoundKey(projectKey), rec);
}

// ---------------------------------------------------------------------------
// Step 0: audit polish
// ---------------------------------------------------------------------------

describe('issue panel never leaks a hidden epic from a shared plan', () => {
  // PROJ-1 is wanted but blocked by PROJ-2, which is far too expensive, so
  // PROJ-1's explanation names PROJ-2 as the blocker that costs too much.
  const shared = round(
    [
      item('PROJ-1', 1_000, { A: 1 }, { blockedByIds: ['PROJ-2'] }),
      item('PROJ-2', 5_000_000, {}),
      item('PROJ-3', 15_000, { B: 1 }),
    ],
    { A: 10_000, B: 10_000 },
  );

  function setup(hidden: string[]) {
    const store = new MemoryStore();
    const backend = new FakeBackend().withUser('acc-alice', 'Alice Admin').withIssueSecurity(hidden);
    backend.jira('GET', /^\/rest\/api\/3\/issue\/PROJ-1$/, { status: 200, body: { key: 'PROJ-1' } });
    return { store, backend, h: createWorkspace({ store, api: backend.api }) };
  }
  const ctx = { ...A, extension: { issue: { key: 'PROJ-1' }, project: { key: 'PROJ' } } };

  it('control: with every epic visible, the explanation names the blocker PROJ-2', async () => {
    const { store, h } = setup([]);
    await saveShared(store, 'PROJ', shared);
    const r = await h.getEpicFundingPanel!({}, ctx);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).toContain('PROJ-2');
  });

  it('with PROJ-2 hidden by issue security, nothing about PROJ-2 is returned', async () => {
    const { store, h } = setup(['PROJ-2']);
    await saveShared(store, 'PROJ', shared);
    const r = await h.getEpicFundingPanel!({}, ctx);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('PROJ-2');
    expect(JSON.stringify(r)).not.toContain('Title of PROJ-2');
  });

  it('falls back to the viewer\'s own working copy when the shared plan is refused', async () => {
    const { store, h } = setup(['PROJ-2']);
    await saveShared(store, 'PROJ', shared);
    await store.set(workingKey('acc-alice'), {
      round: round([item('PROJ-1', 1_000, { A: 1 })], { A: 10_000 }),
      origin: 'jira-scan',
      presetId: null,
      projectKey: 'PROJ',
      sourcePageId: null,
      warnings: [],
      updatedAt: '2026-12-01',
    } satisfies WorkingRoundRecord);
    const r = await h.getEpicFundingPanel!({}, ctx);
    expect(r.ok).toBe(true);
    expect(String((r.details as { plan: string }).plan)).toBe('your working copy');
  });

  it('a shared example plan still needs browse permission on the project', async () => {
    const store = new MemoryStore();
    const backend = new FakeBackend().withUser('acc-alice', 'Alice Admin', { BROWSE_PROJECTS: false }).withIssueSecurity();
    const h = createWorkspace({ store, api: backend.api });
    await saveShared(store, 'HR', JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound);
    const r = await h.getEpicFundingPanel!({}, { ...A, extension: { issue: { key: 'HR-108' }, project: { key: 'HR' } } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('Manager training');
  });
});

describe('official ballots refresh the voter\'s board', () => {
  function setup() {
    const store = new MemoryStore();
    const backend = new FakeBackend().withUser('acc-alice', 'Alice Admin').withIssueSecurity();
    return { store, h: createWorkspace({ store, api: backend.api }) };
  }
  const liveQ3 = (): PlanningRound => ({ ...(JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound), source: 'live' });

  it('updates a working copy that is this project\'s cutline', async () => {
    const { store, h } = setup();
    await saveShared(store, 'OPS', liveQ3());
    await h.loadProjectCutline!({ projectKey: 'OPS' }, A);
    const r = (await h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: { 'HR-108': 10 } }, A)) as HandlerResult & { canUndo: boolean };
    expect(r.canUndo).toBe(true);
    const working = (await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!;
    expect(working.origin).toBe('project-cutline');
    expect(working.round.initiatives.find((x) => x.id === 'HR-108')!.rawDepartmentPoints).toEqual({ HR: 10 });
  });

  it('leaves an unrelated working copy alone', async () => {
    const { store, h } = setup();
    await saveShared(store, 'OPS', liveQ3());
    await h.loadPresetRound!({ presetId: 'balanced-consensus' }, A);
    await h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: { 'HR-108': 10 } }, A);
    expect((await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!.round.title).toBe('Balanced consensus plan');
  });

  it('the board applies the ballot reply as the new plan', async () => {
    const { readFileSync } = await import('node:fs');
    const app = readFileSync(new URL('../src/frontend/board/App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/if \(r\.ok\) applyPlan\(r, 'project-cutline'/);
    const math = readFileSync(new URL('../src/frontend/board/MathTab.tsx', import.meta.url), 'utf8');
    expect(math).toMatch(/setPageTitle\(`Cutline decision: \$\{round\.title\}`\);\s*\}, \[round\.title\]\);/);
  });
});

// ---------------------------------------------------------------------------
// Deliverable 1: privacy lifecycle
// ---------------------------------------------------------------------------

describe('privacy job: sweep, retries and quiet logs', () => {
  afterEach(() => vi.restoreAllMocks());

  async function orphanStore() {
    const store = new MemoryStore();
    await registerAccount(store, 'acc-known');
    // Records written without a registry entry (an interrupted write).
    await store.set(workingKey('acc-orphan-1'), { round: {} });
    await store.set(undoKey('acc-orphan-2'), { round: {} });
    await store.set(projectBallotsKey('OPS'), {
      projectKey: 'OPS',
      ballots: { 'acc-orphan-3': { accountId: 'acc-orphan-3', displayName: 'Orphan Three', departmentId: 'HR', pointsByInitiative: {}, updatedAt: 'x' } },
    });
    await store.set(projectRoundKey('OPS'), { projectKey: 'OPS', round: {}, savedBy: { accountId: 'acc-orphan-4', displayName: 'Orphan Four' }, savedAt: 'x', snapshotCode: null });
    return store;
  }

  it('registers every account id found in stored records', async () => {
    const store = await orphanStore();
    const added = await sweepUnregisteredAccounts(store);
    expect(added).toEqual(['acc-orphan-1', 'acc-orphan-2', 'acc-orphan-3', 'acc-orphan-4']);
    for (const id of added) expect(await store.get(accountKey(id))).toBeDefined();
  });

  it('reports swept accounts in the same run', async () => {
    const store = await orphanStore();
    const seen: string[] = [];
    const out = await runPrivacyCycle({ store, report: async (batch) => (seen.push(...batch.map((a) => a.accountId)), []) });
    expect(seen.sort()).toEqual(['acc-known', 'acc-orphan-1', 'acc-orphan-2', 'acc-orphan-3', 'acc-orphan-4']);
    expect(out).toEqual({ reported: 5, closed: 0, updated: 0, failedBatches: 0 });
  });

  it('ignores ids that could not be valid storage keys', async () => {
    const store = new MemoryStore();
    await store.set(projectBallotsKey('OPS'), { projectKey: 'OPS', ballots: { 'bad id with spaces': { accountId: 'bad id with spaces' } } });
    expect(await sweepUnregisteredAccounts(store)).toEqual([]);
  });

  it('a failing batch is counted and later batches still run', async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 200; i++) await registerAccount(store, `acc-${String(i).padStart(3, '0')}`);
    let call = 0;
    const out = await runPrivacyCycle({
      store,
      report: async (batch) => {
        call++;
        if (call === 1) throw new Error('Atlassian is having a bad day');
        return [{ accountId: batch[0]!.accountId, status: 'closed' }];
      },
    });
    expect(out).toEqual({ reported: 200, closed: 2, updated: 0, failedBatches: 1 });
    // The first batch's accounts are kept for next week's retry.
    expect(await store.get(accountKey('acc-000'))).toBeDefined();
    expect(await store.get(accountKey('acc-090'))).toBeUndefined();
  });

  it('returns and logs numbers only: no ids, names or project keys', async () => {
    const store = await orphanStore();
    const logs: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a) => void logs.push(a));
    const out = await runPrivacyCycle({ store, report: async () => [{ accountId: 'acc-orphan-3', status: 'updated' }] });
    expect(logs).toEqual([]);
    expect(Object.values(out).every((v) => typeof v === 'number')).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/acc-|Orphan|OPS/);
  });

  it('the scheduled handler logs exactly the counts object', async () => {
    const { readFileSync } = await import('node:fs');
    const idx = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(idx).toContain("console.info('cutline privacy cycle', counts);");
  });
});

// ---------------------------------------------------------------------------
// Deliverable 2: hostile and maximum-size inputs
// ---------------------------------------------------------------------------

describe('maximum size and hostile plans', () => {
  it('solves and audits the largest allowed plan (80 epics x 12 teams) deterministically', () => {
    const r = randomRound(4242, { departments: [12, 12], initiatives: [80, 80], blockerStyle: 'sparse', voteDensity: 0.3 });
    const t0 = performance.now();
    const a = solved(r);
    const audit = auditRound(r, a);
    const ms = performance.now() - t0;
    console.log(`80x12 solve + audit: ${ms.toFixed(0)} ms, ${audit.coalitionChecks} coalition checks`);
    expect(ms).toBeLessThan(10_000);
    expect(audit.coalitionChecks % 4095).toBe(0);
    expect(solved(JSON.parse(JSON.stringify(r)) as PlanningRound).snapshotCode).toBe(a.snapshotCode);
    for (const f of a.funded) expect(Object.values(f.copayCentsByDept).reduce((x, y) => x + y, 0)).toBe(f.costCents);
  });

  it.each([
    ['81 epics', (r: PlanningRound) => r.initiatives.push(...Array.from({ length: 81 - r.initiatives.length }, (_, i) => item(`X-${i + 1}`, 1, {})))],
    ['13 teams', (r: PlanningRound) => r.departments.push(...Array.from({ length: 12 }, (_, i) => ({ id: `T${i}`, name: 'x', budgetShareCents: 0 })))],
    ['points above 1,000,000,000', (r: PlanningRound) => (r.initiatives[0]!.rawDepartmentPoints = { A: 1_000_000_001 })],
    ['a budget above $1B', (r: PlanningRound) => (r.departments[0]!.budgetShareCents = r.totalBudgetCents = 100_000_000_001)],
  ])('refuses %s', (_, mutate) => {
    const r = round([item('X-0', 100, { A: 1 })], { A: 100 });
    mutate(r);
    const res = solveCutline(r);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('INVALID_INPUT');
  });

  it('funds a deep diamond of blockers in one piece', () => {
    const items: InitiativeSpec[] = [item('D-0', 100, {})];
    let join = 'D-0';
    for (let k = 1; k <= 26; k++) {
      items.push(item(`L-${k}`, 100, {}, { blockedByIds: [join] }), item(`R-${k}`, 100, {}, { blockedByIds: [join] }));
      items.push(item(`J-${k}`, 100, {}, { blockedByIds: [`L-${k}`, `R-${k}`] }));
      join = `J-${k}`;
    }
    items.push(item('TOP', 100, { A: 1 }, { blockedByIds: [join] }));
    expect(items).toHaveLength(80);
    const res = solved(round(items, { A: 8_000 }));
    expect(res.fundedIds).toHaveLength(80);
    expect(new Set(res.funded.map((f) => f.selectionStep))).toEqual(new Set([1]));
    expect(res.funded.find((f) => f.initiativeId === 'D-0')!.pulledInAsBlockerFor).toHaveLength(79);
  });

  it('a deep diamond one cent over budget funds nothing', () => {
    const items: InitiativeSpec[] = [item('D-0', 100, {}), item('TOP', 100, { A: 1 }, { blockedByIds: ['D-0'] })];
    const res = solved(round(items, { A: 199 }));
    expect(res.fundedIds).toEqual([]);
    expect(res.snapshotCode).toBeNull();
  });

  it('refuses a 5-epic Blocks loop and names all five', () => {
    const ids = ['C-1', 'C-2', 'C-3', 'C-4', 'C-5'];
    const items = ids.map((id, i) => item(id, 100, { A: 1 }, { blockedByIds: [ids[(i + 4) % 5]!] }));
    const res = solveCutline(round(items, { A: 1_000 }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('DEPENDENCY_CYCLE');
    expect([...res.cycleIds!].sort()).toEqual(ids);
    expect(res.snapshotCode).toBeNull();
  });

  it('splits a one-cent epic to the cent', () => {
    const res = solved(round([item('P-1', 1, { A: 1, B: 1, C: 1 })], { A: 1, B: 1, C: 1 }));
    expect(res.funded[0]!.copayCentsByDept).toEqual({ A: 1, B: 0, C: 0 });
    expect(res.leftoverCents).toBe(2);
  });

  it('a zero budget funds nothing, not even a free epic (only teams with money left can back a bundle)', () => {
    const res = solved(round([item('P-1', 0, { A: 1 }), item('P-2', 100, { A: 1 })], { A: 0 }));
    expect(res.fundedIds).toEqual([]);
    expect(res.snapshotCode).toBeNull();
  });

  it('with any budget left, a free epic is funded at $0.00', () => {
    const res = solved(round([item('P-1', 0, { A: 1 }), item('P-2', 100, { A: 1 })], { A: 1 }));
    expect(res.fundedIds).toContain('P-1');
    expect(res.funded.find((f) => f.initiativeId === 'P-1')!.copayCentsByDept).toEqual({ A: 0 });
  });

  it('funds nothing (and issues no snapshot) when every ballot is empty', () => {
    const r = JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound;
    for (const x of r.initiatives) x.rawDepartmentPoints = {};
    const res = solved(r);
    expect(res.fundedIds).toEqual([]);
    expect(res.snapshotCode).toBeNull();
    expect(auditRound(r, res).ejrViolations).toEqual([]);
  });

  it('a billion-point inflation attack changes nothing when points are normalized', () => {
    const r = JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound;
    const max = Math.max(...r.initiatives.map((x) => x.rawDepartmentPoints.MKT ?? 0));
    const factor = Math.floor(1_000_000_000 / max);
    for (const x of r.initiatives) if (x.rawDepartmentPoints.MKT) x.rawDepartmentPoints.MKT *= factor;
    expect(Math.max(...r.initiatives.map((x) => x.rawDepartmentPoints.MKT ?? 0))).toBeLessThanOrEqual(1_000_000_000);
    const base = solved(q3GtmOps);
    const after = solved(r);
    expect(after.fundedIds).toEqual(base.fundedIds);
    expect(after.funded.map((f) => f.copayCentsByDept)).toEqual(base.funded.map((f) => f.copayCentsByDept));
  });

  it('a billion points on one epic cannot starve the other teams', () => {
    const r = JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound;
    for (const x of r.initiatives) delete x.rawDepartmentPoints.MKT;
    r.initiatives.find((x) => x.id === 'MKT-202')!.rawDepartmentPoints.MKT = 1_000_000_000;
    const res = solved(r);
    const voters = r.departments.filter((d) => r.initiatives.some((x) => (x.rawDepartmentPoints[d.id] ?? 0) > 0));
    for (const d of voters) {
      if (d.id === 'MKT') continue;
      expect(res.fundedIds.some((id) => (r.initiatives.find((x) => x.id === id)!.rawDepartmentPoints[d.id] ?? 0) > 0), d.id).toBe(true);
    }
  });
});

describe('hostile Confluence tables', () => {
  const header = ['Key', 'Title', 'Team', 'Cost', 'Blocked By'];
  const cases: [string, AdfNode][] = [
    ['header only', adfDocument(table(header, [])) as AdfNode],
    ['missing cells', adfDocument(table(header, [['A-1'], ['A-2', 'Two']])) as AdfNode],
    ['extra cells', adfDocument(table(header, [['A-1', 'One', 'Ops', '$1', '', 'x', 'y', 'z']])) as AdfNode],
    ['10,000 rows', adfDocument(table(header, Array.from({ length: 10_000 }, (_, i) => [`R-${i + 1}`, 'Row', 'Ops', '$1', '']))) as AdfNode],
    ['100,000-character title', adfDocument(table(header, [['A-1', 'x'.repeat(100_000), 'Ops', '$1', '']])) as AdfNode],
    ['impossible numbers', adfDocument(table(header, [['A-1', 'One', 'Ops', '1e309', ''], ['A-2', 'Two', 'Ops', '-5', ''], ['A-3', 'Three', 'Ops', 'NaN', '']])) as AdfNode],
    ['a blocker loop', adfDocument(table(header, [['A-1', 'One', 'Ops', '$1', 'A-2'], ['A-2', 'Two', 'Ops', '$1', 'A-1']])) as AdfNode],
    ['no table at all', adfDocument({ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }) as AdfNode],
    ['unknown node types and odd attributes', { type: 'doc', content: [{ type: 'mysteryNode', attrs: { url: 'javascript:alert(1)' }, content: [{ type: 'table', content: [] }] }] }],
    ['empty document', { type: 'doc' }],
    [
      'tables nested 2,000 levels deep',
      (() => {
        let n: AdfNode = table(header, [['A-1', 'One', 'Ops', '$1', '']]);
        for (let i = 0; i < 2_000; i++) n = { type: 'panel', content: [n] };
        return { type: 'doc', content: [n] } as AdfNode;
      })(),
    ],
  ];

  it.each(cases)('%s: never throws, answers ok or a clear refusal', (_, doc) => {
    const t0 = performance.now();
    const r = roundFromAdf(doc, '1', 'Hostile');
    expect(performance.now() - t0).toBeLessThan(5_000);
    if (r.ok) {
      expect(r.round.initiatives.length).toBeLessThanOrEqual(80);
      for (const x of r.round.initiatives) {
        expect(x.title.length).toBeLessThanOrEqual(255);
        expect(Number.isSafeInteger(x.costCents) && x.costCents >= 0).toBe(true);
      }
    } else {
      expect(r.code).toMatch(/^[A-Z_]+$/);
      expect(r.message.length).toBeGreaterThan(0);
    }
  });

  it('a page body that is not JSON is reported, not thrown', async () => {
    const b = new FakeBackend().confluence('GET', /^\/wiki\/api\/v2\/pages\/\d+$/, { status: 200, body: { id: '1', title: 'x', body: { atlas_doc_format: { value: '{not json' } } } });
    const r = await importRoundFromConfluencePage('1', b.api);
    expect(!r.ok && r.code).toBe('CONFLUENCE_ERROR');
  });
});
