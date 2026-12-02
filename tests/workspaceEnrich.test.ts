import { describe, expect, it } from 'vitest';
import { explainEpicFunding } from '../src/services/actions';
import { MAX_EAGER_COUNTERFACTUALS, createWorkspace, type HandlerResult } from '../src/services/workspace';
import type { BudgetBreakpointPoint, CutlineAllocationResult, EpicCounterfactual, PlanningRound } from '../src/types/cutline';
import { FakeBackend, jiraIssue } from './helpers/fakeApi';
import { MemoryStore } from './helpers/store';

const A = { accountId: 'acc-alice' };

type Plan = HandlerResult & {
  round: PlanningRound;
  result: CutlineAllocationResult;
  counterfactuals: EpicCounterfactual[];
  counterfactualsComplete: boolean;
  budgetCurve: BudgetBreakpointPoint[];
  canUndo: boolean;
};

function setup() {
  const store = new MemoryStore();
  const backend = new FakeBackend().withUser('acc-alice', 'Alice Admin').withIssueSecurity();
  return { store, backend, h: createWorkspace({ store, api: backend.api }) };
}

describe('evaluate() extras for the UI', () => {
  it('includes trim targets for every deferred epic and the 21-point budget curve', async () => {
    const { h } = setup();
    const r = (await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A)) as Plan;
    expect(r.counterfactualsComplete).toBe(true);
    expect(r.counterfactuals.map((c) => c.initiativeId).sort()).toEqual([...r.result.unfundedIds].sort());
    const hr = r.counterfactuals.find((c) => c.initiativeId === 'HR-108')!;
    expect(hr).toEqual(expect.objectContaining({ status: 'TRIM_AVAILABLE', maxFundableCostCents: 4_874_900, requiredTrimCents: 4_625_100 }));
    expect(r.budgetCurve).toHaveLength(21);
    expect(r.budgetCurve[0]!.budgetPercent).toBe(50);
    expect(r.budgetCurve[20]!.budgetPercent).toBe(130);
    expect(r.budgetCurve[0]!.totalBudgetCents).toBe(45_000_000);
  });

  it('the curve previews exactly what committing that budget gives', async () => {
    const { h } = setup();
    const r = (await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A)) as Plan;
    const point = r.budgetCurve.find((p) => p.budgetPercent === 70)!;
    const after = (await h.updateRoundParameters!({ totalBudgetDollars: point.totalBudgetCents / 100 }, A)) as Plan;
    expect(after.result.fundedIds).toEqual(point.fundedIds);
    expect(after.result.totalSpentCents).toBe(point.totalSpentCents);
  });

  it('defers trim targets to an on-demand call when more than 25 epics miss the cut', async () => {
    const { h, backend } = setup();
    backend.jira('GET', /^\/rest\/api\/3\/field$/, { status: 200, body: [] });
    backend.jira('POST', /^\/rest\/api\/3\/search\/jql$/, {
      status: 200,
      body: { issues: Array.from({ length: 30 }, (_, i) => jiraIssue({ key: `OPS-${i + 1}`, components: ['Finance'], priority: 'Low' })) },
    });
    const r = (await h.scanLiveJiraProject!({ projectKey: 'OPS', totalBudgetDollars: 100 }, A)) as Plan;
    expect(r.result.unfundedIds.length).toBeGreaterThan(MAX_EAGER_COUNTERFACTUALS);
    expect(r.counterfactuals).toEqual([]);
    expect(r.counterfactualsComplete).toBe(false);
    const more = await h.computeDeferredCounterfactuals!({ initiativeIds: ['OPS-1', 'OPS-2', 'NOT-1'] }, A);
    expect(more.ok).toBe(true);
    expect((more.counterfactuals as EpicCounterfactual[]).map((c) => c.initiativeId)).toEqual(['OPS-1', 'OPS-2']);
    expect(more.complete).toBe(true);
  });

  it('the on-demand call needs a working copy', async () => {
    const { h } = setup();
    expect((await h.computeDeferredCounterfactuals!({}, A)).code).toBe('NO_WORKING_COPY');
  });
});

describe('canUndo on every working-copy change', () => {
  it('reports whether Undo is available after each change', async () => {
    const { h } = setup();
    expect(((await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A)) as Plan).canUndo).toBe(false);
    expect(((await h.simulateScopeTrimOnCopy!({ initiativeId: 'HR-108', newCostDollars: 48_749 }, A)) as Plan).canUndo).toBe(true);
    expect(((await h.undoWorkingCopy!({}, A)) as Plan).canUndo).toBe(false);
    expect(((await h.updateRoundParameters!({ enableCompletion: false }, A)) as Plan).canUndo).toBe(true);
    expect(((await h.loadPresetRound!({ presetId: 'balanced-consensus' }, A)) as Plan).canUndo).toBe(true);
  });
});

describe('what-if team points on the working copy', () => {
  it('replaces one team\'s points across every epic', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = (await h.updateRoundParameters!({ departmentPoints: { HR: { 'HR-108': '9', 'HR-109': 0 } } }, A)) as Plan;
    expect(r.round.initiatives.find((x) => x.id === 'HR-108')!.rawDepartmentPoints).toEqual({ HR: 9 });
    expect(r.round.initiatives.find((x) => x.id === 'HR-109')!.rawDepartmentPoints).toEqual({});
    expect(r.result.fundedIds).toContain('HR-108');
  });

  it('10x score inflation changes nothing when team points are normalized', async () => {
    const { h } = setup();
    const before = (await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A)) as Plan;
    const mkt = Object.fromEntries(before.round.initiatives.map((x) => [x.id, (x.rawDepartmentPoints.MKT ?? 0) * 10]));
    const after = (await h.updateRoundParameters!({ departmentPoints: { MKT: mkt } }, A)) as Plan;
    expect(after.round.initiatives.find((x) => x.id === 'MKT-201')!.rawDepartmentPoints.MKT).toBe(2000);
    expect(after.result.fundedIds).toEqual(before.result.fundedIds);
    expect(after.result.funded.map((f) => f.copayCentsByDept)).toEqual(before.result.funded.map((f) => f.copayCentsByDept));
  });

  it('without normalization, the same inflation does change the outcome', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const before = (await h.updateRoundParameters!({ normalizeBallots: false }, A)) as Plan;
    const mkt = Object.fromEntries(before.round.initiatives.map((x) => [x.id, (x.rawDepartmentPoints.MKT ?? 0) * 10]));
    const after = (await h.updateRoundParameters!({ departmentPoints: { MKT: mkt } }, A)) as Plan;
    expect(JSON.stringify(after.result.funded.map((f) => f.copayCentsByDept))).not.toBe(JSON.stringify(before.result.funded.map((f) => f.copayCentsByDept)));
  });

  it.each([
    [{ NOPE: {} }, 'Team NOPE is not in this plan.'],
    [{ HR: { 'X-1': 3 } }, 'Not in this plan: X-1.'],
    [{ HR: 5 }, 'Points for HR must be a list of epic points.'],
  ])('rejects %o', async (departmentPoints, message) => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.updateRoundParameters!({ departmentPoints }, A);
    expect(r).toEqual({ ok: false, code: 'INVALID_INPUT', message });
  });

  it('never touches shared project ballots', async () => {
    const { h, store } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    await h.updateRoundParameters!({ departmentPoints: { HR: { 'HR-108': 9 } } }, A);
    expect(await store.listKeys('cutline:project-')).toEqual([]);
  });
});

describe('structured issue panel details', () => {
  const env = () => ({ store: new MemoryStore(), accountId: 'acc-alice' });

  it('describes a funded shared epic', async () => {
    const r = await explainEpicFunding({ issueKey: 'CS-401' }, env());
    expect(r.details).toEqual(
      expect.objectContaining({
        issueKey: 'CS-401',
        title: 'Customer Proof Hub',
        costCents: 8_000_000,
        funded: true,
        fundedCount: 10,
        totalInitiatives: 16,
        pulledInAsBlockerFor: [],
        maxFundableCostCents: 8_000_000,
        requiredTrimCents: 0,
      }),
    );
    expect(r.details!.selectionStep).toBeGreaterThan(0);
    expect(r.details!.copayByTeam).toEqual([
      { departmentId: 'MKT', team: 'Marketing', cents: 3_074_596, formatted: '$30,745.96' },
      { departmentId: 'SALES', team: 'Sales', cents: 3_861_121, formatted: '$38,611.21' },
      { departmentId: 'CS', team: 'Customer Support', cents: 1_064_283, formatted: '$10,642.83' },
    ]);
    expect(r.details!.teamIndexById).toEqual({ MKT: 0, SALES: 1, CS: 2, HR: 3, LEGAL: 4, FIN: 5 });
  });

  it('describes a deferred epic with its trim target', async () => {
    const r = await explainEpicFunding({ issueKey: 'HR-108' }, env());
    expect(r.details).toEqual(
      expect.objectContaining({ funded: false, selectionStep: null, copayByTeam: [], maxFundableCostCents: 4_874_900, requiredTrimCents: 4_625_100, status: 'TRIM_AVAILABLE' }),
    );
  });

  it('keeps the Phase 1 fields', async () => {
    const r = await explainEpicFunding({ issueKey: 'HR-108' }, env());
    for (const k of ['plan', 'status', 'limitingFactor', 'limitingReason', 'currentCost', 'maxFundableCost', 'requiredTrim', 'solverCalls', 'exactShareCentsByTeam', 'note']) {
      expect(r.details).toHaveProperty(k);
    }
  });

  it('the issue panel resolver returns the structured details', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.getEpicFundingPanel!({}, { ...A, extension: { issue: { key: 'OPS-101' }, project: { key: 'OPS' } } });
    expect((r.details as { pulledInAsBlockerFor: string[] }).pulledInAsBlockerFor).toEqual(['MKT-201']);
  });
});
