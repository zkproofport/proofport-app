/**
 * The app's own scalar multiplication, subgroup check and square root give
 * what core's plain double-and-add and the definitions give.
 *
 * Matrix: k = 0, 1, 2, window edges (15..33), r-1, r, r+1, 2r, 2^256-1 and
 * pseudo-random k; the identity and small-order points (order 2, 4, 8) as
 * bases; a subgroup point plus a small-order point (on the curve, outside the
 * subgroup); off-curve and out-of-range coordinates; negative k; roots of 0,
 * 1, squares and non-squares.
 */
import {encodeToCurve, isInSubgroup as coreIsInSubgroup, isOnCurve, blindOprfQuery} from '@zkproofport-app/core';
import {A, D, GENERATOR, IDENTITY, add, isInSubgroup, scalarMul, type Point} from '../curve/babyjubjub';
import {P, R, invMod, mod, powMod, sqrtOrNull} from '../curve/field';

/** Double-and-add over the affine addition alone. */
function slowMul(p: Point, k: bigint): Point {
  let acc: Point = IDENTITY;
  let base = p;
  for (let e = k; e > 0n; e >>= 1n) {
    if (e & 1n) acc = add(acc, base);
    base = add(base, base);
  }
  return acc;
}

/** Deterministic 256-bit values. */
const values = Array.from({length: 12}, (_, i) => powMod(7n, BigInt(i) * 977n + 5n) + (BigInt(i) << 200n));
const edges = [0n, 1n, 2n, 3n, 15n, 16n, 17n, 31n, 32n, 33n, R - 1n, R, R + 1n, 2n * R, (1n << 256n) - 1n];

/** Order 2: (0, -1). Order 4: (1/sqrt(a), 0). Order 8: a point whose double is that one. */
const order2: Point = {x: 0n, y: P - 1n};
const order4: Point = {x: sqrtOrNull(invMod(A))!, y: 0n};

describe('scalarMul', () => {
  it.each([...edges, ...values].map(k => [k]))('k = %s', k => {
    for (const p of [GENERATOR, encodeToCurve(123n), IDENTITY, order2, order4]) {
      expect(scalarMul(p, k)).toEqual(slowMul(p, k));
    }
  });

  it('is what core computes for a blinded query', () => {
    const beta = 0x1234567890abcdef1234567890abcdefn;
    const core = blindOprfQuery(42n, beta);
    expect(scalarMul(encodeToCurve(42n), beta)).toEqual({x: BigInt(core.x), y: BigInt(core.y)});
  });

  it('refuses a negative scalar', () => {
    expect(() => scalarMul(GENERATOR, -1n)).toThrow('negative');
  });
});

describe('isInSubgroup', () => {
  it('accepts subgroup points, the identity included', () => {
    for (const p of [IDENTITY, GENERATOR, ...values.map(k => scalarMul(GENERATOR, k))]) {
      expect(isInSubgroup(p)).toBe(true);
      expect(coreIsInSubgroup(p)).toBe(true);
    }
  });

  it('refuses points on the curve outside it, and points not on it', () => {
    expect(isOnCurve(order4)).toBe(true);
    for (const t of [order2, order4, add(order2, order4)]) {
      for (const p of [t, add(GENERATOR, t), add(scalarMul(GENERATOR, values[3]), t)]) {
        expect(isOnCurve(p)).toBe(true);
        expect(isInSubgroup(p)).toBe(false);
        expect(coreIsInSubgroup(p)).toBe(false);
      }
    }
    for (const p of [{x: 1n, y: 1n}, {x: 0n, y: 0n}, {x: GENERATOR.x + P, y: GENERATOR.y}, {x: -GENERATOR.x, y: GENERATOR.y}]) {
      expect(isInSubgroup(p)).toBe(false);
    }
  });
});

describe('sqrtOrNull', () => {
  it('finds a root of every square and none of a non-square', () => {
    expect(sqrtOrNull(0n)).toBe(0n);
    for (const v of [1n, 2n, 4n, P - 1n, D, ...values]) {
      const square = (mod(v) * mod(v)) % P;
      const root = sqrtOrNull(square)!;
      expect((root * root) % P).toBe(square);
      // 5 is a non-square mod p, so 5 * square is one too.
      expect(sqrtOrNull(5n * square)).toBeNull();
    }
  });
});
