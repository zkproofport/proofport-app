/**
 * BabyJubJub point arithmetic (EIP-2494: a*x^2 + y^2 = 1 + d*x^2*y^2 over the
 * BN254 scalar field, a = 168700, d = 168696, prime-order subgroup of order R)
 * for the app's own node transport: point decompression in ../wire.ts and the
 * threshold combination in ../shamir.ts.
 *
 * Why this stays in the app: `@zkproofport-app/core` exports the OPRF client,
 * `isOnCurve`, `isInSubgroup`, `encodeToCurve` and `BABYJUBJUB_GENERATOR`, but
 * not point addition or scalar multiplication, which the Lagrange combination
 * of the nodes' commitments needs. The generator and the curve equation are
 * core's, re-exported here so the transport has one import.
 *
 * BigInt arithmetic is slow on a phone, and one OPRF answer takes dozens of
 * scalar multiplications (22 s on a Galaxy A23 between the request proof and
 * the main proof, 2026-12-22). Hence a doubling formula of its own and signed
 * 5-bit windows; the results are held to core's by
 * __tests__/theFastCurveArithmeticMatchesCore.test.ts.
 */
import {BABYJUBJUB_GENERATOR, isOnCurve} from '@zkproofport-app/core';
import {P, R, invMod, mod} from './field';

export interface Point {
  readonly x: bigint;
  readonly y: bigint;
}

export const A = 168700n;
export const D = 168696n;

export const IDENTITY: Point = Object.freeze({x: 0n, y: 1n});

/** The prime-order subgroup's generator (core's BABYJUBJUB_GENERATOR). */
export const GENERATOR: Point = BABYJUBJUB_GENERATOR;

export {isOnCurve};

export const isIdentity = (p: Point): boolean => p.x === 0n && p.y === 1n;

// Projective (X : Y : Z) with x = X/Z, y = Y/Z. The twisted Edwards addition
// below (add-2008-bbjlp) is complete on BabyJubJub (a square, d not), so it
// serves for the identity too; doubling has its cheaper own (dbl-2008-bbjlp).
interface Projective {
  X: bigint;
  Y: bigint;
  Z: bigint;
}

function addProjective(p: Projective, q: Projective): Projective {
  const a = (p.Z * q.Z) % P;
  const b = (a * a) % P;
  const c = (p.X * q.X) % P;
  const d = (p.Y * q.Y) % P;
  const e = (((D * c) % P) * d) % P;
  const f = mod(b - e);
  const g = (b + e) % P;
  const h = mod((((p.X + p.Y) % P) * ((q.X + q.Y) % P)) % P - c - d);
  return {
    X: (((a * f) % P) * h) % P,
    Y: (((a * g) % P) * mod(d - A * c)) % P,
    Z: (f * g) % P,
  };
}

const toProjective = (p: Point): Projective => ({X: p.x, Y: p.y, Z: 1n});

function toAffine(p: Projective): Point {
  const zInv = invMod(p.Z);
  return {x: (p.X * zInv) % P, y: (p.Y * zInv) % P};
}

export const add = (p: Point, q: Point): Point => toAffine(addProjective(toProjective(p), toProjective(q)));

function doubleProjective(p: Projective): Projective {
  const xy = p.X + p.Y;
  const c = (p.X * p.X) % P;
  const d = (p.Y * p.Y) % P;
  const e = (A * c) % P;
  const f = e + d;
  const j = f - 2n * ((p.Z * p.Z) % P);
  return {
    X: mod(((xy * xy) % P - c - d) * j),
    Y: mod(f * (e - d)),
    Z: mod(f * j),
  };
}

const negateProjective = (p: Projective): Projective => ({X: p.X === 0n ? 0n : P - p.X, Y: p.Y, Z: p.Z});

/** Signed 5-bit windows of k, least significant first: each digit is 0 or odd in -15..15. */
function windows(k: bigint): number[] {
  const digits: number[] = [];
  let e = k;
  while (e > 0n) {
    let digit = 0;
    if (e & 1n) {
      digit = Number(e & 31n);
      if (digit > 15) digit -= 32;
      e -= BigInt(digit);
    }
    digits.push(digit);
    e >>= 1n;
  }
  return digits;
}

function multiply(p: Point, digits: readonly number[]): Projective {
  // p, 3p, 5p, ... 15p
  const odd = [toProjective(p)];
  const twice = doubleProjective(odd[0]);
  for (let i = 1; i < 8; i++) odd.push(addProjective(odd[i - 1], twice));
  let acc: Projective = {X: 0n, Y: 1n, Z: 1n};
  for (let i = digits.length - 1; i >= 0; i--) {
    acc = doubleProjective(acc);
    const d = digits[i];
    if (d > 0) acc = addProjective(acc, odd[(d - 1) / 2]);
    else if (d < 0) acc = addProjective(acc, negateProjective(odd[(-d - 1) / 2]));
  }
  return acc;
}

/** k * p for any non-negative integer k (not reduced: callers decide the modulus). */
export function scalarMul(p: Point, k: bigint): Point {
  if (k < 0n) throw new Error('negative scalar');
  return toAffine(multiply(p, windows(k)));
}

const ORDER_WINDOWS = windows(R);

/** On the curve and in the prime-order subgroup (R * p is the identity). */
export function isInSubgroup(p: Point): boolean {
  if (!isOnCurve(p)) return false;
  const q = multiply(p, ORDER_WINDOWS);
  return q.X === 0n && q.Y === q.Z;
}
