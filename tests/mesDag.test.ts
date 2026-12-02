import { describe, expect, it } from 'vitest';
import { auditRound } from '../src/engine/fairnessAudit';
import { DeadlineExceededError, solveCoreMesDag, solveCutline, waterFillPrice } from '../src/engine/mesDag';
import { Rational } from '../src/engine/rational';
import { buildRoundModel } from '../src/engine/roundModel';
import type { CutlineAllocationResult, InitiativeSpec, PlanningRound } from '../src/types/cutline';
import { mulberry32, randomRound } from './helpers/random';

function solved(round: PlanningRound): CutlineAllocationResult {
  const r = solveCutline(round);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
}

function item(id: string, cost: number, points: Record<string, number>, extra: Partial<InitiativeSpec> = {}): InitiativeSpec {
  return { id, issueKey: id, title: id, primaryDepartmentId: Object.keys(points)[0] ?? 'A', costCents: cost, blockedByIds: [], rawDepartmentPoints: points, ...extra };
}

function round(items: InitiativeSpec[], shares: Record<string, number>, extra: Partial<PlanningRound> = {}): PlanningRound {
  const total = Object.values(shares).reduce((a, b) => a + b, 0);
  return {
    roundId: 'test',
    title: 'Test',
    source: 'live',
    totalBudgetCents: total,
    normalizeBallots: true,
    enableCompletion: false,
    departments: Object.entries(shares).map(([id, s]) => ({ id, name: id, budgetShareCents: s })),
    capacityPools: [],
    initiatives: items,
    ...extra,
  };
}

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

describe('hand-checked examples', () => {
  it('splits a shared epic in proportion to how much each team wants it', () => {
    // A puts all its points on X, B half of its points; equal budgets.
    const r = round([item('X', 9000, { A: 10, B: 5 }), item('Y', 100000, { B: 5 })], { A: 10000, B: 10000 });
    const res = solved(r);
    expect(res.fundedIds).toEqual(['X']);
    const x = res.funded[0]!;
    // u_A = 1, u_B = 1/2; rho = 9000 / 1.5 = 6000; A pays 6000, B pays 3000.
    expect(x.effectiveRho).toBe('6000/1');
    expect(x.copayCentsByDept).toEqual({ A: 6000, B: 3000 });
    expect(x.exactShareCentsByDept).toEqual({ A: '6000/1', B: '3000/1' });
  });

  it('locks a team at its whole budget when it cannot pay its full rate', () => {
    // A only has 1000 cents; B covers the rest.
    const r = round([item('X', 9000, { A: 1, B: 1 })], { A: 1000, B: 10000 });
    const x = solved(r).funded[0]!;
    expect(x.copayCentsByDept).toEqual({ A: 1000, B: 8000 });
    expect(x.effectiveRho).toBe('8000/1');
  });

  it('pulls a required blocker in with the epic that needs it', () => {
    const r = round([item('Q', 3000, {}), item('P', 5000, { A: 1 }, { blockedByIds: ['Q'] })], { A: 10000 });
    const res = solved(r);
    expect(new Set(res.fundedIds)).toEqual(new Set(['P', 'Q']));
    const q = res.funded.find((f) => f.initiativeId === 'Q')!;
    expect(q.pulledInAsBlockerFor).toEqual(['P']);
    expect(q.bundleKey).toBe('single:P');
    expect(q.copayCentsByDept).toEqual({ A: 3000 });
  });

  it('funds a shared blocker once through a hub bundle', () => {
    // Two teams each want a child of hub H; neither can afford H plus its child alone.
    const r = round(
      [
        item('H', 8000, {}),
        item('C1', 2000, { A: 1 }, { blockedByIds: ['H'] }),
        item('C2', 2000, { B: 1 }, { blockedByIds: ['H'] }),
      ],
      { A: 6000, B: 6000 },
    );
    const res = solved(r);
    expect(new Set(res.fundedIds)).toEqual(new Set(['H', 'C1', 'C2']));
    expect(res.funded.every((f) => f.bundleKey === 'hub:H')).toBe(true);
    const h = res.funded.find((f) => f.initiativeId === 'H')!;
    expect(h.copayCentsByDept).toEqual({ A: 4000, B: 4000 });
    expect(h.pulledInAsBlockerFor).toEqual(['C1', 'C2']);
  });

  it('never funds an epic nobody gave points to unless something needs it', () => {
    const r = round([item('X', 100, {}), item('Y', 100, { A: 1 })], { A: 10000 });
    expect(solved(r).fundedIds).toEqual(['Y']);
  });

  it('funds at most one epic per option group', () => {
    const r = round([item('X', 100, { A: 2 }, { optionGroupId: 'g' }), item('Y', 100, { A: 1 }, { optionGroupId: 'g' })], { A: 10000 });
    expect(solved(r).fundedIds).toEqual(['X']);
  });

  it('respects capacity pools', () => {
    const r = round(
      [item('X', 100, { A: 2 }, { capacityDemands: { k: 3 } }), item('Y', 100, { A: 1 }, { capacityDemands: { k: 3 } })],
      { A: 10000 },
      { capacityPools: [{ id: 'k', name: 'K', unitLabel: 'weeks', maxUnits: 5 }] },
    );
    expect(solved(r).fundedIds).toEqual(['X']);
  });

  it('breaks exact price ties by total utility, then lower cost, then member ids', () => {
    // Identical clones: tie goes to the smaller id.
    const r = round([item('B', 5000, { A: 1 }), item('A2', 5000, { A: 1 })], { A: 5000 });
    expect(solved(r).fundedIds).toEqual(['A2']);
  });

  it('completion spends leftover budget when a strict superset becomes fundable', () => {
    // At lambda = 1, A cannot afford Y after X; with scaled shares both fit the real budget.
    const base = round([item('X', 6000, { A: 1, B: 1 }), item('Y', 3000, { A: 1 })], { A: 4000, B: 5000 });
    const without = solved(base);
    const withCompletion = solved({ ...base, enableCompletion: true });
    expect(without.fundedIds).toEqual(['X']);
    expect(new Set(withCompletion.fundedIds)).toEqual(new Set(['X', 'Y']));
    expect(withCompletion.endowmentMultiplier).not.toBe('1/1');
  });

  it('zero-cost epics with support are funded at price zero', () => {
    const r = round([item('F', 0, { A: 1 })], { A: 100 });
    const f = solved(r).funded[0]!;
    expect(f.effectiveRho).toBe('0/1');
    expect(f.copayCentsByDept).toEqual({ A: 0 });
  });

  it('respects the deadline', () => {
    expect(() => solveCutline(randomRound(1), { deadlineAt: Date.now() - 1 })).toThrow(DeadlineExceededError);
  });
});

describe('input validation', () => {
  const ok = () => round([item('X', 100, { A: 1 })], { A: 100 });
  it.each<[string, (r: PlanningRound) => void]>([
    ['shares that do not add up', (r) => (r.totalBudgetCents = 99)],
    ['no teams', (r) => (r.departments = [])],
    ['13 teams', (r) => (r.departments = Array.from({ length: 13 }, (_, i) => ({ id: `T${i}`, name: 'x', budgetShareCents: i === 0 ? 100 : 0 })))],
    ['no initiatives', (r) => (r.initiatives = [])],
    ['duplicate initiative ids', (r) => r.initiatives.push({ ...r.initiatives[0]!, issueKey: 'OTHER' })],
    ['duplicate issue keys', (r) => r.initiatives.push({ ...r.initiatives[0]!, id: 'Y' })],
    ['negative cost', (r) => (r.initiatives[0]!.costCents = -1)],
    ['fractional cents', (r) => (r.initiatives[0]!.costCents = 1.5)],
    ['cost above $1B', (r) => (r.initiatives[0]!.costCents = 100_000_000_001)],
    ['unknown blocker', (r) => (r.initiatives[0]!.blockedByIds = ['NOPE'])],
    ['self blocker', (r) => (r.initiatives[0]!.blockedByIds = ['X'])],
    ['points from an unknown team', (r) => (r.initiatives[0]!.rawDepartmentPoints = { Z: 1 })],
    ['negative points', (r) => (r.initiatives[0]!.rawDepartmentPoints = { A: -1 })],
    ['unknown capacity pool', (r) => (r.initiatives[0]!.capacityDemands = { k: 1 })],
    ['non-ASCII id', (r) => (r.initiatives[0]!.id = 'Xé')],
    ['unknown primary team', (r) => (r.initiatives[0]!.primaryDepartmentId = 'Z')],
  ])('rejects %s', (_, mutate) => {
    const r = ok();
    mutate(r);
    const res = solveCutline(r);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('INVALID_INPUT');
      expect(res.snapshotCode).toBeNull();
    }
  });

  it('reports a dependency cycle with the ids along it and no snapshot', () => {
    const r = round(
      [item('A1', 100, { A: 1 }, { blockedByIds: ['C1'] }), item('B1', 100, { A: 1 }, { blockedByIds: ['A1'] }), item('C1', 100, { A: 1 }, { blockedByIds: ['B1'] })],
      { A: 1000 },
    );
    const res = solveCutline(r);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('DEPENDENCY_CYCLE');
    expect(res.snapshotCode).toBeNull();
    expect(new Set(res.cycleIds)).toEqual(new Set(['A1', 'B1', 'C1']));
    // Each id blocks the next one, and the last blocks the first.
    const ids = res.cycleIds!;
    ids.forEach((q, i) => {
      const p = r.initiatives.find((x) => x.id === ids[(i + 1) % ids.length])!;
      expect(p.blockedByIds).toContain(q);
    });
  });
});

describe('random-round properties', () => {
  it.each(SEEDS)('every funded epic is paid to the exact cent (seed %i)', (seed) => {
    const r = randomRound(seed);
    const res = solved(r);
    for (const f of res.funded) {
      expect(Object.values(f.copayCentsByDept).reduce((a, b) => a + b, 0)).toBe(f.costCents);
      const exact = Object.values(f.exactShareCentsByDept).reduce((a, s) => a.add(Rational.parse(s)), Rational.ZERO);
      expect(exact.eq(Rational.fromInts(f.costCents))).toBe(true);
    }
    expect(res.totalSpentCents).toBe(res.funded.reduce((a, f) => a + f.costCents, 0));
    expect(Object.values(res.spentCentsByDept).reduce((a, b) => a + b, 0)).toBe(res.totalSpentCents);
  });

  it.each(SEEDS)('never funds an epic without every blocker above it (seed %i)', (seed) => {
    const r = randomRound(seed, { blockerStyle: seed % 2 ? 'dense' : 'sparse' });
    const res = solved(r);
    const funded = new Set(res.fundedIds);
    const byId = new Map(r.initiatives.map((x) => [x.id, x]));
    for (const id of funded) for (const q of byId.get(id)!.blockedByIds) expect(funded.has(q)).toBe(true);
  });

  it.each(SEEDS)('stays within the real budget, capacity pools and option groups (seed %i)', (seed) => {
    const r = randomRound(seed);
    const res = solved(r);
    const funded = r.initiatives.filter((x) => res.fundedIds.includes(x.id));
    expect(res.totalSpentCents).toBeLessThanOrEqual(r.totalBudgetCents);
    for (const k of r.capacityPools) {
      expect(funded.reduce((a, x) => a + (x.capacityDemands?.[k.id] ?? 0), 0)).toBeLessThanOrEqual(k.maxUnits);
    }
    const groups = funded.map((x) => x.optionGroupId).filter((g): g is string => !!g);
    expect(new Set(groups).size).toBe(groups.length);
  });

  it.each(SEEDS.slice(0, 25))('multiplying one team\'s raw points by 10 changes nothing (seed %i)', (seed) => {
    const r = randomRound(seed);
    const base = solved(r);
    const target = r.departments[seed % r.departments.length]!.id;
    const inflated: PlanningRound = {
      ...r,
      initiatives: r.initiatives.map((x) => ({
        ...x,
        rawDepartmentPoints: Object.fromEntries(Object.entries(x.rawDepartmentPoints).map(([d, v]) => [d, d === target ? v * 10 : v])),
      })),
    };
    const after = solved(inflated);
    expect(after.fundedIds).toEqual(base.fundedIds);
    expect(after.funded.map((f) => f.copayCentsByDept)).toEqual(base.funded.map((f) => f.copayCentsByDept));
  });

  it.each(SEEDS.slice(0, 20))('epics nobody wants are funded only as blockers (seed %i)', (seed) => {
    const r = randomRound(seed, { voteDensity: 0.15 });
    const res = solved(r);
    for (const f of res.funded) {
      const x = r.initiatives.find((i) => i.id === f.initiativeId)!;
      const wanted = Object.values(x.rawDepartmentPoints).some((v) => v > 0);
      if (!wanted) expect(f.pulledInAsBlockerFor.length).toBeGreaterThan(0);
    }
  });

  it.each(SEEDS.slice(0, 20))('shuffling team and epic order changes nothing (seed %i)', (seed) => {
    const r = randomRound(seed);
    const rnd = mulberry32(seed * 7);
    const shuffle = <T>(xs: T[]): T[] => {
      const a = xs.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    };
    const shuffled: PlanningRound = { ...r, departments: shuffle(r.departments), initiatives: shuffle(r.initiatives) };
    const a = solved(r);
    const b = solved(shuffled);
    expect(b.fundedIds).toEqual(a.fundedIds);
    for (const f of a.funded) {
      const g = b.funded.find((x) => x.initiativeId === f.initiativeId)!;
      expect(g.copayCentsByDept).toEqual(f.copayCentsByDept);
      expect(g.effectiveRho).toBe(f.effectiveRho);
    }
  });

  it.each(SEEDS.slice(0, 20))('completion never loses an epic funded by the first pass (seed %i)', (seed) => {
    const r = randomRound(seed);
    const first = solved({ ...r, enableCompletion: false });
    const full = solved({ ...r, enableCompletion: true });
    for (const id of first.fundedIds) expect(full.fundedIds).toContain(id);
  });

  it.each(SEEDS.slice(0, 15))('the integer price engine agrees with the plain rational water-filling price (seed %i)', (seed) => {
    const r = randomRound(seed, { blockers: false, groups: false, pools: false });
    const built = buildRoundModel(r);
    if (!built.ok) throw new Error(built.message);
    const m = built.model;
    const run = solveCoreMesDag(m, Rational.ONE);
    const first = run.records.filter((x) => x.step === 1);
    if (first.length === 0) return;
    const members = first.map((x) => x.item);
    const cost = Rational.fromInts(members.reduce((a, x) => a + m.costs[x]!, 0));
    const budgets = m.shares.map((s) => Rational.fromBigInt(s));
    const utils = m.deptIds.map((_, i) => members.reduce((a, x) => a.add(m.utility(i, x)), Rational.ZERO));
    const ref = waterFillPrice(cost, budgets, utils, m.deptIds)!;
    expect(Rational.of(first[0]!.payment.rhoN, first[0]!.payment.rhoD).eq(ref.rho)).toBe(true);
  });

  it.each(SEEDS.slice(0, 10))('snapshot codes are 64 hex characters and repeatable (seed %i)', (seed) => {
    const r = randomRound(seed);
    const a = solved(r);
    const b = solved(JSON.parse(JSON.stringify(r)) as PlanningRound);
    expect(a.snapshotCode).toMatch(/^[0-9a-f]{64}$/);
    expect(b.snapshotCode).toBe(a.snapshotCode);
  });
});

describe('performance', () => {
  it('solves and audits 60 epics x 10 teams with a median under 40 ms', () => {
    const times: number[] = [];
    for (let seed = 1; seed <= 9; seed++) {
      const r = randomRound(seed, { departments: [10, 10], initiatives: [60, 60], voteDensity: 0.3, blockerStyle: 'sparse' });
      solveCutline(r); // warm-up
      const t0 = performance.now();
      const res = solved(r);
      auditRound(r, res);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    console.log(`60x10 solve+audit ms: median ${median.toFixed(1)}, max ${times[times.length - 1]!.toFixed(1)}`);
    expect(median).toBeLessThan(40);
  });
});
