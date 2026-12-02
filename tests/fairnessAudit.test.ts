import { describe, expect, it } from 'vitest';
import {
  auditRound,
  checkNoVeto,
  computeNaiveBaseline,
  computeShapleySplits,
  findOrphanedGoals,
  isEvenSplitVetoed,
  shapleyBenefitGame,
  verifyEjrPlus,
} from '../src/engine/fairnessAudit';
import { solveCutline } from '../src/engine/mesDag';
import { Rational } from '../src/engine/rational';
import { buildRoundModel } from '../src/engine/roundModel';
import { canonicalJson, computeSnapshotCode } from '../src/engine/snapshot';
import { PRESETS } from '../src/presets';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import type { CutlineAllocationResult, PlanningRound } from '../src/types/cutline';
import { mulberry32, randomRound } from './helpers/random';

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(r.message);
  return r;
}

const sumR = (xs: Rational[]) => xs.reduce((a, b) => a.add(b), Rational.ZERO);

describe('Shapley benefit game', () => {
  it('matches a hand calculation for two teams', () => {
    // v(1)=80, v(2)=60, v(12)=100 -> phi1 = (80 + 40)/2 = 60, phi2 = (60 + 20)/2 = 40.
    expect(shapleyBenefitGame(100, [80, 60]).map(String)).toEqual(['60/1', '40/1']);
  });

  it('gives equal shares to teams with equal benefits', () => {
    expect(shapleyBenefitGame(90, [50, 50, 50]).map(String)).toEqual(['30/1', '30/1', '30/1']);
  });

  it('charges a team with zero marginal value nothing', () => {
    // Team 1 alone covers the cost, so team 2 never adds value.
    expect(shapleyBenefitGame(100, [100, 0]).map(String)).toEqual(['100/1', '0/1']);
  });

  it('covers only the total benefit when benefits fall short of the cost', () => {
    const phi = shapleyBenefitGame(1000, [100, 200]);
    expect(sumR(phi).eq(Rational.fromInts(300))).toBe(true);
  });

  it('uses exact bigint math when the double path could overflow', () => {
    const phi = shapleyBenefitGame(90_000_000_000, Array.from({ length: 12 }, (_, i) => 10_000_000_000 + i));
    expect(sumR(phi).eq(Rational.fromInts(90_000_000_000))).toBe(true);
  });

  it.each(Array.from({ length: 25 }, (_, i) => i + 1))('is efficient, symmetric-safe and never above a team benefit (seed %i)', (seed) => {
    const rnd = mulberry32(seed);
    const k = 2 + Math.floor(rnd() * 9);
    const cost = 1 + Math.floor(rnd() * 5_000_000);
    const benefits = Array.from({ length: k }, () => Math.floor(rnd() * cost));
    const phi = shapleyBenefitGame(cost, benefits);
    const covered = Math.min(cost, benefits.reduce((a, b) => a + b, 0));
    expect(sumR(phi).eq(Rational.fromInts(covered))).toBe(true);
    phi.forEach((p, i) => {
      expect(p.gte(Rational.ZERO)).toBe(true);
      expect(p.lte(Rational.fromInts(benefits[i]!))).toBe(true);
    });
  });
});

describe('computeShapleySplits', () => {
  it('uses the benefit game for the Customer Proof Hub and rounds to the cent', () => {
    const res = solved(q3GtmOps);
    const split = computeShapleySplits(q3GtmOps, res.fundedIds)['CS-401']!;
    expect(split.game).toBe('benefit');
    expect(split.playerDeptIds).toEqual(['MKT', 'SALES', 'CS']);
    expect(split.coveredCents).toBe(8_000_000);
    expect(Object.values(split.roundedShareCentsByDept).reduce((a, b) => a + b, 0)).toBe(8_000_000);
  });

  it.each(Array.from({ length: 15 }, (_, i) => i + 1))('rounded shares always add up to the covered amount (seed %i)', (seed) => {
    const r = randomRound(seed);
    const res = solved(r);
    for (const s of Object.values(computeShapleySplits(r, res.fundedIds))) {
      expect(Object.values(s.roundedShareCentsByDept).reduce((a, b) => a + b, 0)).toBe(s.coveredCents);
      expect(s.playerDeptIds.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('naive baseline', () => {
  const naive = computeNaiveBaseline(q3GtmOps);

  it('starves HR and Legal in the Q3 example', () => {
    expect(naive.starvedDepartmentIds).toEqual(['HR', 'LEGAL']);
  });

  it('vetoes the shared Customer Proof Hub under an even split', () => {
    expect(naive.evenSplitVetoedIds).toEqual(['CS-401']);
    expect(naive.naiveFundedIds).not.toContain('CS-401');
  });

  it('funds the EMEA roadshow without its required blocker', () => {
    expect(naive.unfundedBlockerViolations).toEqual([{ initiativeId: 'MKT-201', missingBlockerIds: ['OPS-101'] }]);
  });

  it('stays inside the budget and charges what it funds', () => {
    expect(naive.naiveSpentCents).toBeLessThanOrEqual(q3GtmOps.totalBudgetCents);
    expect(Object.values(naive.naiveSpentCentsByDept).reduce((a, b) => a + b, 0)).toBe(naive.naiveSpentCents);
  });

  it('ranks by raw points per dollar', () => {
    expect(naive.naiveRankingIds[0]).toBe('SALES-303');
    expect(naive.naiveRankingIds.at(-1)).toBe('OPS-101');
  });

  it('even-split veto needs benefits above cost and one team below an even share', () => {
    const built = buildRoundModel(q3GtmOps);
    if (!built.ok) throw new Error();
    const m = built.model;
    expect(isEvenSplitVetoed(m, m.itemIndex.get('CS-401')!)).toBe(true);
    expect(isEvenSplitVetoed(m, m.itemIndex.get('HR-108')!)).toBe(false);
  });
});

describe('EJR+ style coalition check', () => {
  it.each(PRESETS.map((p) => [p.id, p.round] as const))('finds no under-served group in the %s Cutline plan', (_, round) => {
    const res = solved(round);
    const ejr = verifyEjrPlus(round, res);
    expect(ejr.satisfied).toBe(true);
    expect(ejr.violations).toEqual([]);
  });

  it('flags groups when nothing is funded at all', () => {
    const ejr = verifyEjrPlus(q3GtmOps, { fundedIds: [] });
    expect(ejr.satisfied).toBe(false);
    expect(ejr.violations.every((v) => v.kind === 'ZERO_UTILITY_GROUP')).toBe(true);
    const hr = ejr.violations.find((v) => v.initiativeId === 'HR-109')!;
    expect(hr.coalitionDeptIds).toEqual(['HR']);
    expect(hr.coalitionBudgetCents).toBeGreaterThanOrEqual(hr.bundleCostCents);
  });

  it('flags the naive plan for starving HR', () => {
    const naive = computeNaiveBaseline(q3GtmOps);
    const ejr = verifyEjrPlus(q3GtmOps, { fundedIds: naive.naiveFundedIds });
    expect(ejr.violations.some((v) => v.coalitionDeptIds.includes('HR'))).toBe(true);
  });

  it('checks every coalition of teams for every candidate bundle', () => {
    const res = solved(q3GtmOps);
    const ejr = verifyEjrPlus(q3GtmOps, res);
    const unfundedSupported = q3GtmOps.initiatives.filter(
      (x) => !res.fundedIds.includes(x.id) && Object.values(x.rawDepartmentPoints).some((v) => v > 0),
    );
    expect(ejr.coalitionChecks % (2 ** 6 - 1)).toBe(0);
    expect(ejr.coalitionChecks / (2 ** 6 - 1)).toBeLessThanOrEqual(unfundedSupported.length);
  });
});

describe('no-veto check', () => {
  it('passes for the Customer Proof Hub under Cutline', () => {
    const res = solved(q3GtmOps);
    const check = checkNoVeto(q3GtmOps, res).find((c) => c.initiativeId === 'CS-401')!;
    expect(check).toEqual({ initiativeId: 'CS-401', applicable: true, satisfied: true, overBenefitDeptIds: [] });
  });

  it('fails when a team is charged more than its estimated benefit', () => {
    const fake = {
      funded: [{ initiativeId: 'CS-401', costCents: 8_000_000, copayCentsByDept: { MKT: 2_000_000, SALES: 2_000_000, CS: 4_000_000 } }],
    } as unknown as CutlineAllocationResult;
    const [check] = checkNoVeto(q3GtmOps, fake);
    expect(check!.satisfied).toBe(false);
    expect(check!.overBenefitDeptIds).toEqual(['CS']);
  });
});

describe('orphaned goals', () => {
  it('lists goals with nothing funded', () => {
    const orphans = findOrphanedGoals(q3GtmOps, ['MKT-201']);
    expect(orphans.map((g) => g.goalId)).toEqual(['goal-close', 'goal-compliance', 'goal-people', 'goal-retention']);
    expect(orphans.find((g) => g.goalId === 'goal-people')!.goalName).toBe('Hire and grow great managers');
  });

  it('has no orphans in the Q3 Cutline plan', () => {
    expect(auditRound(q3GtmOps, solved(q3GtmOps)).orphanedGoals).toEqual([]);
  });
});

describe('snapshot code', () => {
  it('sorts object keys and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: [3, 1, { d: undefined, c: 'x' }] })).toBe('{"a":[3,1,{"c":"x"}],"b":1}');
  });

  it('rejects non-finite numbers', () => {
    expect(() => canonicalJson({ x: Number.NaN })).toThrow(TypeError);
  });

  it('is 64 hex characters, stable, and changes when a co-pay changes', () => {
    const res = solved(q3GtmOps);
    const code = computeSnapshotCode(q3GtmOps, res)!;
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(res.snapshotCode).toBe(code);
    const tweaked = JSON.parse(JSON.stringify(res)) as CutlineAllocationResult;
    tweaked.funded[0]!.copayCentsByDept.HR! += 1;
    expect(computeSnapshotCode(q3GtmOps, tweaked)).not.toBe(code);
  });

  it('is not issued when nothing is funded', () => {
    expect(computeSnapshotCode(q3GtmOps, { ok: true, fundedIds: [], funded: [] })).toBeNull();
  });
});
