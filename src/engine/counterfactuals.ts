/**
 * Scope-trim coaching and the budget curve.
 *
 * For a deferred epic we ask: if this epic cost less, would it make the
 * cutline? We first try $1.00. If even that is not funded, we explain the
 * real blocker (no support, option group, capacity, blocker cost, or the
 * supporting teams' shares being used up). Otherwise we binary-search whole
 * dollars between $1 and the current cost.
 *
 * MES is not guaranteed to be monotone in an epic's cost, so the search
 * result is a verified boundary: the epic is funded at maxFundableCostCents
 * and not funded one dollar higher. It is not a promise about every lower
 * price.
 */
import type { BudgetBreakpointPoint, CutlineAllocationResult, EpicCounterfactual, PlanningRound } from '../types/cutline';
import { FeasibilityState, checkDeadline, solveCutline } from './mesDag';
import { findOrphanedGoals } from './fairnessAudit';
import { formatCentsExact } from './money';
import { Rational, controlledHamiltonRound } from './rational';
import { buildRoundModel, type RoundModel } from './roundModel';

export interface CounterfactualOptions {
  deadlineAt?: number;
  /** Only compute these initiative ids (default: all). */
  onlyIds?: readonly string[];
}

function withCost(round: PlanningRound, id: string, costCents: number): PlanningRound {
  return { ...round, initiatives: round.initiatives.map((x) => (x.id === id ? { ...x, costCents } : x)) };
}

function fundedAt(round: PlanningRound, id: string, costCents: number, deadlineAt?: number): boolean {
  checkDeadline(deadlineAt);
  const res = solveCutline(withCost(round, id, costCents), { deadlineAt, skipSnapshot: true });
  if (!res.ok) throw new Error(res.message);
  return res.fundedIds.includes(id);
}

function explainBlocked(
  m: RoundModel,
  base: CutlineAllocationResult,
  p: number,
  probeCost: number,
): Pick<EpicCounterfactual, 'status' | 'limitingFactor' | 'limitingReason'> {
  const round = m.round;
  const spec = round.initiatives[p]!;
  if (m.itemSumR[p] === 0n) {
    return { status: 'ZERO_SUPPORT', limitingFactor: 'NO_SUPPORT', limitingReason: 'No team gave this epic any priority points, so no budget share is spent on it.' };
  }
  const fs = new FeasibilityState(m);
  fs.fund(base.fundedIds.map((id) => m.itemIndex.get(id)!));
  const closure = fs.closure(p);
  const blocked = { status: 'CAPACITY_OR_GROUP_BLOCKED' as const };
  for (const x of closure) {
    const g = m.groupOf[x]!;
    if (g < 0 || !fs.groupUsed[g]) continue;
    const holder = base.fundedIds.find((id) => m.groupOf[m.itemIndex.get(id)!] === g)!;
    const holderKey = round.initiatives[m.itemIndex.get(holder)!]!.issueKey;
    return {
      ...blocked,
      limitingFactor: 'OPTION_GROUP',
      limitingReason: `Only one epic in option group "${m.groupIds[g]}" can be funded, and ${holderKey} is already funded.`,
    };
  }
  for (let k = 0; k < m.poolMax.length; k++) {
    let need = 0;
    for (const x of closure) need += m.demand[k]![x]!;
    const left = m.poolMax[k]! - fs.demW[k]!;
    if (need > left) {
      const pool = round.capacityPools[k]!;
      return {
        ...blocked,
        limitingFactor: 'CAPACITY_POOL',
        limitingReason: `It needs ${need} ${pool.unitLabel} from "${pool.name}", but only ${left} are left.`,
      };
    }
  }
  const closureCost = closure.reduce((a, x) => a + (x === p ? probeCost : m.costs[x]!), 0);
  if (closureCost > base.leftoverCents) {
    const blockerKeys = closure.filter((x) => x !== p).map((x) => round.initiatives[x]!.issueKey);
    return {
      ...blocked,
      limitingFactor: 'BLOCKER_COST',
      limitingReason:
        blockerKeys.length > 0
          ? `Even at $1.00 it needs its blockers ${blockerKeys.join(', ')} too, and together they cost ${formatCentsExact(closureCost)}, more than the ${formatCentsExact(base.leftoverCents)} left.`
          : `Even at $1.00 it does not fit in the ${formatCentsExact(base.leftoverCents)} left.`,
    };
  }
  const supporters = m.support[p]!.depts.map((i) => round.departments[i]!.name);
  return {
    ...blocked,
    limitingFactor: 'SUPPORTER_BUDGET',
    limitingReason: `The teams that want it (${supporters.join(', ')}) have already used their fair budget shares on epics they ranked higher${spec.blockedByIds.length > 0 ? ' or on its blockers' : ''}.`,
  };
}

export function computeEpicCounterfactuals(
  round: PlanningRound,
  baseResult: CutlineAllocationResult,
  options: CounterfactualOptions = {},
): EpicCounterfactual[] {
  const built = buildRoundModel(round);
  if (!built.ok) throw new Error(built.message);
  const m = built.model;
  const funded = new Set(baseResult.fundedIds);
  const only = options.onlyIds ? new Set(options.onlyIds) : null;
  const out: EpicCounterfactual[] = [];
  for (let p = 0; p < m.itemIds.length; p++) {
    const spec = round.initiatives[p]!;
    if (only && !only.has(spec.id)) continue;
    const base = { initiativeId: spec.id, issueKey: spec.issueKey, currentCostCents: spec.costCents };
    if (funded.has(spec.id)) {
      out.push({
        ...base,
        status: 'FUNDED',
        maxFundableCostCents: spec.costCents,
        requiredTrimCents: 0,
        limitingFactor: null,
        limitingReason: 'Already above the cutline.',
        solverCalls: 0,
      });
      continue;
    }
    let calls = 0;
    const probe = 100;
    const probeFunded = spec.costCents > probe && (calls++, fundedAt(round, spec.id, probe, options.deadlineAt));
    if (!probeFunded) {
      out.push({
        ...base,
        ...explainBlocked(m, baseResult, p, Math.min(probe, spec.costCents)),
        maxFundableCostCents: null,
        requiredTrimCents: null,
        solverCalls: calls,
      });
      continue;
    }
    // Invariant: funded at lo dollars; not funded at hi dollars (or hi is the cap).
    let lo = 1;
    let hi = Math.floor(spec.costCents / 100);
    let maxDollars: number;
    calls++;
    if (fundedAt(round, spec.id, hi * 100, options.deadlineAt)) {
      maxDollars = hi;
    } else {
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        calls++;
        if (fundedAt(round, spec.id, mid * 100, options.deadlineAt)) lo = mid;
        else hi = mid;
      }
      maxDollars = lo;
    }
    const maxCents = maxDollars * 100;
    out.push({
      ...base,
      status: 'TRIM_AVAILABLE',
      maxFundableCostCents: maxCents,
      requiredTrimCents: spec.costCents - maxCents,
      limitingFactor: 'COST_TRIM',
      limitingReason: `It makes the cutline at ${formatCentsExact(maxCents)} and misses it at ${formatCentsExact(maxCents + 100)}. Trimming ${formatCentsExact(spec.costCents - maxCents)} of scope gets it funded.`,
      solverCalls: calls,
    });
  }
  return out;
}

/**
 * Funded set at evenly spaced budgets from 50% to 130% of the current total.
 * Team shares scale proportionally and are rounded with controlled Hamilton
 * rounding so they add up exactly to each new total.
 */
export function computeBudgetCurve(round: PlanningRound, steps = 21, deadlineAt?: number): BudgetBreakpointPoint[] {
  if (!Number.isInteger(steps) || steps < 2 || steps > 101) throw new RangeError('steps must be an integer from 2 to 101');
  const total = BigInt(round.totalBudgetCents);
  const ids = round.departments.map((d) => d.id);
  const points: BudgetBreakpointPoint[] = [];
  for (let k = 0; k < steps; k++) {
    checkDeadline(deadlineAt);
    // percent = 50 + 80k/(steps-1), exactly.
    const pct = Rational.fromInts(50 * (steps - 1) + 80 * k, steps - 1);
    const newTotal = Rational.fromBigInt(total).mul(pct).div(Rational.fromInts(100)).floorBigInt();
    const shares =
      total === 0n
        ? ids.map(() => 0n)
        : controlledHamiltonRound(
            round.departments.map((d) => Rational.of(BigInt(d.budgetShareCents) * newTotal, total)),
            newTotal,
            ids,
          );
    const scaled: PlanningRound = {
      ...round,
      totalBudgetCents: Number(newTotal),
      departments: round.departments.map((d, i) => ({ ...d, budgetShareCents: Number(shares[i]!) })),
    };
    const res = solveCutline(scaled, { deadlineAt, skipSnapshot: true });
    if (!res.ok) throw new Error(res.message);
    points.push({
      budgetPercent: pct.toNumber(),
      totalBudgetCents: Number(newTotal),
      fundedIds: res.fundedIds,
      totalSpentCents: res.totalSpentCents,
      orphanedGoalIds: findOrphanedGoals(scaled, res.fundedIds).map((g) => g.goalId),
    });
  }
  return points;
}
