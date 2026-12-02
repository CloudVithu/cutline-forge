/**
 * Round validation, dependency-cycle detection, and the precomputed model
 * that every engine module shares.
 */
import {
  ID_PATTERN,
  LIMITS,
  MAX_CENTS,
  MAX_POINTS,
  MAX_UNITS,
  type EngineFailure,
  type PlanningRound,
} from '../types/cutline';
import { Rational, asciiCompare, gcdBig, lcmBig } from './rational';

export interface RoundModel {
  round: PlanningRound;
  /** Department ids in round order. */
  deptIds: string[];
  deptIndex: Map<string, number>;
  shares: bigint[];
  /** Initiative ids in round order. */
  itemIds: string[];
  itemIndex: Map<string, number>;
  costs: number[];
  /** Ancestor index lists (transitive blockers), sorted ascending by index. */
  ancestors: number[][];
  /** Descendant index lists: items that (transitively) need this one. */
  descendants: number[][];
  /** isAncestor[p][q] === 1 when q must be funded before p. */
  isAncestor: Uint8Array[];
  /** Direct blockers by index. */
  directBlockers: number[][];
  /** Direct dependents by index (items that list this one in blockedByIds). */
  directDependents: number[][];
  /** Option group index per item, or -1. */
  groupOf: number[];
  groupIds: string[];
  /** demand[k][p]: units of pool k needed by item p. */
  demand: number[][];
  poolMax: number[];
  /**
   * Utilities as integers over one common denominator L:
   * u[i][p] = R[i][p] / L exactly.
   */
  R: bigint[][];
  L: bigint;
  /** Per-department total raw points. */
  rawTotals: bigint[];
  /** Exact utility u[i][p]. */
  utility(i: number, p: number): Rational;
  /** Per item: departments with R[i][p] > 0 and those R values. */
  support: { depts: number[]; R: bigint[] }[];
  /** Sum over departments of R[i][p]. */
  itemSumR: bigint[];
}

export type ValidationOutcome = { ok: true; model: RoundModel } | EngineFailure;

function fail(message: string): EngineFailure {
  return { ok: false, code: 'INVALID_INPUT', message, snapshotCode: null };
}

function isSafeNonNegInt(x: unknown, max: number): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && x <= max;
}

function checkId(kind: string, id: unknown): string | null {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return `${kind} id ${JSON.stringify(id)} must be 1-64 characters of A-Z, a-z, 0-9, ".", "_", ":" or "-".`;
  }
  return null;
}

/**
 * Finds one dependency cycle with a deterministic walk, or returns null.
 * Edge q -> p means q blocks p (q is in p.blockedByIds).
 */
export function findDependencyCycle(round: PlanningRound): string[] | null {
  const ids = round.initiatives.map((x) => x.id);
  const index = new Map(ids.map((id, i) => [id, i] as const));
  const n = ids.length;
  const blockers = round.initiatives.map((x) =>
    [...new Set(x.blockedByIds)].map((b) => index.get(b)).filter((b): b is number => b !== undefined),
  );
  // Kahn's algorithm on edges blocker -> dependent.
  const indeg = blockers.map((b) => b.length);
  const dependents: number[][] = ids.map(() => []);
  blockers.forEach((bs, p) => bs.forEach((q) => dependents[q]!.push(p)));
  const queue: number[] = [];
  indeg.forEach((d, i) => {
    if (d === 0) queue.push(i);
  });
  let seen = 0;
  while (queue.length > 0) {
    const q = queue.pop()!;
    seen++;
    for (const p of dependents[q]!) {
      indeg[p]!--;
      if (indeg[p] === 0) queue.push(p);
    }
  }
  if (seen === n) return null;
  // Every node left has a blocker that is also left, so following blockers
  // from the smallest remaining id must revisit a node.
  const remaining = ids.map((_, i) => i).filter((i) => indeg[i]! > 0);
  remaining.sort((a, b) => asciiCompare(ids[a]!, ids[b]!));
  const start = remaining[0]!;
  const order: number[] = [];
  const pos = new Map<number, number>();
  let cur = start;
  while (!pos.has(cur)) {
    pos.set(cur, order.length);
    order.push(cur);
    const next = blockers[cur]!
      .filter((q) => indeg[q]! > 0)
      .sort((a, b) => asciiCompare(ids[a]!, ids[b]!))[0];
    if (next === undefined) break;
    cur = next;
  }
  const cycle = order.slice(pos.get(cur)!);
  // We walked from dependents to blockers; report in blocking order.
  return cycle.reverse().map((i) => ids[i]!);
}

export function validateRound(round: PlanningRound): EngineFailure | null {
  if (round === null || typeof round !== 'object') return fail('The planning round must be an object.');
  if (typeof round.roundId !== 'string' || round.roundId.length === 0) return fail('roundId is required.');
  if (!isSafeNonNegInt(round.totalBudgetCents, MAX_CENTS)) {
    return fail(`totalBudgetCents must be a whole number of cents between 0 and ${MAX_CENTS}.`);
  }
  if (typeof round.normalizeBallots !== 'boolean' || typeof round.enableCompletion !== 'boolean') {
    return fail('normalizeBallots and enableCompletion must be true or false.');
  }
  const depts = round.departments;
  if (!Array.isArray(depts) || depts.length < LIMITS.minDepartments || depts.length > LIMITS.maxDepartments) {
    return fail(`A round needs ${LIMITS.minDepartments} to ${LIMITS.maxDepartments} teams.`);
  }
  const deptSet = new Set<string>();
  let shareSum = 0;
  for (const d of depts) {
    const bad = checkId('Team', d.id);
    if (bad) return fail(bad);
    if (deptSet.has(d.id)) return fail(`Team id ${d.id} appears twice.`);
    deptSet.add(d.id);
    if (!isSafeNonNegInt(d.budgetShareCents, MAX_CENTS)) {
      return fail(`Team ${d.id} budget share must be a whole number of cents between 0 and ${MAX_CENTS}.`);
    }
    shareSum += d.budgetShareCents;
  }
  if (shareSum !== round.totalBudgetCents) {
    return fail(`Team budget shares add up to ${shareSum} cents, but the total budget is ${round.totalBudgetCents} cents.`);
  }
  const pools = round.capacityPools;
  if (!Array.isArray(pools) || pools.length > LIMITS.maxCapacityPools) {
    return fail(`A round can have at most ${LIMITS.maxCapacityPools} capacity pools.`);
  }
  const poolSet = new Set<string>();
  for (const k of pools) {
    const bad = checkId('Capacity pool', k.id);
    if (bad) return fail(bad);
    if (poolSet.has(k.id)) return fail(`Capacity pool id ${k.id} appears twice.`);
    poolSet.add(k.id);
    if (!isSafeNonNegInt(k.maxUnits, MAX_UNITS)) return fail(`Capacity pool ${k.id} size must be a whole number >= 0.`);
  }
  const items = round.initiatives;
  if (!Array.isArray(items) || items.length < LIMITS.minInitiatives || items.length > LIMITS.maxInitiatives) {
    return fail(`A round needs ${LIMITS.minInitiatives} to ${LIMITS.maxInitiatives} initiatives.`);
  }
  const itemSet = new Set<string>();
  const keySet = new Set<string>();
  for (const p of items) {
    const bad = checkId('Initiative', p.id);
    if (bad) return fail(bad);
    if (itemSet.has(p.id)) return fail(`Initiative id ${p.id} appears twice.`);
    itemSet.add(p.id);
    if (typeof p.issueKey !== 'string' || p.issueKey.length === 0) return fail(`Initiative ${p.id} needs an issue key.`);
    if (keySet.has(p.issueKey)) return fail(`Issue key ${p.issueKey} appears twice.`);
    keySet.add(p.issueKey);
  }
  for (const p of items) {
    if (!isSafeNonNegInt(p.costCents, MAX_CENTS)) {
      return fail(`Initiative ${p.id} cost must be a whole number of cents between 0 and ${MAX_CENTS}.`);
    }
    if (!deptSet.has(p.primaryDepartmentId)) return fail(`Initiative ${p.id} names unknown team ${p.primaryDepartmentId}.`);
    if (!Array.isArray(p.blockedByIds)) return fail(`Initiative ${p.id} blockedByIds must be a list.`);
    for (const q of p.blockedByIds) {
      if (q === p.id) return fail(`Initiative ${p.id} cannot block itself.`);
      if (!itemSet.has(q)) return fail(`Initiative ${p.id} is blocked by unknown initiative ${q}.`);
    }
    if (p.optionGroupId !== undefined && p.optionGroupId !== '') {
      const badGroup = checkId('Option group', p.optionGroupId);
      if (badGroup) return fail(badGroup);
    }
    if (p.capacityDemands !== undefined) {
      for (const [k, v] of Object.entries(p.capacityDemands)) {
        if (!poolSet.has(k)) return fail(`Initiative ${p.id} uses unknown capacity pool ${k}.`);
        if (!isSafeNonNegInt(v, MAX_UNITS)) return fail(`Initiative ${p.id} demand on ${k} must be a whole number >= 0.`);
      }
    }
    if (p.rawDepartmentPoints === null || typeof p.rawDepartmentPoints !== 'object') {
      return fail(`Initiative ${p.id} needs rawDepartmentPoints.`);
    }
    for (const [k, v] of Object.entries(p.rawDepartmentPoints)) {
      if (!deptSet.has(k)) return fail(`Initiative ${p.id} has points from unknown team ${k}.`);
      if (!isSafeNonNegInt(v, MAX_POINTS)) return fail(`Initiative ${p.id} points from ${k} must be a whole number between 0 and ${MAX_POINTS}.`);
    }
    if (p.estimatedDepartmentBenefitCents !== undefined) {
      for (const [k, v] of Object.entries(p.estimatedDepartmentBenefitCents)) {
        if (!deptSet.has(k)) return fail(`Initiative ${p.id} has a benefit estimate for unknown team ${k}.`);
        if (!isSafeNonNegInt(v, MAX_CENTS)) return fail(`Initiative ${p.id} benefit for ${k} must be whole cents between 0 and ${MAX_CENTS}.`);
      }
    }
  }
  return null;
}

/** Validates the round, detects cycles, and builds the shared model. */
export function buildRoundModel(round: PlanningRound): ValidationOutcome {
  const invalid = validateRound(round);
  if (invalid) return invalid;
  const cycle = findDependencyCycle(round);
  if (cycle) {
    return {
      ok: false,
      code: 'DEPENDENCY_CYCLE',
      message: `These epics block each other in a loop, so none of them can go first: ${cycle.join(' -> ')} -> ${cycle[0]}. Remove one Blocks link to continue.`,
      cycleIds: cycle,
      snapshotCode: null,
    };
  }

  const deptIds = round.departments.map((d) => d.id);
  const deptIndex = new Map(deptIds.map((id, i) => [id, i] as const));
  const itemIds = round.initiatives.map((p) => p.id);
  const itemIndex = new Map(itemIds.map((id, i) => [id, i] as const));
  const P = itemIds.length;
  const N = deptIds.length;

  const directBlockers = round.initiatives.map((p) =>
    [...new Set(p.blockedByIds)].map((q) => itemIndex.get(q)!).sort((a, b) => a - b),
  );
  const directDependents: number[][] = itemIds.map(() => []);
  directBlockers.forEach((bs, p) => bs.forEach((q) => directDependents[q]!.push(p)));

  const isAncestor = itemIds.map(() => new Uint8Array(P));
  const done = new Uint8Array(P);
  const visit = (p: number): void => {
    if (done[p]) return;
    for (const q of directBlockers[p]!) {
      visit(q);
      isAncestor[p]![q] = 1;
      const aq = isAncestor[q]!;
      const ap = isAncestor[p]!;
      for (let x = 0; x < P; x++) if (aq[x]) ap[x] = 1;
    }
    done[p] = 1;
  };
  for (let p = 0; p < P; p++) visit(p);
  const ancestors = isAncestor.map((row) => {
    const out: number[] = [];
    for (let x = 0; x < P; x++) if (row[x]) out.push(x);
    return out;
  });

  const descendants: number[][] = itemIds.map(() => []);
  ancestors.forEach((anc, p) => anc.forEach((q) => descendants[q]!.push(p)));

  const groupIds: string[] = [];
  const groupIndex = new Map<string, number>();
  const groupOf = round.initiatives.map((p) => {
    const g = p.optionGroupId;
    if (g === undefined || g === '') return -1;
    if (!groupIndex.has(g)) {
      groupIndex.set(g, groupIds.length);
      groupIds.push(g);
    }
    return groupIndex.get(g)!;
  });

  const demand = round.capacityPools.map((k) => round.initiatives.map((p) => p.capacityDemands?.[k.id] ?? 0));
  const poolMax = round.capacityPools.map((k) => k.maxUnits);

  const raw = deptIds.map((d) => round.initiatives.map((p) => BigInt(p.rawDepartmentPoints[d] ?? 0)));
  const rawTotals = raw.map((row) => row.reduce((a, b) => a + b, 0n));
  let L = 1n;
  if (round.normalizeBallots) {
    for (const t of rawTotals) if (t > 0n) L = lcmBig(L, t);
  }
  const R = raw.map((row, i) => {
    if (!round.normalizeBallots) return row.slice();
    const t = rawTotals[i]!;
    if (t === 0n) return row.map(() => 0n);
    const f = L / t;
    return row.map((v) => v * f);
  });
  const itemSumR = itemIds.map((_, p) => {
    let s = 0n;
    for (let i = 0; i < N; i++) s += R[i]![p]!;
    return s;
  });
  const support = itemIds.map((_, p) => {
    const depts: number[] = [];
    const vals: bigint[] = [];
    for (let i = 0; i < N; i++) {
      const r = R[i]![p]!;
      if (r > 0n) {
        depts.push(i);
        vals.push(r);
      }
    }
    return { depts, R: vals };
  });
  const utilCache = new Map<number, Rational>();
  const utility = (i: number, p: number): Rational => {
    const key = i * P + p;
    let v = utilCache.get(key);
    if (v === undefined) {
      v = Rational.of(R[i]![p]!, L);
      utilCache.set(key, v);
    }
    return v;
  };

  return {
    ok: true,
    model: {
      round,
      deptIds,
      deptIndex,
      shares: round.departments.map((d) => BigInt(d.budgetShareCents)),
      itemIds,
      itemIndex,
      costs: round.initiatives.map((p) => p.costCents),
      ancestors,
      descendants,
      isAncestor,
      directBlockers,
      directDependents,
      groupOf,
      groupIds,
      demand,
      poolMax,
      R,
      L,
      rawTotals,
      utility,
      support,
      itemSumR,
    },
  };
}

/** Keeps gcdBig referenced for callers that reduce integer vectors. */
export function gcdOfAll(values: readonly bigint[]): bigint {
  let g = 0n;
  for (const v of values) {
    g = gcdBig(g, v);
    if (g === 1n) return 1n;
  }
  return g;
}
