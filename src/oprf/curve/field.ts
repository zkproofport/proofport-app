/**
 * BN254 scalar field arithmetic (what a Noir `Field` holds, and BabyJubJub's
 * base field) for the app's own node transport: point decompression in
 * ./../wire.ts and the Lagrange / challenge arithmetic in ../shamir.ts.
 *
 * Why this stays in the app: `@zkproofport-app/core` ships the OPRF client
 * (query, blinding, DLog check, unblinding, nullifier) but does not export its
 * low-level field and curve arithmetic, and the transport to the nodes is the
 * app's own code. Everything the client computes comes from core; only the
 * arithmetic the transport needs is here. Plain bigint, no dependencies.
 */

/** BN254 scalar field modulus p. */
export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/** Order r of BabyJubJub's prime-order subgroup: an OPRF key, a blinding factor and `s` are below it. */
export const R = 2736030358979909402780800718157159386076813972158567259200215660948447373041n;

export function mod(a: bigint, m: bigint = P): bigint {
  const x = a % m;
  return x < 0n ? x + m : x;
}

export function powMod(base: bigint, exp: bigint, m: bigint = P): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

/** a^-1 mod m; 0 has none and throws. */
export function invMod(a: bigint, m: bigint = P): bigint {
  const x = mod(a, m);
  if (x === 0n) throw new Error('0 has no inverse');
  // Extended Euclid; m is prime in every use here.
  let [oldR, r] = [x, m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  return mod(oldS, m);
}

// Tonelli-Shanks for p - 1 = 2^28 * Q.
const S = 28;
const Q = (P - 1n) >> BigInt(S);
const NON_RESIDUE = 5n;

/** NON_RESIDUE^(Q * 2^i) for i = 0..27: the same for every root, computed once. */
let rootsOfUnity: bigint[] | null = null;
function unityRoots(): bigint[] {
  if (rootsOfUnity === null) {
    const roots = [powMod(NON_RESIDUE, Q)];
    for (let i = 1; i < S; i++) roots.push((roots[i - 1] * roots[i - 1]) % P);
    rootsOfUnity = roots;
  }
  return rootsOfUnity;
}

/**
 * A square root mod p, or null for a non-square. Which root is not specified.
 * One exponentiation; a separate Legendre test would cost another.
 */
export function sqrtOrNull(a: bigint): bigint | null {
  const n = mod(a);
  if (n === 0n) return 0n;
  const roots = unityRoots();
  const w = powMod(n, (Q - 1n) / 2n);
  let r = (n * w) % P; // n^((Q+1)/2)
  let t = (r * w) % P; // n^Q
  while (t !== 1n) {
    // The order of t is 2^i; 2^28 only for a non-square.
    let i = 0;
    for (let u = t; u !== 1n; u = (u * u) % P) i++;
    if (i === S) return null;
    r = (r * roots[S - i - 1]) % P;
    t = (t * roots[S - i]) % P;
  }
  return r;
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}
