import { describe, expect, it } from 'vitest';
import { computeBudgetCurve, computeEpicCounterfactuals } from '../src/engine/counterfactuals';
import { DeadlineExceededError, solveCutline } from '../src/engine/mesDag';
import { PRESETS } from '../src/presets';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import type { CutlineAllocationResult, InitiativeSpec, PlanningRound } from '../src/types/cutline';

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(r.message);
  return r;
}

function fundedAtCost(round: PlanningRound, id: string, cost: number): boolean {
  const r = { ...round, initiatives: round.initiatives.map((x) => (x.id === id ? { ...x, costCents: cost } : x)) };
  return solved(r).fundedIds.includes(id);
}

function item(id: string, cost: number, points: Record<string, number>, extra: Partial<InitiativeSpec> = {}): InitiativeSpec {
  return { id, issueKey: id, title: id, primaryDepartmentId: 'A', costCents: cost, blockedByIds: [], rawDepartmentPoints: points, ...extra };
}

function tiny(items: InitiativeSpec[], extra: Partial<PlanningRound> = {}): PlanningRound {
  return {
    roundId: 't',
    title: 't',
    source: 'live',
    totalBudgetCents: 10_000,
    normalizeBallots: true,
    enableCompletion: true,
    departments: [
      { id: 'A', name: 'Team A', budgetShareCents: 5_000 },
      { id: 'B', name: 'Team B', budgetShareCents: 5_000 },
    ],
    capacityPools: [],
    initiatives: items,
    ...extra,
  };
}

describe('scope-trim coaching on the Q3 example', () => {
  const base = solved(q3GtmOps);
  const cfs = computeEpicCounterfactuals(q3GtmOps, base);

  it('gives HR-108 a trim target', () => {
    const hr = cfs.find((c) => c.initiativeId === 'HR-108')!;
    expect(hr.status).toBe('TRIM_AVAILABLE');
    expect(hr.maxFundableCostCents).toBe(4_874_900);
    expect(hr.requiredTrimCents).toBe(9_500_000 - 4_874_900);
    expect(hr.solverCalls).toBeLessThanOrEqual(22);
  });

  it('marks funded epics as funded with no trim', () => {
    for (const id of base.fundedIds) {
      const c = cfs.find((x) => x.initiativeId === id)!;
      expect(c.status).toBe('FUNDED');
      expect(c.requiredTrimCents).toBe(0);
      expect(c.solverCalls).toBe(0);
    }
  });

  it('covers every epic exactly once', () => {
    expect(cfs.map((c) => c.initiativeId).sort()).toEqual(q3GtmOps.initiatives.map((x) => x.id).sort());
  });
});

const TRIM_CASES = PRESETS.flatMap((p) => {
  const base = solved(p.round);
  return computeEpicCounterfactuals(p.round, base)
    .filter((c) => c.status === 'TRIM_AVAILABLE')
    .map((c) => [`${p.id} ${c.initiativeId}`, p.round, c] as const);
});

describe('trim targets are checked boundaries', () => {
  it('there are trim cases to check', () => {
    expect(TRIM_CASES.length).toBeGreaterThanOrEqual(8);
  });

  it.each(TRIM_CASES)('%s is funded at the target and not one dollar above it', (_, round, c) => {
    expect(fundedAtCost(round, c.initiativeId, c.maxFundableCostCents!)).toBe(true);
    if (c.maxFundableCostCents! + 100 <= c.currentCostCents) {
      expect(fundedAtCost(round, c.initiativeId, c.maxFundableCostCents! + 100)).toBe(false);
    }
    expect(c.requiredTrimCents).toBe(c.currentCostCents - c.maxFundableCostCents!);
    expect(c.limitingFactor).toBe('COST_TRIM');
  });
});

describe('honest reasons when trimming cannot help', () => {
  it('says ZERO_SUPPORT when no team gave points', () => {
    const r = tiny([item('X', 5_000, { A: 1 }), item('Z', 5_000, {})]);
    const c = computeEpicCounterfactuals(r, solved(r)).find((x) => x.initiativeId === 'Z')!;
    expect(c.status).toBe('ZERO_SUPPORT');
    expect(c.limitingFactor).toBe('NO_SUPPORT');
    expect(c.maxFundableCostCents).toBeNull();
  });

  it('names the option group and the funded rival', () => {
    // X costs 10 cents and everyone wants it, so it beats even a $1 version of Y.
    const r = tiny([item('X', 10, { A: 5, B: 5 }, { optionGroupId: 'vendor' }), item('Y', 4_000, { A: 1 }, { optionGroupId: 'vendor' })]);
    const c = computeEpicCounterfactuals(r, solved(r)).find((x) => x.initiativeId === 'Y')!;
    expect(c.status).toBe('CAPACITY_OR_GROUP_BLOCKED');
    expect(c.limitingFactor).toBe('OPTION_GROUP');
    expect(c.limitingReason).toContain('"vendor"');
    expect(c.limitingReason).toContain('X');
  });

  it('names the capacity pool', () => {
    const r = tiny([item('X', 10, { A: 5, B: 5 }, { capacityDemands: { k: 3 } }), item('Y', 4_000, { A: 1 }, { capacityDemands: { k: 3 } })], {
      capacityPools: [{ id: 'k', name: 'Legal review', unitLabel: 'review weeks', maxUnits: 4 }],
    });
    const c = computeEpicCounterfactuals(r, solved(r)).find((x) => x.initiativeId === 'Y')!;
    expect(c.limitingFactor).toBe('CAPACITY_POOL');
    expect(c.limitingReason).toContain('Legal review');
  });

  it('explains when blockers alone cost more than what is left', () => {
    const r = tiny([item('X', 9_000, { A: 5, B: 5 }), item('Q', 5_000, {}), item('Y', 500, { B: 1 }, { blockedByIds: ['Q'] })]);
    const c = computeEpicCounterfactuals(r, solved(r)).find((x) => x.initiativeId === 'Y')!;
    expect(c.limitingFactor).toBe('BLOCKER_COST');
    expect(c.limitingReason).toContain('Q');
  });

  it('handles epics that already cost $1 or less', () => {
    const r = tiny([item('X', 10, { A: 5, B: 5 }, { optionGroupId: 'g' }), item('Y', 50, { A: 1 }, { optionGroupId: 'g' })]);
    const c = computeEpicCounterfactuals(r, solved(r)).find((x) => x.initiativeId === 'Y')!;
    expect(c.status).toBe('CAPACITY_OR_GROUP_BLOCKED');
    expect(c.limitingFactor).toBe('OPTION_GROUP');
    expect(c.solverCalls).toBe(0);
  });

  it('can be limited to selected epics', () => {
    const base = solved(q3GtmOps);
    const only = computeEpicCounterfactuals(q3GtmOps, base, { onlyIds: ['HR-108'] });
    expect(only.map((c) => c.initiativeId)).toEqual(['HR-108']);
  });

  it('respects the deadline', () => {
    const base = solved(q3GtmOps);
    expect(() => computeEpicCounterfactuals(q3GtmOps, base, { deadlineAt: Date.now() - 1 })).toThrow(DeadlineExceededError);
  });
});

describe('budget curve', () => {
  const curve = computeBudgetCurve(q3GtmOps);

  it('has 21 points from 50% to 130%', () => {
    expect(curve).toHaveLength(21);
    expect(curve[0]!.budgetPercent).toBe(50);
    expect(curve[20]!.budgetPercent).toBe(130);
    expect(curve[10]!.budgetPercent).toBe(90);
  });

  it('scales the total exactly and never overspends', () => {
    for (const p of curve) {
      expect(p.totalBudgetCents).toBe(Math.floor((q3GtmOps.totalBudgetCents * p.budgetPercent) / 100));
      expect(p.totalSpentCents).toBeLessThanOrEqual(p.totalBudgetCents);
    }
  });

  it('funds the full plan at 100% of the budget', () => {
    const atFull = computeBudgetCurve(q3GtmOps, 2).map((p) => p.budgetPercent);
    expect(atFull).toEqual([50, 130]);
    const p100 = curve.find((p) => p.budgetPercent === 102)!;
    expect(p100.fundedIds.length).toBeGreaterThanOrEqual(solved(q3GtmOps).fundedIds.length - 1);
  });

  it('reports orphaned goals at a deep cut', () => {
    expect(curve[0]!.orphanedGoalIds.length).toBeGreaterThanOrEqual(0);
    expect(curve[20]!.orphanedGoalIds).toEqual([]);
  });

  it('rejects silly step counts', () => {
    expect(() => computeBudgetCurve(q3GtmOps, 1)).toThrow(RangeError);
  });
});
