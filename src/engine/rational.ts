/**
 * Exact rational numbers on bigint, and controlled Hamilton rounding.
 *
 * A Rational is immutable, always GCD-reduced, and always has a positive
 * denominator, so equal values have equal (n, d) pairs.
 */

export function absBig(x: bigint): bigint {
  return x < 0n ? -x : x;
}

/** Greatest common divisor of |a| and |b|; gcd(0, 0) = 0. */
export function gcdBig(a: bigint, b: bigint): bigint {
  let x = absBig(a);
  let y = absBig(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/** Least common multiple of |a| and |b|; lcm with 0 is 0. */
export function lcmBig(a: bigint, b: bigint): bigint {
  if (a === 0n || b === 0n) return 0n;
  return absBig((a / gcdBig(a, b)) * b);
}

/** Floor division for bigint (rounds toward minus infinity). */
export function floorDivBig(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new RangeError('Division by zero');
  const q = n / d;
  const r = n % d;
  return r !== 0n && (r < 0n) !== (d < 0n) ? q - 1n : q;
}

/** Plain code-unit order, identical to Python's default str ordering for ASCII. */
export function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class Rational {
  readonly n: bigint;
  readonly d: bigint;

  private constructor(n: bigint, d: bigint) {
    this.n = n;
    this.d = d;
  }

  static readonly ZERO = new Rational(0n, 1n);
  static readonly ONE = new Rational(1n, 1n);

  /** Builds n/d, reducing and normalising the sign. */
  static of(n: bigint, d: bigint = 1n): Rational {
    if (d === 0n) throw new RangeError('Rational with zero denominator');
    if (n === 0n) return Rational.ZERO;
    if (d < 0n) {
      n = -n;
      d = -d;
    }
    const g = gcdBig(n, d);
    return g === 1n ? new Rational(n, d) : new Rational(n / g, d / g);
  }

  /** Trusted constructor for a pair that is already reduced with d > 0. */
  static unsafeReduced(n: bigint, d: bigint): Rational {
    return new Rational(n, d);
  }

  static fromBigInt(n: bigint): Rational {
    return n === 0n ? Rational.ZERO : new Rational(n, 1n);
  }

  /** Builds n/d from safe integers. */
  static fromInts(n: number, d: number = 1): Rational {
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d)) {
      throw new RangeError(`Rational.fromInts needs safe integers, got ${n}/${d}`);
    }
    return Rational.of(BigInt(n), BigInt(d));
  }

  /** Parses "n/d" or "n". */
  static parse(text: string): Rational {
    const m = /^(-?\d+)(?:\/(\d+))?$/.exec(text.trim());
    if (!m) throw new SyntaxError(`Not a rational: ${text}`);
    return Rational.of(BigInt(m[1]!), m[2] === undefined ? 1n : BigInt(m[2]));
  }

  add(o: Rational): Rational {
    if (this.d === o.d) return Rational.of(this.n + o.n, this.d);
    return Rational.of(this.n * o.d + o.n * this.d, this.d * o.d);
  }

  sub(o: Rational): Rational {
    if (this.d === o.d) return Rational.of(this.n - o.n, this.d);
    return Rational.of(this.n * o.d - o.n * this.d, this.d * o.d);
  }

  mul(o: Rational): Rational {
    if (this.n === 0n || o.n === 0n) return Rational.ZERO;
    return Rational.of(this.n * o.n, this.d * o.d);
  }

  div(o: Rational): Rational {
    if (o.n === 0n) throw new RangeError('Division by zero rational');
    return Rational.of(this.n * o.d, this.d * o.n);
  }

  neg(): Rational {
    return this.n === 0n ? this : new Rational(-this.n, this.d);
  }

  cmp(o: Rational): number {
    const l = this.n * o.d;
    const r = o.n * this.d;
    return l < r ? -1 : l > r ? 1 : 0;
  }

  lt(o: Rational): boolean {
    return this.cmp(o) < 0;
  }
  lte(o: Rational): boolean {
    return this.cmp(o) <= 0;
  }
  gt(o: Rational): boolean {
    return this.cmp(o) > 0;
  }
  gte(o: Rational): boolean {
    return this.cmp(o) >= 0;
  }
  eq(o: Rational): boolean {
    return this.n === o.n && this.d === o.d;
  }

  isZero(): boolean {
    return this.n === 0n;
  }
  isPositive(): boolean {
    return this.n > 0n;
  }
  isNegative(): boolean {
    return this.n < 0n;
  }

  min(o: Rational): Rational {
    return this.cmp(o) <= 0 ? this : o;
  }
  max(o: Rational): Rational {
    return this.cmp(o) >= 0 ? this : o;
  }

  floorBigInt(): bigint {
    return floorDivBig(this.n, this.d);
  }

  ceilBigInt(): bigint {
    return -floorDivBig(-this.n, this.d);
  }

  /**
   * Decimal text with exactly `places` digits after the point, rounded half
   * away from zero. Example: Rational.fromInts(2, 3).toDecimal(2) === "0.67".
   */
  toDecimal(places: number): string {
    if (!Number.isInteger(places) || places < 0 || places > 100) {
      throw new RangeError('toDecimal places must be an integer in 0..100');
    }
    const neg = this.n < 0n;
    const absN = neg ? -this.n : this.n;
    const scale = 10n ** BigInt(places);
    const scaled = absN * scale;
    let q = scaled / this.d;
    const r = scaled % this.d;
    if (r * 2n >= this.d) q += 1n;
    let digits = q.toString();
    if (places > 0) {
      digits = digits.padStart(places + 1, '0');
      digits = `${digits.slice(0, -places)}.${digits.slice(-places)}`;
    }
    return neg && q !== 0n ? `-${digits}` : digits;
  }

  /** Approximate value as a JS number (for display and charts only). */
  toNumber(): number {
    const shift = BigInt(Math.max(0, Math.max(bitLength(absBig(this.n)), bitLength(this.d)) - 1000));
    if (shift === 0n) return Number(this.n) / Number(this.d);
    return Number(this.n >> shift) / Number(this.d >> shift);
  }

  /** Always "n/d", including integers ("5/1"). */
  toString(): string {
    return `${this.n}/${this.d}`;
  }

  toJSON(): string {
    return this.toString();
  }
}

export function bitLength(x: bigint): number {
  return x === 0n ? 0 : absBig(x).toString(2).length;
}

export function sumRationals(values: readonly Rational[]): Rational {
  let acc = Rational.ZERO;
  for (const v of values) acc = acc.add(v);
  return acc;
}

/**
 * Controlled Hamilton (largest remainder) rounding.
 *
 * Every entry starts at floor(exact). The leftover whole cents go, one each,
 * to the entries with the largest fractional part; exact ties go to the
 * smaller id in plain ASCII order. An entry may only receive a cent if it
 * stays at or below its cap. The result always sums to targetTotalCents.
 */
export function controlledHamiltonRound(
  exactCents: readonly Rational[],
  targetTotalCents: bigint,
  ids: readonly string[],
  capsCents?: readonly bigint[],
): bigint[] {
  if (exactCents.length !== ids.length) {
    throw new RangeError('controlledHamiltonRound: exactCents and ids differ in length');
  }
  if (capsCents !== undefined && capsCents.length !== ids.length) {
    throw new RangeError('controlledHamiltonRound: capsCents and ids differ in length');
  }
  const base = exactCents.map((x) => x.floorBigInt());
  let floorSum = 0n;
  for (const f of base) floorSum += f;
  const rem = Number(targetTotalCents - floorSum);
  if (rem < 0) {
    throw new RangeError(`controlledHamiltonRound: floors already exceed the target by ${-rem} cents`);
  }
  const eligible: number[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (capsCents === undefined || base[i]! + 1n <= capsCents[i]!) eligible.push(i);
  }
  if (rem > eligible.length) {
    throw new RangeError(`controlledHamiltonRound: ${rem} cents to place but only ${eligible.length} eligible entries`);
  }
  const frac = exactCents.map((x, i) => x.sub(Rational.fromBigInt(base[i]!)));
  eligible.sort((a, b) => {
    const c = frac[b]!.cmp(frac[a]!);
    return c !== 0 ? c : asciiCompare(ids[a]!, ids[b]!);
  });
  const out = base.slice();
  for (let k = 0; k < rem; k++) out[eligible[k]!]! += 1n;
  let total = 0n;
  for (const v of out) total += v;
  if (total !== targetTotalCents) {
    throw new Error('controlledHamiltonRound: internal sum check failed');
  }
  return out;
}
