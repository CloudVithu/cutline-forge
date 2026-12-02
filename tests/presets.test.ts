import { describe, expect, it } from 'vitest';
import { auditRound, computeNaiveBaseline } from '../src/engine/fairnessAudit';
import { computeEpicCounterfactuals } from '../src/engine/counterfactuals';
import { solveCutline } from '../src/engine/mesDag';
import { formatCents } from '../src/engine/money';
import { DEFAULT_PRESET_ID, PRESETS, clonePresetRound, getPreset } from '../src/presets';
import type { CutlineAllocationResult, PlanningRound } from '../src/types/cutline';

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(r.message);
  return r;
}

const ASCII = /^[\x20-\x7e\n]*$/;
const CASES = PRESETS.map((p) => [p.id, p] as const);

describe.each(CASES)('preset %s', (_, preset) => {
  const round = preset.round;
  const res = solved(round);
  const audit = auditRound(round, res);

  it('is a valid round with a snapshot code', () => {
    expect(res.snapshotCode).toMatch(/^[0-9a-f]{64}$/);
    expect(round.presetId).toBe(preset.id);
    expect(round.source).toBe('preset');
  });

  it('passes the coalition check and the no-veto check', () => {
    expect(audit.ejrPlusSatisfied).toBe(true);
    expect(audit.noVetoSatisfied).toBe(true);
  });

  it('splits every funded epic to the exact cent', () => {
    for (const f of res.funded) expect(Object.values(f.copayCentsByDept).reduce((a, b) => a + b, 0)).toBe(f.costCents);
  });

  it('asks for more than the budget, so there is a real cutline', () => {
    expect(round.initiatives.reduce((a, x) => a + x.costCents, 0)).toBeGreaterThan(round.totalBudgetCents);
    expect(res.unfundedIds.length).toBeGreaterThan(0);
  });

  it('uses plain ASCII text', () => {
    expect(preset.title).toMatch(ASCII);
    expect(preset.summary).toMatch(ASCII);
    for (const x of round.initiatives) expect(x.title).toMatch(ASCII);
    for (const d of round.departments) expect(d.name).toMatch(ASCII);
  });

  it('is cloned deeply so callers cannot change the built-in example', () => {
    const copy = clonePresetRound(preset.id)!;
    copy.initiatives[0]!.costCents += 1;
    expect(getPreset(preset.id)!.round.initiatives[0]!.costCents).toBe(round.initiatives[0]!.costCents);
  });
});

describe('Q3 six-team example (the flagship story)', () => {
  const p = getPreset('q3-gtm-ops')!;
  const round = p.round;
  const res = solved(round);
  const naive = computeNaiveBaseline(round);

  it('is the default example', () => {
    expect(DEFAULT_PRESET_ID).toBe('q3-gtm-ops');
  });

  it('brings $1.8M of epics from six teams to a $900K meeting', () => {
    expect(round.departments).toHaveLength(6);
    expect(round.initiatives).toHaveLength(16);
    expect(round.initiatives.reduce((a, x) => a + x.costCents, 0)).toBe(180_000_000);
    expect(round.totalBudgetCents).toBe(90_000_000);
  });

  it('matches the headline used in the agent prompt', () => {
    const headline = `${res.fundedIds.length} of ${round.initiatives.length} epics funded, ${formatCents(res.totalSpentCents)} of ${formatCents(res.totalBudgetCents)} used.`;
    expect(headline).toBe('10 of 16 epics funded, $888,000 of $900,000 used.');
  });

  it('naive voting starves HR and Legal; Cutline funds both', () => {
    expect(naive.starvedDepartmentIds).toEqual(['HR', 'LEGAL']);
    const wants = (dept: string) => round.initiatives.filter((x) => (x.rawDepartmentPoints[dept] ?? 0) > 0).map((x) => x.id);
    expect(res.fundedIds.some((id) => wants('HR').includes(id))).toBe(true);
    expect(res.fundedIds.some((id) => wants('LEGAL').includes(id))).toBe(true);
  });

  it('naive voting kills the $80K Customer Proof Hub; Cutline funds it within every team benefit', () => {
    expect(round.initiatives.find((x) => x.id === 'CS-401')!.costCents).toBe(8_000_000);
    expect(naive.evenSplitVetoedIds).toContain('CS-401');
    const hub = res.funded.find((f) => f.initiativeId === 'CS-401')!;
    const benefit = round.initiatives.find((x) => x.id === 'CS-401')!.estimatedDepartmentBenefitCents!;
    for (const [d, v] of Object.entries(hub.copayCentsByDept)) expect(v).toBeLessThanOrEqual(benefit[d] ?? 0);
  });

  it('naive voting funds the EMEA roadshow without its $35K blocker; Cutline funds them together', () => {
    expect(round.initiatives.find((x) => x.id === 'OPS-101')!.costCents).toBe(3_500_000);
    expect(naive.naiveFundedIds).toContain('MKT-201');
    expect(naive.naiveFundedIds).not.toContain('OPS-101');
    const ops = res.funded.find((f) => f.initiativeId === 'OPS-101')!;
    expect(ops.pulledInAsBlockerFor).toEqual(['MKT-201']);
    expect(ops.selectionStep).toBe(res.funded.find((f) => f.initiativeId === 'MKT-201')!.selectionStep);
  });

  it('gives HR-108 an exact scope-trim target', () => {
    expect(res.fundedIds).not.toContain('HR-108');
    const [cf] = computeEpicCounterfactuals(round, res, { onlyIds: ['HR-108'] });
    expect(cf!.status).toBe('TRIM_AVAILABLE');
    expect(cf!.requiredTrimCents).toBeGreaterThan(0);
  });

  it('defeats score inflation: Marketing scoring 10x higher changes nothing', () => {
    const inflated = clonePresetRound('q3-gtm-ops')!;
    for (const x of inflated.initiatives) if (x.rawDepartmentPoints.MKT) x.rawDepartmentPoints.MKT *= 10;
    const after = solved(inflated);
    expect(after.fundedIds).toEqual(res.fundedIds);
    expect(after.funded.map((f) => f.copayCentsByDept)).toEqual(res.funded.map((f) => f.copayCentsByDept));
  });
});

describe('annual marketing mix', () => {
  const round = getPreset('annual-marketing-mix')!.round;
  const res = solved(round);
  const naive = computeNaiveBaseline(round);

  it('naive voting overbooks the creative studio; Cutline does not', () => {
    expect(naive.capacityOverruns.map((o) => o.poolId)).toEqual(['studio']);
    const used = round.initiatives.filter((x) => res.fundedIds.includes(x.id)).reduce((a, x) => a + (x.capacityDemands?.studio ?? 0), 0);
    expect(used).toBeLessThanOrEqual(20);
  });

  it('funds at most one creative agency', () => {
    expect(res.fundedIds.filter((id) => id === 'MIX-1' || id === 'MIX-2').length).toBeLessThanOrEqual(1);
  });

  it('Demand Gen scoring 100x higher than everyone else does not buy it extra budget', () => {
    const calm = clonePresetRound('annual-marketing-mix')!;
    for (const x of calm.initiatives) if (x.rawDepartmentPoints.DEMAND) x.rawDepartmentPoints.DEMAND /= 100;
    expect(solved(calm).fundedIds).toEqual(res.fundedIds);
  });
});

describe('shared operations enablement', () => {
  const round = getPreset('shared-ops-enablement')!.round;
  const res = solved(round);
  const naive = computeNaiveBaseline(round);

  it('naive voting funds three projects without the single sign-on rollout they need', () => {
    expect(naive.unfundedBlockerViolations.map((v) => v.initiativeId).sort()).toEqual(['ENB-2', 'ENB-3', 'ENB-4']);
    expect(naive.unfundedBlockerViolations.every((v) => v.missingBlockerIds.join() === 'ENB-1')).toBe(true);
  });

  it('Cutline funds single sign-on once, before anything that needs it', () => {
    const sso = res.funded.find((f) => f.initiativeId === 'ENB-1')!;
    for (const id of ['ENB-2', 'ENB-3', 'ENB-4']) {
      const f = res.funded.find((x) => x.initiativeId === id);
      if (f) expect(f.selectionStep).toBeGreaterThanOrEqual(sso.selectionStep);
    }
  });

  it('splits the shared warehouse across the teams that benefit', () => {
    const wh = res.funded.find((f) => f.initiativeId === 'ENB-5')!;
    expect(Object.values(wh.copayCentsByDept).filter((v) => v > 0).length).toBeGreaterThanOrEqual(3);
  });
});

describe('balanced consensus', () => {
  it('Cutline and naive ranking fund the same epics when the room is fair', () => {
    const round = getPreset('balanced-consensus')!.round;
    expect([...solved(round).fundedIds].sort()).toEqual([...computeNaiveBaseline(round).naiveFundedIds].sort());
  });
});
