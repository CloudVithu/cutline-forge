/**
 * Fairness audit: naive baseline, exhaustive coalition (EJR+ style) check,
 * exact Shapley cost splits, the no-veto check, orphaned goals, and the
 * snapshot code.
 */
import type {
  CutlineAllocationResult,
  EjrViolation,
  FairnessAuditResult,
  NaiveComparisonResult,
  NoVetoCheck,
  OrphanedGoal,
  PlanningRound,
  ShapleySplit,
} from '../types/cutline';
import { FeasibilityState } from './mesDag';
import { Rational, asciiCompare, controlledHamiltonRound } from './rational';
import { buildRoundModel, type RoundModel } from './roundModel';

export { computeSnapshotCode } from './snapshot';

function modelOrThrow(round: PlanningRound): RoundModel {
  const built = buildRoundModel(round);
  if (!built.ok) throw new Error(built.message);
  return built.model;
}

// ---------------------------------------------------------------------------
// Naive baseline: rank by raw points per dollar, ignore Blocks links.
// ---------------------------------------------------------------------------

/** Teams with a positive benefit estimate for this initiative, in round order. */
function beneficiaries(m: RoundModel, p: number): number[] {
  const est = m.round.initiatives[p]!.estimatedDepartmentBenefitCents;
  if (!est) return [];
  return m.deptIds.map((d, i) => ((est[d] ?? 0) > 0 ? i : -1)).filter((i) => i >= 0);
}

/**
 * Even-split veto: total estimated benefit is more than the cost, yet an even
 * split across the k benefiting teams charges some team more than its own
 * benefit, so that team would refuse.
 */
export function isEvenSplitVetoed(m: RoundModel, p: number): boolean {
  const ben = beneficiaries(m, p);
  if (ben.length < 2) return false;
  const est = m.round.initiatives[p]!.estimatedDepartmentBenefitCents!;
  const cost = m.costs[p]!;
  const total = ben.reduce((a, i) => a + est[m.deptIds[i]!]!, 0);
  if (total <= cost) return false;
  const k = ben.length;
  return ben.some((i) => est[m.deptIds[i]!]! * k < cost);
}

export function computeNaiveBaseline(round: PlanningRound): NaiveComparisonResult {
  const m = modelOrThrow(round);
  const P = m.itemIds.length;
  const rawSum = round.initiatives.map((x) => Object.values(x.rawDepartmentPoints).reduce((a, b) => a + b, 0));
  const order = m.itemIds.map((_, p) => p);
  order.sort((a, b) => {
    // Higher points per dollar first: rawSum[a]/cost[a] vs rawSum[b]/cost[b].
    const l = BigInt(rawSum[a]!) * BigInt(m.costs[b]!);
    const r = BigInt(rawSum[b]!) * BigInt(m.costs[a]!);
    if (l !== r) return l > r ? -1 : 1;
    if (m.costs[a] !== m.costs[b]) return m.costs[a]! - m.costs[b]!;
    return asciiCompare(m.itemIds[a]!, m.itemIds[b]!);
  });
  const vetoed = new Set<number>();
  for (let p = 0; p < P; p++) if (isEvenSplitVetoed(m, p)) vetoed.add(p);

  let left = round.totalBudgetCents;
  const funded: number[] = [];
  const spent: Record<string, number> = Object.fromEntries(m.deptIds.map((d) => [d, 0]));
  for (const p of order) {
    if (rawSum[p] === 0 || vetoed.has(p) || m.costs[p]! > left) continue;
    funded.push(p);
    left -= m.costs[p]!;
    const ben = beneficiaries(m, p);
    if (ben.length >= 2) {
      // Even split across benefiting teams, to the cent.
      const ids = ben.map((i) => m.deptIds[i]!);
      const exact = ben.map(() => Rational.of(BigInt(m.costs[p]!), BigInt(ben.length)));
      const cents = controlledHamiltonRound(exact, BigInt(m.costs[p]!), ids);
      ids.forEach((d, j) => (spent[d]! += Number(cents[j]!)));
    } else {
      spent[round.initiatives[p]!.primaryDepartmentId]! += m.costs[p]!;
    }
  }
  const fundedSet = new Set(funded);
  const starved = m.deptIds.filter((_, i) => {
    if (m.rawTotals[i] === 0n) return false;
    return !funded.some((p) => (round.initiatives[p]!.rawDepartmentPoints[m.deptIds[i]!] ?? 0) > 0);
  });
  const violations = funded
    .map((p) => ({
      initiativeId: m.itemIds[p]!,
      missingBlockerIds: m.ancestors[p]!.filter((q) => !fundedSet.has(q)).map((q) => m.itemIds[q]!).sort(asciiCompare),
    }))
    .filter((v) => v.missingBlockerIds.length > 0);
  const capacityOverruns = round.capacityPools
    .map((pool, k) => ({
      poolId: pool.id,
      poolName: pool.name,
      usedUnits: funded.reduce((a, p) => a + m.demand[k]![p]!, 0),
      maxUnits: pool.maxUnits,
    }))
    .filter((o) => o.usedUnits > o.maxUnits);
  const optionGroupConflicts = m.groupIds
    .map((g, gi) => ({
      optionGroupId: g,
      initiativeIds: funded.filter((p) => m.groupOf[p] === gi).map((p) => m.itemIds[p]!).sort(asciiCompare),
    }))
    .filter((c) => c.initiativeIds.length > 1);
  return {
    naiveFundedIds: funded.map((p) => m.itemIds[p]!),
    naiveSpentCents: round.totalBudgetCents - left,
    naiveSpentCentsByDept: spent,
    starvedDepartmentIds: starved,
    unfundedBlockerViolations: violations,
    evenSplitVetoedIds: [...vetoed].sort((a, b) => a - b).map((p) => m.itemIds[p]!),
    capacityOverruns,
    optionGroupConflicts,
    naiveRankingIds: order.map((p) => m.itemIds[p]!),
  };
}

// ---------------------------------------------------------------------------
// Exhaustive coalition check (EJR+ style, up to one bundle).
// ---------------------------------------------------------------------------

function popcount(x: number): number {
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

/**
 * Exhaustive coalition check in the spirit of EJR+ (up to one epic).
 *
 * For every unfunded supported epic p, let T be p plus its unfunded blockers,
 * and keep T only if it could be funded on its own (budget, pools, option
 * groups). For every coalition S of teams (all 2^n - 1 of them) whose
 * combined fair share covers cost(T), and whose members all value T:
 *
 * - ZERO_UTILITY_GROUP: every member got nothing from the plan.
 * - UNDER_REPRESENTED_GROUP: every member would still value T more than what
 *   it got even after adding any single epic of T ("up to one epic").
 *
 * Each (p, smallest claiming coalition) is reported. This is a check we run
 * and report, not a guarantee: equal-shares methods are designed to pass it,
 * but blockers, pools, option groups and the completion pass can break it.
 */
export function verifyEjrPlus(
  round: PlanningRound,
  result: Pick<CutlineAllocationResult, 'fundedIds'>,
): { satisfied: boolean; violations: EjrViolation[]; coalitionChecks: number } {
  const m = modelOrThrow(round);
  const N = m.deptIds.length;
  const fs = new FeasibilityState(m);
  fs.fund(result.fundedIds.map((id) => m.itemIndex.get(id)!));
  const alone = new FeasibilityState(m);
  // Utility already received, per team, as integers over L.
  const got = m.deptIds.map((_, i) => {
    let s = 0n;
    for (let p = 0; p < m.itemIds.length; p++) if (fs.funded[p]) s += m.R[i]![p]!;
    return s;
  });
  const full = (1 << N) - 1;
  const budget = new Array<number>(full + 1).fill(0);
  for (let mask = 1; mask <= full; mask++) {
    const low = mask & -mask;
    budget[mask] = budget[mask ^ low]! + round.departments[31 - Math.clz32(low)]!.budgetShareCents;
  }
  const violations: EjrViolation[] = [];
  let bundles = 0;
  for (let p = 0; p < m.itemIds.length; p++) {
    if (fs.funded[p] || m.itemSumR[p] === 0n) continue;
    const T = fs.closure(p);
    if (!alone.feasible(T)) continue;
    bundles++;
    const cost = T.reduce((a, x) => a + m.costs[x]!, 0);
    let under = 0;
    let zero = 0;
    for (let i = 0; i < N; i++) {
      let u = 0n;
      let best = 0n;
      for (const x of T) {
        const r = m.R[i]![x]!;
        u += r;
        if (r > best) best = r;
      }
      if (u === 0n) continue;
      if (got[i] === 0n) zero |= 1 << i;
      if (got[i]! + best < u) under |= 1 << i;
    }
    const better = (a: number, b: number): boolean => {
      if (b < 0) return true;
      const pa = popcount(a);
      const pb = popcount(b);
      if (pa !== pb) return pa < pb;
      const ia = m.deptIds.filter((_, i) => a & (1 << i)).sort(asciiCompare).join(',');
      const ib = m.deptIds.filter((_, i) => b & (1 << i)).sort(asciiCompare).join(',');
      return ia < ib;
    };
    let claims = 0;
    let best = -1;
    let bestZero = -1;
    for (let mask = 1; mask <= full; mask++) {
      if (budget[mask]! < cost) continue;
      const isZero = (mask & zero) === mask;
      const isUnder = (mask & under) === mask;
      if (!isZero && !isUnder) continue;
      claims++;
      if (better(mask, best)) best = mask;
      if (isZero && better(mask, bestZero)) bestZero = mask;
    }
    if (claims === 0) continue;
    const chosen = bestZero >= 0 ? bestZero : best;
    violations.push({
      kind: bestZero >= 0 ? 'ZERO_UTILITY_GROUP' : 'UNDER_REPRESENTED_GROUP',
      coalitionDeptIds: m.deptIds.filter((_, i) => chosen & (1 << i)).sort(asciiCompare),
      coalitionBudgetCents: budget[chosen]!,
      initiativeId: m.itemIds[p]!,
      bundleIds: T.map((x) => m.itemIds[x]!).sort(asciiCompare),
      bundleCostCents: cost,
      claimingCoalitions: claims,
    });
  }
  return { satisfied: violations.length === 0, violations, coalitionChecks: full * bundles };
}

// ---------------------------------------------------------------------------
// Exact Shapley cost splits over all 2^k coalitions.
// ---------------------------------------------------------------------------

function factorial(n: number): bigint {
  let f = 1n;
  for (let k = 2; k <= n; k++) f *= BigInt(k);
  return f;
}

/** Shapley values of v(T) = min(cost, sum of benefits in T), exact. */
export function shapleyBenefitGame(costCents: number, benefitsCents: readonly number[]): Rational[] {
  const k = benefitsCents.length;
  const full = (1 << k) - 1;
  const kFact = factorial(k);
  const sum = new Array<number>(full + 1).fill(0);
  for (let mask = 1; mask <= full; mask++) {
    const low = mask & -mask;
    sum[mask] = sum[mask ^ low]! + benefitsCents[31 - Math.clz32(low)]!;
  }
  const v = sum.map((s) => Math.min(costCents, s));
  const weight: number[] = [];
  for (let s = 0; s < k; s++) weight.push(Number(factorial(s) * factorial(k - s - 1)));
  // phi_i * k! fits in a double only when k! * cost stays below 2^53.
  const safe = Number(kFact) * costCents < Number.MAX_SAFE_INTEGER;
  const out: Rational[] = [];
  for (let i = 0; i < k; i++) {
    const bit = 1 << i;
    if (safe) {
      let acc = 0;
      for (let mask = 0; mask <= full; mask++) {
        if (mask & bit) continue;
        const marginal = v[mask | bit]! - v[mask]!;
        if (marginal !== 0) acc += weight[popcount(mask)]! * marginal;
      }
      out.push(Rational.of(BigInt(acc), kFact));
    } else {
      let acc = 0n;
      for (let mask = 0; mask <= full; mask++) {
        if (mask & bit) continue;
        const marginal = v[mask | bit]! - v[mask]!;
        if (marginal !== 0) acc += BigInt(weight[popcount(mask)]!) * BigInt(marginal);
      }
      out.push(Rational.of(acc, kFact));
    }
  }
  return out;
}

export function computeShapleySplits(round: PlanningRound, fundedIds: readonly string[]): Record<string, ShapleySplit> {
  const m = modelOrThrow(round);
  const out: Record<string, ShapleySplit> = {};
  for (const id of fundedIds) {
    const p = m.itemIndex.get(id);
    if (p === undefined) continue;
    const spec = round.initiatives[p]!;
    const cost = spec.costCents;
    const ben = beneficiaries(m, p);
    let game: 'benefit' | 'utility';
    let players: number[];
    let exact: Rational[];
    let covered: number;
    if (ben.length >= 2) {
      game = 'benefit';
      players = ben;
      const b = players.map((i) => spec.estimatedDepartmentBenefitCents![m.deptIds[i]!]!);
      exact = shapleyBenefitGame(cost, b);
      covered = Math.min(cost, b.reduce((a, x) => a + x, 0));
    } else {
      players = m.deptIds.map((_, i) => i).filter((i) => m.R[i]![p]! > 0n);
      if (players.length < 2) continue;
      game = 'utility';
      // Additive game (benefits sum to the cost), so Shapley = each benefit.
      const total = players.reduce((a, i) => a + m.R[i]![p]!, 0n);
      exact = players.map((i) => Rational.of(BigInt(cost) * m.R[i]![p]!, total));
      covered = cost;
    }
    const ids = players.map((i) => m.deptIds[i]!);
    const cents = controlledHamiltonRound(exact, BigInt(covered), ids);
    const exactBy: Record<string, string> = Object.fromEntries(m.deptIds.map((d) => [d, '0/1']));
    const roundedBy: Record<string, number> = Object.fromEntries(m.deptIds.map((d) => [d, 0]));
    ids.forEach((d, j) => {
      exactBy[d] = exact[j]!.toString();
      roundedBy[d] = Number(cents[j]!);
    });
    out[id] = {
      initiativeId: id,
      game,
      playerDeptIds: ids,
      coveredCents: covered,
      exactShareCentsByDept: exactBy,
      roundedShareCentsByDept: roundedBy,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// No-veto check and orphaned goals.
// ---------------------------------------------------------------------------

/**
 * When the teams' estimated benefits add up to at least the cost, no team
 * should be charged more than its own estimated benefit.
 */
export function checkNoVeto(round: PlanningRound, result: Pick<CutlineAllocationResult, 'funded'>): NoVetoCheck[] {
  const byId = new Map(round.initiatives.map((x) => [x.id, x] as const));
  const checks: NoVetoCheck[] = [];
  for (const f of result.funded) {
    const est = byId.get(f.initiativeId)?.estimatedDepartmentBenefitCents;
    if (!est) continue;
    const total = Object.values(est).reduce((a, b) => a + b, 0);
    const applicable = total >= f.costCents;
    const over = Object.keys(f.copayCentsByDept)
      .filter((d) => f.copayCentsByDept[d]! > (est[d] ?? 0))
      .sort(asciiCompare);
    checks.push({ initiativeId: f.initiativeId, applicable, satisfied: !applicable || over.length === 0, overBenefitDeptIds: over });
  }
  return checks;
}

/** Goals none of whose initiatives are funded. */
export function findOrphanedGoals(round: PlanningRound, fundedIds: readonly string[]): OrphanedGoal[] {
  const funded = new Set(fundedIds);
  const goals = new Map<string, OrphanedGoal & { anyFunded: boolean }>();
  for (const x of round.initiatives) {
    if (!x.goalId) continue;
    let g = goals.get(x.goalId);
    if (!g) {
      g = { goalId: x.goalId, goalName: x.goalName ?? x.goalId, initiativeIds: [], anyFunded: false };
      goals.set(x.goalId, g);
    }
    if (g.goalName === g.goalId && x.goalName) g.goalName = x.goalName;
    g.initiativeIds.push(x.id);
    if (funded.has(x.id)) g.anyFunded = true;
  }
  return [...goals.values()]
    .filter((g) => !g.anyFunded)
    .sort((a, b) => asciiCompare(a.goalId, b.goalId))
    .map(({ goalId, goalName, initiativeIds }) => ({ goalId, goalName, initiativeIds }));
}

export function auditRound(round: PlanningRound, result: CutlineAllocationResult): FairnessAuditResult {
  const ejr = verifyEjrPlus(round, result);
  const noVeto = checkNoVeto(round, result);
  return {
    ejrPlusSatisfied: ejr.satisfied,
    ejrViolations: ejr.violations,
    coalitionChecks: ejr.coalitionChecks,
    shapleyByInitiative: computeShapleySplits(round, result.fundedIds),
    noVetoSatisfied: noVeto.every((c) => c.satisfied),
    noVetoChecks: noVeto,
    orphanedGoals: findOrphanedGoals(round, result.fundedIds),
  };
}
