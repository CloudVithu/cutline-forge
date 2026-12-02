/**
 * Exact Method of Equal Shares over a Jira "Blocks" DAG (MES-DAG).
 *
 * The canonical specification is docs/engine-spec.md; the Python reference
 * in scripts/verify_mes_parity.py implements the same rules independently.
 *
 * Implementation notes (these change speed, never results):
 * - Team budgets are kept as integers B[i] over one common denominator D,
 *   and utilities as integers R[i][p] over one common denominator L, so
 *   every comparison inside the price sweep is an integer cross-multiply.
 * - Candidates are evaluated lazily. For a fixed bundle, the price can only
 *   go up when team budgets go down, so an old price is a lower bound. A
 *   candidate is re-priced only when it reaches the top of the heap and one
 *   of its supporters has paid since it was priced.
 */
import type { CutlineSolveResult, FundedInitiativeAllocation, PlanningRound } from '../types/cutline';
import { Rational, asciiCompare, controlledHamiltonRound, gcdBig } from './rational';
import { buildRoundModel, type RoundModel } from './roundModel';
import { computeSnapshotCode } from './snapshot';

export class DeadlineExceededError extends Error {
  constructor() {
    super('The calculation ran past its time limit.');
    this.name = 'DeadlineExceededError';
  }
}

export interface SolveOptions {
  /** Epoch milliseconds after which the solver gives up. */
  deadlineAt?: number;
  /** Skip the SHA-256 snapshot (used by inner loops such as counterfactuals). */
  skipSnapshot?: boolean;
}

export function checkDeadline(deadlineAt: number | undefined): void {
  if (deadlineAt !== undefined && Date.now() > deadlineAt) throw new DeadlineExceededError();
}

/** Exact payments of one winning bundle, kept unreduced until needed. */
export interface BundlePayment {
  /** pay[i] = payN[i] / payD[i] cents (payD[i] > 0). */
  payN: bigint[];
  payD: bigint[];
  rhoN: bigint;
  rhoD: bigint;
  C: bigint;
}

/** One funded item inside one core run. */
export interface CoreFundedRecord {
  item: number;
  step: number;
  bundleKey: string;
  payment: BundlePayment;
  pulledInAsBlockerFor: number[];
}

export interface CoreRun {
  multiplier: Rational;
  funded: Uint8Array;
  records: CoreFundedRecord[];
  /** True when the run stopped early because it could not beat the target. */
  aborted: boolean;
}

/** A run only matters if it ends as a strict superset of this funded set. */
export interface SupersetTarget {
  funded: Uint8Array;
  costW: number;
  demW: number[];
  /** Item index funded in each option group, or -1. */
  groupItem: Int32Array;
}

export function recordRho(r: CoreFundedRecord): Rational {
  return Rational.of(r.payment.rhoN, r.payment.rhoD);
}

/** Exact cents each department pays for this item: pay[i] * cost / C. */
export function recordItemPay(m: RoundModel, r: CoreFundedRecord): Rational[] {
  const { payN, payD, C } = r.payment;
  const cx = BigInt(m.costs[r.item]!);
  return payN.map((n, i) => (C === 0n || n === 0n ? Rational.ZERO : Rational.of(n * cx, payD[i]! * C)));
}

// ---------------------------------------------------------------------------
// Real-world feasibility (total budget, capacity pools, option groups).
// ---------------------------------------------------------------------------

export class FeasibilityState {
  costW = 0;
  readonly demW: number[];
  readonly groupUsed: Uint8Array;
  readonly funded: Uint8Array;
  private readonly mark: Uint8Array;
  private readonly groupMark: Uint8Array;

  constructor(private readonly m: RoundModel) {
    this.demW = m.poolMax.map(() => 0);
    this.groupUsed = new Uint8Array(m.groupIds.length);
    this.funded = new Uint8Array(m.itemIds.length);
    this.mark = new Uint8Array(m.itemIds.length);
    this.groupMark = new Uint8Array(m.groupIds.length);
  }

  /** Unfunded closure of p: p plus its unfunded ancestors, ascending index. */
  closure(p: number): number[] {
    const out: number[] = [];
    for (const q of this.m.ancestors[p]!) if (!this.funded[q]) out.push(q);
    if (!this.funded[p]) {
      // ancestors are sorted ascending; insert p in place
      let i = out.length;
      out.push(p);
      while (i > 0 && out[i - 1]! > p) {
        out[i] = out[i - 1]!;
        i--;
      }
      out[i] = p;
    }
    return out;
  }

  /** Can every member (all unfunded, no duplicates) be funded on top of W? */
  feasible(members: readonly number[]): boolean {
    const m = this.m;
    let cost = this.costW;
    for (const x of members) cost += m.costs[x]!;
    if (cost > m.round.totalBudgetCents) return false;
    for (let k = 0; k < m.poolMax.length; k++) {
      let d = this.demW[k]!;
      const row = m.demand[k]!;
      for (const x of members) d += row[x]!;
      if (d > m.poolMax[k]!) return false;
    }
    if (m.groupIds.length > 0) {
      let ok = true;
      const touched: number[] = [];
      for (const x of members) {
        const g = m.groupOf[x]!;
        if (g < 0) continue;
        if (this.groupUsed[g] || this.groupMark[g]) {
          ok = false;
          break;
        }
        this.groupMark[g] = 1;
        touched.push(g);
      }
      for (const g of touched) this.groupMark[g] = 0;
      if (!ok) return false;
    }
    return true;
  }

  /** Union of member lists, ascending, without duplicates. */
  union(a: readonly number[], b: readonly number[]): number[] {
    const out: number[] = [];
    for (const x of a) {
      if (!this.mark[x]) {
        this.mark[x] = 1;
        out.push(x);
      }
    }
    for (const x of b) {
      if (!this.mark[x]) {
        this.mark[x] = 1;
        out.push(x);
      }
    }
    for (const x of out) this.mark[x] = 0;
    return out.sort((x, y) => x - y);
  }

  fund(members: readonly number[]): void {
    const m = this.m;
    for (const x of members) {
      this.funded[x] = 1;
      this.costW += m.costs[x]!;
      for (let k = 0; k < m.poolMax.length; k++) this.demW[k]! += m.demand[k]![x]!;
      const g = m.groupOf[x]!;
      if (g >= 0) this.groupUsed[g] = 1;
    }
  }

  /** True when some unfunded epic with team support still fits with its blockers. */
  anySupportedFeasibleUnfunded(): boolean {
    for (let p = 0; p < this.m.itemIds.length; p++) {
      if (!this.funded[p] && this.m.itemSumR[p]! > 0n && this.feasible(this.closure(p))) return true;
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Candidate bundles and their exact water-filling price.
// ---------------------------------------------------------------------------

interface Candidate {
  kind: 'single' | 'hub';
  key: string;
  members: number[];
  /** Sorted member ids joined by ","; built on first use. */
  mk: string | null;
  version: number;
  alive: boolean;
  /** Departments with positive bundle utility, and their R sums. */
  supporters: number[];
  supporterR: bigint[];
  /** Float approximations of supporterR / L. */
  supporterRF: number[];
  sumR: bigint;
  C: bigint;
  hubEpoch: number;
}

interface Pricing {
  /** rho = rhoN / rhoD, rhoD > 0, not reduced. */
  rhoN: bigint;
  rhoD: bigint;
  /** Float approximation of rho, used only to skip exact compares. */
  rhoF: number;
  /** Active supporters sorted by breakpoint, as supporter positions. */
  order: number[];
  /** First index that is not locked at its full budget. */
  k: number;
  X: bigint;
  restR: bigint;
  computedStep: number;
}

interface HeapEntry {
  cand: Candidate;
  version: number;
  pricing: Pricing;
}

function membersKeyOf(m: RoundModel, members: readonly number[]): string {
  return members
    .map((x) => m.itemIds[x]!)
    .sort(asciiCompare)
    .join(',');
}

function membersKey(m: RoundModel, c: Candidate): string {
  if (c.mk === null) c.mk = membersKeyOf(m, c.members);
  return c.mk;
}

const TWO_POW_1000 = 1n << 1000n;
const TWO_POW_60 = 1n << 60n;

/** n / d as a float with tiny relative error (n >= 0, d > 0). */
function approxRatio(n: bigint, d: bigint): number {
  if (n < TWO_POW_1000 && d < TWO_POW_1000) return Number(n) / Number(d);
  const bits = Math.max(n.toString(16).length, d.toString(16).length) * 4;
  const shift = BigInt(bits - 1000);
  return Number(n >> shift) / Number(d >> shift);
}

function makeCandidate(m: RoundModel, kind: 'single' | 'hub', key: string, members: number[], hubEpoch: number): Candidate {
  const N = m.deptIds.length;
  const acc = new Array<bigint>(N).fill(0n);
  let C = 0;
  for (const x of members) {
    C += m.costs[x]!;
    const sp = m.support[x]!;
    for (let t = 0; t < sp.depts.length; t++) acc[sp.depts[t]!]! += sp.R[t]!;
  }
  const supporters: number[] = [];
  const supporterR: bigint[] = [];
  const supporterRF: number[] = [];
  let sumR = 0n;
  for (let i = 0; i < N; i++) {
    const r = acc[i]!;
    if (r > 0n) {
      supporters.push(i);
      supporterR.push(r);
      supporterRF.push(approxRatio(r, m.L));
      sumR += r;
    }
  }
  return {
    kind,
    key,
    members,
    mk: null,
    version: 0,
    alive: true,
    supporters,
    supporterR,
    supporterRF,
    sumR,
    C: BigInt(C),
    hubEpoch,
  };
}

const REDUCE_THRESHOLD = 1n << 4096n;

/** Mutable team budgets: b[i] = B[i] / D exactly. */
class Budgets {
  /** Float approximations of B[i] / D, refreshed by reduce(). */
  Bf: number[] = [];
  /** D >> shift fits comfortably in a double. */
  private shift = 0n;
  private Ds = 1;

  constructor(
    public B: bigint[],
    public D: bigint,
  ) {}

  static fromMultiplier(shares: readonly bigint[], mult: Rational): Budgets {
    const b = new Budgets(
      shares.map((s) => s * mult.n),
      mult.d,
    );
    b.reduce(true);
    return b;
  }

  /**
   * Refreshes float approximations. The GCD reduction only changes the
   * representation, and Euclid's algorithm on large bigints costs more than
   * the multiplies it saves, so it runs only once D grows past 4096 bits.
   */
  reduce(force = false): void {
    if (force || this.D > REDUCE_THRESHOLD) {
      let g = this.D;
      for (const v of this.B) {
        if (g === 1n) break;
        g = gcdBig(g, v);
      }
      if (g > 1n) {
        this.D /= g;
        this.B = this.B.map((v) => v / g);
      }
    }
    const bits = this.D < TWO_POW_1000 ? 0 : this.D.toString(16).length * 4;
    this.shift = BigInt(Math.max(0, bits - 900));
    this.Ds = Number(this.D >> this.shift);
    this.Bf = this.B.map((v) => this.overD(v));
  }

  /** Float approximation of v / D (v >= 0). */
  overD(v: bigint): number {
    if (this.shift === 0n) return Number(v) / this.Ds;
    const hi = v >> this.shift;
    // Too few significant bits left after the shift: use the general path.
    if (hi < TWO_POW_60) return approxRatio(v, this.D);
    return Number(hi) / this.Ds;
  }

  value(i: number): Rational {
    return Rational.of(this.B[i]!, this.D);
  }
}

function priceCandidate(m: RoundModel, c: Candidate, b: Budgets, step: number): Pricing | null {
  const B = b.B;
  const active: number[] = [];
  let sumB = 0n;
  for (let s = 0; s < c.supporters.length; s++) {
    const bi = B[c.supporters[s]!]!;
    if (bi > 0n) {
      active.push(s);
      sumB += bi;
    }
  }
  if (active.length === 0) return null;
  const CD = c.C * b.D;
  if (sumB < CD) return null;
  const ids = m.deptIds;
  // Sort by breakpoint tau = b/U ascending: B_i*R_j vs B_j*R_i; ties by id.
  // Floats decide clear cases; near-equal breakpoints use exact integers.
  const Bf = b.Bf;
  active.sort((s, t) => {
    const i = c.supporters[s]!;
    const j = c.supporters[t]!;
    const fs = Bf[i]! / c.supporterRF[s]!;
    const ft = Bf[j]! / c.supporterRF[t]!;
    if (fs < ft * (1 - 1e-9)) return -1;
    if (fs > ft * (1 + 1e-9)) return 1;
    const l = B[i]! * c.supporterR[t]!;
    const r = B[j]! * c.supporterR[s]!;
    if (l !== r) return l < r ? -1 : 1;
    return asciiCompare(ids[i]!, ids[j]!);
  });
  let restR = 0n;
  for (const s of active) restR += c.supporterR[s]!;
  let locked = 0n;
  let k = 0;
  for (; k < active.length; k++) {
    const s = active[k]!;
    const X = CD - locked;
    if (X * c.supporterR[s]! <= B[c.supporters[s]!]! * restR) break;
    locked += B[c.supporters[s]!]!;
    restR -= c.supporterR[s]!;
  }
  if (k === active.length) throw new Error('Water-filling sweep found no price; affordability check is inconsistent.');
  const X = CD - locked;
  const rhoN = m.L * X;
  const rhoD = b.D * restR;
  // rho = (X / D) * L / restR; L and restR are small integers.
  const rhoF = (b.overD(X) * Number(m.L)) / Number(restR);
  return { rhoN, rhoD, rhoF, order: active, k, X, restR, computedStep: step };
}

/** Heap order: lower price, then more total utility, then lower cost, then member ids. */
function makeEntryLess(m: RoundModel): (a: HeapEntry, b: HeapEntry) => boolean {
  return (a, b) => {
    const fa = a.pricing.rhoF;
    const fb = b.pricing.rhoF;
    // Floats carry ~1e-15 relative error; only near-equal prices need exact math.
    if (fa < fb * (1 - 1e-9)) return true;
    if (fa > fb * (1 + 1e-9)) return false;
    const l = a.pricing.rhoN * b.pricing.rhoD;
    const r = b.pricing.rhoN * a.pricing.rhoD;
    if (l !== r) return l < r;
    if (a.cand.sumR !== b.cand.sumR) return a.cand.sumR > b.cand.sumR;
    if (a.cand.C !== b.cand.C) return a.cand.C < b.cand.C;
    return membersKey(m, a.cand) < membersKey(m, b.cand);
  };
}

class MinHeap {
  constructor(private readonly entryLess: (a: HeapEntry, b: HeapEntry) => boolean) {}
  private readonly a: HeapEntry[] = [];
  get size(): number {
    return this.a.length;
  }
  peek(): HeapEntry | undefined {
    return this.a[0];
  }
  push(e: HeapEntry): void {
    const a = this.a;
    a.push(e);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.entryLess(a[i]!, a[p]!)) break;
      [a[i], a[p]] = [a[p]!, a[i]!];
      i = p;
    }
  }
  pop(): HeapEntry | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < a.length && this.entryLess(a[l]!, a[s]!)) s = l;
        if (r < a.length && this.entryLess(a[r]!, a[s]!)) s = r;
        if (s === i) break;
        [a[i], a[s]] = [a[s]!, a[i]!];
        i = s;
      }
    }
    return top;
  }
}

// ---------------------------------------------------------------------------
// One core MES-DAG run at a given endowment multiplier.
// ---------------------------------------------------------------------------

export function solveCoreMesDag(
  m: RoundModel,
  multiplier: Rational,
  deadlineAt?: number,
  target?: SupersetTarget,
): CoreRun {
  const P = m.itemIds.length;
  const N = m.deptIds.length;
  const fs = new FeasibilityState(m);
  const budgets = Budgets.fromMultiplier(m.shares, multiplier);
  const lastPaid = new Array<number>(N).fill(0);
  const heap = new MinHeap(makeEntryLess(m));
  const records: CoreFundedRecord[] = [];

  // Union of this run with the target set, for the exact superset prune.
  const union = target ? new FeasibilityState(m) : null;
  if (union && target) {
    const ids: number[] = [];
    target.funded.forEach((f, i) => {
      if (f) ids.push(i);
    });
    union.fund(ids);
  }

  // Only epics with points from at least one team can be a bundle target;
  // unsupported epics are funded only as blockers of a supported epic.
  const singles: Candidate[] = initialSingles(m).map((c, p) => ({ ...c, alive: m.itemSumR[p]! > 0n }));
  const pending = new Set<number>();
  for (let p = 0; p < P; p++) if (singles[p]!.alive) pending.add(p);
  /** Hub candidate per blocker index, reused while its members are unchanged. */
  const hubByQ: (Candidate | null)[] = new Array<Candidate | null>(P).fill(null);

  const isStale = (e: HeapEntry): boolean => {
    for (const i of e.cand.supporters) if (lastPaid[i]! >= e.pricing.computedStep) return true;
    return false;
  };

  for (let step = 1; ; step++) {
    checkDeadline(deadlineAt);

    // 1. Price new or changed singles.
    for (const p of [...pending].sort((a, b) => a - b)) {
      const c = singles[p]!;
      if (!c.alive) continue;
      if (!fs.feasible(c.members)) {
        c.alive = false;
        continue;
      }
      const pr = priceCandidate(m, c, budgets, step);
      if (pr) heap.push({ cand: c, version: c.version, pricing: pr });
    }
    pending.clear();

    // 2. Rebuild shared-blocker hub bundles.
    for (let q = 0; q < P; q++) {
      const prev = hubByQ[q]!;
      hubByQ[q] = null;
      if (fs.funded[q]) continue;
      // q is unfunded, so none of its descendants can be funded yet.
      if (m.descendants[q]!.length < 2) continue;
      const children: { c: number; closure: number[] }[] = [];
      for (const c of m.directDependents[q]!) {
        if (fs.funded[c] || m.itemSumR[c]! === 0n) continue;
        const cl = fs.closure(c);
        if (fs.feasible(cl)) children.push({ c, closure: cl });
      }
      if (children.length < 2) continue;
      children.sort((x, y) => {
        const a = m.itemSumR[x.c]!;
        const b = m.itemSumR[y.c]!;
        if (a !== b) return a > b ? -1 : 1;
        return asciiCompare(m.itemIds[x.c]!, m.itemIds[y.c]!);
      });
      let S: number[] = [];
      let added = 0;
      for (const ch of children) {
        const T = fs.union(S, ch.closure);
        if (fs.feasible(T)) {
          S = T;
          added++;
        }
      }
      if (added < 2) continue;
      if (prev && prev.alive && sameMembers(prev.members, S)) {
        // Same bundle: its heap entry (or its known unaffordability) still holds.
        prev.hubEpoch = step;
        hubByQ[q] = prev;
        continue;
      }
      const hub = makeCandidate(m, 'hub', `hub:${m.itemIds[q]!}`, S, step);
      hubByQ[q] = hub;
      const pr = priceCandidate(m, hub, budgets, step);
      if (pr) heap.push({ cand: hub, version: hub.version, pricing: pr });
    }

    // 3. Lazy selection of the cheapest affordable, feasible bundle.
    let winner: HeapEntry | undefined;
    while (heap.size > 0) {
      const e = heap.peek()!;
      const c = e.cand;
      if (e.version !== c.version || !c.alive || (c.kind === 'hub' && c.hubEpoch !== step)) {
        heap.pop();
        continue;
      }
      if (!fs.feasible(c.members)) {
        heap.pop();
        c.alive = false;
        continue;
      }
      if (e.pricing.computedStep < step && isStale(e)) {
        heap.pop();
        const pr = priceCandidate(m, c, budgets, step);
        if (pr) heap.push({ cand: c, version: c.version, pricing: pr });
        continue;
      }
      winner = e;
      break;
    }
    if (!winner) break;
    heap.pop();

    const w = winner.cand;
    let pr = winner.pricing;
    if (pr.computedStep < step) {
      // Same price, but X and restR must be expressed over the current D.
      const fresh = priceCandidate(m, w, budgets, step);
      if (!fresh || fresh.rhoN * pr.rhoD !== pr.rhoN * fresh.rhoD) {
        throw new Error('Lazy pricing invariant broken: a non-stale bundle changed price.');
      }
      pr = fresh;
    }
    // Canonical label: smallest key among live candidates with these members.
    let label = w.key;
    const wk = membersKey(m, w);
    for (const h of hubByQ) {
      if (h && h.members.length === w.members.length && h.key < label && membersKey(m, h) === wk) label = h.key;
    }
    for (const x of w.members) {
      const s = singles[x]!;
      if (s.alive && s.key < label && membersKey(m, s) === wk) label = s.key;
    }

    // 4. Exact payments: locked teams pay their whole budget, the rest pay rho * U.
    const D = budgets.D;
    const payN = new Array<bigint>(N).fill(0n);
    const payD = new Array<bigint>(N).fill(1n);
    const newB = budgets.B.map((v) => v * pr.restR);
    for (let idx = 0; idx < pr.order.length; idx++) {
      const s = pr.order[idx]!;
      const i = w.supporters[s]!;
      if (idx < pr.k) {
        payN[i] = budgets.B[i]!;
        payD[i] = D;
        newB[i] = 0n;
      } else {
        const R = w.supporterR[s]!;
        payN[i] = pr.X * R;
        payD[i] = D * pr.restR;
        newB[i] = newB[i]! - pr.X * R;
      }
      lastPaid[i] = step;
    }
    budgets.B = newB;
    budgets.D = D * pr.restR;
    budgets.reduce();

    const payment: BundlePayment = { payN, payD, rhoN: pr.rhoN, rhoD: pr.rhoD, C: w.C };
    for (const x of w.members) {
      const pulled = w.members.filter((y) => y !== x && m.isAncestor[y]![x]);
      records.push({ item: x, step, bundleKey: label, payment, pulledInAsBlockerFor: pulled });
    }
    fs.fund(w.members);

    // Exact prune. A run can only end as a strict superset of the target if
    // (a) the run plus the target fits the real budget, pools and option
    // groups, and (b) some supported epic outside the target still fits with
    // its blockers on top of that union. Both can only get worse as the run
    // funds more, so failing either means this run cannot win.
    if (union && target) {
      const fresh = w.members.filter((x) => !union.funded[x]);
      if (fresh.length > 0) {
        if (!union.feasible(fresh)) return { multiplier, funded: fs.funded, records, aborted: true };
        union.fund(fresh);
        let canGrow = false;
        for (let t = 0; t < P && !canGrow; t++) {
          if (!target.funded[t] && m.itemSumR[t]! > 0n) {
            const cl = union.closure(t);
            if (cl.length === 0 || union.feasible(cl)) canGrow = true;
          }
        }
        if (!canGrow) return { multiplier, funded: fs.funded, records, aborted: true };
      }
    }

    // 5. Singles whose unfunded closure changed get a new version.
    for (const x of w.members) singles[x]!.alive = false;
    const touched = new Set<number>();
    for (const x of w.members) for (const p of m.descendants[x]!) if (!fs.funded[p]) touched.add(p);
    for (const p of touched) {
      const s = singles[p]!;
      if (!s.alive) continue;
      const fresh = makeCandidate(m, 'single', s.key, fs.closure(p), 0);
      fresh.version = s.version + 1;
      s.alive = false;
      singles[p] = fresh;
      pending.add(p);
    }
  }

  return { multiplier, funded: fs.funded, records, aborted: false };
}

const initialSinglesCache = new WeakMap<RoundModel, Candidate[]>();

/** Single-epic candidates with nothing funded; their arrays are never mutated. */
function initialSingles(m: RoundModel): Candidate[] {
  let cached = initialSinglesCache.get(m);
  if (!cached) {
    const fs = new FeasibilityState(m);
    cached = m.itemIds.map((id, p) => makeCandidate(m, 'single', `single:${id}`, fs.closure(p), 0));
    initialSinglesCache.set(m, cached);
  }
  return cached;
}

function sameMembers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function supersetTargetOf(m: RoundModel, run: CoreRun): SupersetTarget {
  const groupItem = new Int32Array(m.groupIds.length).fill(-1);
  let costW = 0;
  const demW = m.poolMax.map(() => 0);
  for (const r of run.records) {
    costW += m.costs[r.item]!;
    for (let k = 0; k < demW.length; k++) demW[k]! += m.demand[k]![r.item]!;
    const g = m.groupOf[r.item]!;
    if (g >= 0) groupItem[g] = r.item;
  }
  return { funded: run.funded, costW, demW, groupItem };
}

function isStrictSuperset(a: Uint8Array, b: Uint8Array): boolean {
  let extra = false;
  for (let i = 0; i < a.length; i++) {
    if (b[i] && !a[i]) return false;
    if (a[i] && !b[i]) extra = true;
  }
  return extra;
}

/** Endowment-scaling completion: the best run and how many passes ran. */
export function runWithCompletion(m: RoundModel, deadlineAt?: number): { best: CoreRun; passes: number } {
  let best = solveCoreMesDag(m, Rational.ONE, deadlineAt);
  let passes = 1;
  if (!m.round.enableCompletion) return { best, passes };
  let target: SupersetTarget | null = null;
  for (let pct = 105; pct <= 400; pct += 5) {
    if (target === null) {
      const fs = new FeasibilityState(m);
      fs.fund(best.records.map((r) => r.item));
      if (!fs.anySupportedFeasibleUnfunded()) break;
      target = supersetTargetOf(m, best);
    }
    const run = solveCoreMesDag(m, Rational.fromInts(pct, 100), deadlineAt, target);
    passes++;
    if (!run.aborted && isStrictSuperset(run.funded, best.funded)) {
      best = run;
      target = null;
    }
  }
  return { best, passes };
}

/** Full solve: validation, cycle check, MES-DAG with completion, rounding. */
export function solveCutline(round: PlanningRound, options: SolveOptions = {}): CutlineSolveResult {
  const built = buildRoundModel(round);
  if (!built.ok) return built;
  return solveModel(built.model, options);
}

export function solveModel(m: RoundModel, options: SolveOptions = {}): CutlineSolveResult {
  const { best, passes } = runWithCompletion(m, options.deadlineAt);
  const round = m.round;
  const deptIds = m.deptIds;
  const sorted = best.records.slice().sort((a, b) => a.step - b.step || asciiCompare(m.itemIds[a.item]!, m.itemIds[b.item]!));
  const spentByDept: Record<string, number> = Object.fromEntries(deptIds.map((d) => [d, 0]));
  const funded: FundedInitiativeAllocation[] = sorted.map((r) => {
    const spec = round.initiatives[r.item]!;
    const itemPay = recordItemPay(m, r);
    const cents = controlledHamiltonRound(itemPay, BigInt(spec.costCents), deptIds);
    const copay: Record<string, number> = {};
    const exact: Record<string, string> = {};
    deptIds.forEach((d, i) => {
      copay[d] = Number(cents[i]!);
      exact[d] = itemPay[i]!.toString();
      spentByDept[d]! += copay[d]!;
    });
    return {
      initiativeId: spec.id,
      issueKey: spec.issueKey,
      title: spec.title,
      costCents: spec.costCents,
      selectionStep: r.step,
      bundleKey: r.bundleKey,
      effectiveRho: recordRho(r).toString(),
      exactShareCentsByDept: exact,
      copayCentsByDept: copay,
      pulledInAsBlockerFor: r.pulledInAsBlockerFor.map((y) => m.itemIds[y]!).sort(asciiCompare),
    };
  });
  const fundedIds = funded.map((f) => f.initiativeId);
  const totalSpent = funded.reduce((a, f) => a + f.costCents, 0);
  const result: CutlineSolveResult = {
    ok: true,
    roundId: round.roundId,
    fundedIds,
    funded,
    unfundedIds: m.itemIds.filter((_, p) => !best.funded[p]),
    totalBudgetCents: round.totalBudgetCents,
    totalSpentCents: totalSpent,
    leftoverCents: round.totalBudgetCents - totalSpent,
    spentCentsByDept: spentByDept,
    endowmentMultiplier: best.multiplier.toString(),
    passesRun: passes,
    snapshotCode: null,
  };
  if (!options.skipSnapshot && fundedIds.length > 0) result.snapshotCode = computeSnapshotCode(round, result);
  return result;
}

/**
 * Plain rational reference for the water-filling price of one bundle.
 * Returns null when the supporters cannot afford the cost. Used by tests to
 * cross-check the integer implementation above.
 */
export function waterFillPrice(
  cost: Rational,
  budgets: readonly Rational[],
  utilities: readonly Rational[],
  ids: readonly string[],
): { rho: Rational; pay: Rational[] } | null {
  const A: number[] = [];
  let sumB = Rational.ZERO;
  budgets.forEach((b, i) => {
    if (utilities[i]!.isPositive() && b.isPositive()) {
      A.push(i);
      sumB = sumB.add(b);
    }
  });
  if (A.length === 0 || sumB.lt(cost)) return null;
  const tau = (i: number) => budgets[i]!.div(utilities[i]!);
  A.sort((i, j) => tau(i).cmp(tau(j)) || asciiCompare(ids[i]!, ids[j]!));
  let locked = Rational.ZERO;
  let rest = A.reduce((acc, i) => acc.add(utilities[i]!), Rational.ZERO);
  for (let k = 0; k < A.length; k++) {
    const i = A[k]!;
    const rho = cost.sub(locked).div(rest);
    if (rho.lte(tau(i))) {
      const pay = budgets.map((b, j) => (A.includes(j) ? b.min(rho.mul(utilities[j]!)) : Rational.ZERO));
      return { rho, pay };
    }
    locked = locked.add(budgets[i]!);
    rest = rest.sub(utilities[i]!);
  }
  throw new Error('waterFillPrice: no price found');
}
