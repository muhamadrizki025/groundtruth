// @ts-check
// base58 decoding + ed25519 "is on curve" check, no dependencies.
// An address that is NOT on the ed25519 curve has no private key: it is a Program Derived Address (PDA),
// so only a program can move tokens it owns. Solana's own `PublicKey.isOnCurve` does the same test.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** @param {string} s @returns {Uint8Array} */
export function base58Decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error(`invalid base58 character "${c}"`);
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) {
    out.push(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c === '1') out.push(0);
    else break;
  }
  return Uint8Array.from(out.reverse());
}

const P = 2n ** 255n - 19n;
const mod = (a) => {
  const r = a % P;
  return r < 0n ? r + P : r;
};
const pow = (b, e) => {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
};
const D = mod(-121665n * pow(121666n, P - 2n));

/**
 * True when the 32-byte address decompresses to a point on the ed25519 curve (i.e. a normal keypair
 * wallet). False for PDAs. Returns null for strings that are not 32-byte base58.
 * @param {string} address
 */
export function isOnCurve(address) {
  let b;
  try {
    b = base58Decode(address);
  } catch {
    return null;
  }
  if (b.length !== 32) return null;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b[i] & 0x7f : b[i]);
  if (y >= P) return false;
  const yy = mod(y * y);
  const u = mod(yy - 1n);
  const v = mod(D * yy + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  const x = mod(u * v3 * pow(u * v7, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  return vx2 === u || vx2 === mod(-u);
}
