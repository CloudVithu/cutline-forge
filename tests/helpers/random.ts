/** Seeded random rounds for property tests (mulberry32 PRNG). */
import type { InitiativeSpec, PlanningRound } from '../../src/types/cutline';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RandomRoundOptions {
  departments?: [number, number];
  initiatives?: [number, number];
  /** Probability that a team gives points to an initiative. */
  voteDensity?: number;
  pools?: boolean;
  groups?: boolean;
  blockers?: boolean;
  /**
   * 'dense': every earlier initiative blocks with 8% chance (stress test).
   * 'sparse': up to two blockers, each with 35% chance (typical Jira plans).
   */
  blockerStyle?: 'dense' | 'sparse';
  benefits?: boolean;
  normalizeBallots?: boolean;
  enableCompletion?: boolean;
  /** Budget as a fraction of total initiative cost. */
  budgetFraction?: [number, number];
}

export function randomRound(seed: number, opts: RandomRoundOptions = {}): PlanningRound {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const [dLo, dHi] = opts.departments ?? [2, 8];
  const [pLo, pHi] = opts.initiatives ?? [5, 20];
  const N = int(dLo, dHi);
  const P = int(pLo, pHi);
  const density = opts.voteDensity ?? 0.35;
  const deptIds = Array.from({ length: N }, (_, i) => `D${String(i).padStart(2, '0')}`);
  const pools =
    opts.pools === false
      ? []
      : Array.from({ length: int(0, 2) }, (_, k) => ({ id: `K${k}`, name: `Pool ${k}`, unitLabel: 'weeks', maxUnits: int(3, 20) }));
  const initiatives: InitiativeSpec[] = [];
  for (let p = 0; p < P; p++) {
    const id = `P${String(p).padStart(2, '0')}`;
    const blockedByIds: string[] = [];
    if (opts.blockers !== false && p > 0) {
      if (opts.blockerStyle === 'sparse') {
        for (let slot = 0; slot < 2; slot++) {
          if (rnd() < 0.35) {
            const q = `P${String(int(0, p - 1)).padStart(2, '0')}`;
            if (!blockedByIds.includes(q)) blockedByIds.push(q);
          }
        }
      } else {
        for (let q = 0; q < p; q++) if (rnd() < 0.08) blockedByIds.push(`P${String(q).padStart(2, '0')}`);
      }
    }
    const pts: Record<string, number> = {};
    for (const d of deptIds) if (rnd() < density) pts[d] = int(1, 10) * (rnd() < 0.15 ? 10 : 1);
    const benefits: Record<string, number> = {};
    const cost = int(5, 120) * 1000 * 100 + (rnd() < 0.3 ? int(1, 99) : 0);
    if (opts.benefits !== false && rnd() < 0.4) {
      for (const d of Object.keys(pts)) benefits[d] = Math.floor((cost * int(10, 90)) / 100);
    }
    const demands: Record<string, number> = {};
    for (const k of pools) if (rnd() < 0.3) demands[k.id] = int(1, 6);
    const spec: InitiativeSpec = {
      id,
      issueKey: `RND-${p + 1}`,
      title: `Random initiative ${p + 1}`,
      primaryDepartmentId: deptIds[int(0, N - 1)]!,
      costCents: cost,
      blockedByIds,
      rawDepartmentPoints: pts,
    };
    if (Object.keys(demands).length > 0) spec.capacityDemands = demands;
    if (opts.groups !== false && rnd() < 0.15) spec.optionGroupId = `G${int(0, 2)}`;
    if (rnd() < 0.5) {
      spec.goalId = `goal-${int(0, 3)}`;
      spec.goalName = `Goal ${spec.goalId}`;
    }
    if (Object.keys(benefits).length > 0) spec.estimatedDepartmentBenefitCents = benefits;
    initiatives.push(spec);
  }
  const totalCost = initiatives.reduce((a, p) => a + p.costCents, 0);
  const [fLo, fHi] = opts.budgetFraction ?? [0.3, 0.8];
  const total = Math.floor(totalCost * (fLo + rnd() * (fHi - fLo)));
  // Split the total into shares that sum exactly.
  const weights = deptIds.map(() => int(1, 10));
  const wSum = weights.reduce((a, b) => a + b, 0);
  const shares = weights.map((w) => Math.floor((total * w) / wSum));
  shares[0]! += total - shares.reduce((a, b) => a + b, 0);
  return {
    roundId: `random-${seed}`,
    title: `Random round ${seed}`,
    source: 'live',
    totalBudgetCents: total,
    normalizeBallots: opts.normalizeBallots ?? true,
    enableCompletion: opts.enableCompletion ?? true,
    departments: deptIds.map((id, i) => ({ id, name: `Team ${id}`, budgetShareCents: shares[i]! })),
    capacityPools: pools,
    initiatives,
  };
}
