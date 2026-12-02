import { describe, expect, it } from 'vitest';
import { Rational, asciiCompare, controlledHamiltonRound, floorDivBig, gcdBig, lcmBig } from '../src/engine/rational';
import { mulberry32 } from './helpers/random';

const R = (n: number, d = 1) => Rational.fromInts(n, d);

describe('Rational construction', () => {
  it.each([
    [2, 4, '1/2'],
    [-2, 4, '-1/2'],
    [2, -4, '-1/2'],
    [-2, -4, '1/2'],
    [0, 5, '0/1'],
    [0, -5, '0/1'],
    [10, 1, '10/1'],
    [6, 9, '2/3'],
    [1071, 462, '51/22'],
  ])('reduces %i/%i to %s', (n, d, text) => {
    expect(R(n, d).toString()).toBe(text);
  });

  it('rejects a zero denominator', () => {
    expect(() => R(1, 0)).toThrow(RangeError);
  });

  it('rejects unsafe integers in fromInts', () => {
    expect(() => Rational.fromInts(2 ** 60)).toThrow(RangeError);
    expect(() => Rational.fromInts(1.5)).toThrow(RangeError);
  });

  it.each(['3/4', '-7/2', '5', '0', '-0/3'])('parses %s and prints it back reduced', (text) => {
    const r = Rational.parse(text);
    expect(Rational.parse(r.toString()).eq(r)).toBe(true);
  });

  it('rejects malformed text', () => {
    expect(() => Rational.parse('1/2/3')).toThrow(SyntaxError);
    expect(() => Rational.parse('abc')).toThrow(SyntaxError);
  });

  it('serialises to "n/d" in JSON', () => {
    expect(JSON.stringify({ x: R(3, 6) })).toBe('{"x":"1/2"}');
  });
});

describe('Rational arithmetic', () => {
  it.each([
    [R(1, 2), R(1, 3), '5/6', '1/6', '1/6', '3/2'],
    [R(-3, 4), R(5, 6), '1/12', '-19/12', '-5/8', '-9/10'],
    [R(7), R(7), '14/1', '0/1', '49/1', '1/1'],
    [R(0), R(9, 4), '9/4', '-9/4', '0/1', '0/1'],
  ])('add / sub / mul / div of %s and %s', (a, b, sum, diff, prod, quot) => {
    expect(a.add(b).toString()).toBe(sum);
    expect(a.sub(b).toString()).toBe(diff);
    expect(a.mul(b).toString()).toBe(prod);
    expect(a.div(b).toString()).toBe(quot);
  });

  it('throws on division by zero', () => {
    expect(() => R(1).div(Rational.ZERO)).toThrow(RangeError);
  });

  it.each([
    [R(1, 3), R(1, 2), -1],
    [R(2, 4), R(1, 2), 0],
    [R(-1, 2), R(-1, 3), -1],
    [R(5, 1), R(9, 2), 1],
  ])('compares %s with %s', (a, b, c) => {
    expect(a.cmp(b)).toBe(c);
    expect(a.lt(b)).toBe(c < 0);
    expect(a.lte(b)).toBe(c <= 0);
    expect(a.gt(b)).toBe(c > 0);
    expect(a.gte(b)).toBe(c >= 0);
    expect(a.eq(b)).toBe(c === 0);
    expect(a.min(b).eq(c <= 0 ? a : b)).toBe(true);
    expect(a.max(b).eq(c >= 0 ? a : b)).toBe(true);
  });

  it.each([
    [7, 2, 3n, 4n],
    [-7, 2, -4n, -3n],
    [6, 3, 2n, 2n],
    [-6, 3, -2n, -2n],
    [1, 3, 0n, 1n],
    [-1, 3, -1n, 0n],
  ])('floor and ceil of %i/%i', (n, d, f, c) => {
    expect(R(n, d).floorBigInt()).toBe(f);
    expect(R(n, d).ceilBigInt()).toBe(c);
  });

  it.each([
    [2, 3, 2, '0.67'],
    [1, 3, 2, '0.33'],
    [1, 2, 0, '1'],
    [-1, 2, 0, '-1'],
    [5, 1000, 2, '0.01'],
    [-5, 1000, 2, '-0.01'],
    [-1, 1000, 2, '0.00'],
    [123456, 100, 2, '1234.56'],
    [1, 8, 3, '0.125'],
  ])('toDecimal(%i/%i, %i) = %s', (n, d, places, text) => {
    expect(R(n, d).toDecimal(places)).toBe(text);
  });

  it('helper integer functions behave', () => {
    expect(gcdBig(0n, 0n)).toBe(0n);
    expect(gcdBig(-12n, 18n)).toBe(6n);
    expect(lcmBig(4n, 6n)).toBe(12n);
    expect(lcmBig(0n, 6n)).toBe(0n);
    expect(floorDivBig(-7n, 2n)).toBe(-4n);
    expect(floorDivBig(7n, -2n)).toBe(-4n);
    expect(() => floorDivBig(1n, 0n)).toThrow(RangeError);
  });

  it('asciiCompare puts upper case before lower case like Python', () => {
    expect(['b', 'B', 'a', 'A', 'EP10', 'EP2'].sort(asciiCompare)).toEqual(['A', 'B', 'EP10', 'EP2', 'a', 'b']);
  });

  it.each(Array.from({ length: 20 }, (_, i) => i + 1))('field identities hold for random values (seed %i)', (seed) => {
    const rnd = mulberry32(seed);
    const rand = () => R(Math.floor(rnd() * 2000) - 1000, Math.floor(rnd() * 999) + 1);
    const a = rand();
    const b = rand();
    const c = rand();
    expect(a.add(b).sub(b).eq(a)).toBe(true);
    expect(a.add(b).eq(b.add(a))).toBe(true);
    expect(a.mul(b.add(c)).eq(a.mul(b).add(a.mul(c)))).toBe(true);
    if (!b.isZero()) expect(a.mul(b).div(b).eq(a)).toBe(true);
    expect(Math.abs(a.toNumber() - Number(a.n) / Number(a.d))).toBeLessThan(1e-12);
  });
});

describe('controlledHamiltonRound', () => {
  it('splits 100 cents three ways and gives the extra cent to the smallest id on a tie', () => {
    const third = R(100, 3);
    expect(controlledHamiltonRound([third, third, third], 100n, ['c', 'a', 'b'])).toEqual([33n, 34n, 33n]);
  });

  it('gives leftover cents to the largest fractional parts first', () => {
    const out = controlledHamiltonRound([R(101, 10), R(209, 10), R(690, 10)], 100n, ['x', 'y', 'z']);
    expect(out).toEqual([10n, 21n, 69n]);
  });

  it('uses plain ASCII order for ties (upper case first)', () => {
    const half = R(1, 2);
    expect(controlledHamiltonRound([half, half], 1n, ['b', 'B'])).toEqual([0n, 1n]);
  });

  it('respects caps', () => {
    const third = R(100, 3);
    expect(controlledHamiltonRound([third, third, third], 100n, ['a', 'b', 'c'], [33n, 34n, 34n])).toEqual([33n, 34n, 33n]);
  });

  it('throws when caps leave too few eligible entries', () => {
    const third = R(100, 3);
    expect(() => controlledHamiltonRound([third, third, third], 100n, ['a', 'b', 'c'], [33n, 33n, 33n])).toThrow(RangeError);
  });

  it('throws when the floors already exceed the target', () => {
    expect(() => controlledHamiltonRound([R(60), R(60)], 100n, ['a', 'b'])).toThrow(RangeError);
  });

  it('throws on length mismatch', () => {
    expect(() => controlledHamiltonRound([R(1)], 1n, ['a', 'b'])).toThrow(RangeError);
  });

  it.each(Array.from({ length: 30 }, (_, i) => i + 1))('always sums to the target and stays within 1 cent of exact (seed %i)', (seed) => {
    const rnd = mulberry32(1000 + seed);
    const k = 1 + Math.floor(rnd() * 12);
    const target = BigInt(Math.floor(rnd() * 10_000_000));
    const weights = Array.from({ length: k }, () => 1 + Math.floor(rnd() * 1000));
    const wSum = weights.reduce((a, b) => a + b, 0);
    const exact = weights.map((w) => Rational.of(target * BigInt(w), BigInt(wSum)));
    const ids = weights.map((_, i) => `T${i}`);
    const out = controlledHamiltonRound(exact, target, ids);
    expect(out.reduce((a, b) => a + b, 0n)).toBe(target);
    out.forEach((v, i) => {
      expect(v >= exact[i]!.floorBigInt()).toBe(true);
      expect(v <= exact[i]!.floorBigInt() + 1n).toBe(true);
    });
  });
});
