// @ts-check
// Number parsing and display formatting. The memo writers use these formatters, and the verifier
// understands exactly what they emit (K/M/B suffixes, %, $), so deterministic output always verifies.

/** @param {unknown} v @returns {number|null} */
export function num(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Round to n significant digits (returns number). */
export function sig(x, n = 3) {
  if (x === 0 || !Number.isFinite(x)) return x;
  const d = Math.ceil(Math.log10(Math.abs(x)));
  const p = n - d;
  const m = Math.pow(10, p);
  return Math.round(x * m) / m;
}

/** Compact number: 1234 -> "1.23K", 2107721 -> "2.11M". Small numbers keep sig digits. */
export function compact(x, digits = 3) {
  if (x === null || x === undefined || !Number.isFinite(x)) return 'n/a';
  const a = Math.abs(x);
  const units = [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e3]];
  for (const [u, v] of units) {
    if (a >= v) {
      const s = trimZeros((x / v).toFixed(Math.max(0, digits - String(Math.floor(a / v)).length)));
      return s + u;
    }
  }
  if (a >= 1) return trimZeros(x.toFixed(Math.max(0, digits - String(Math.floor(a)).length)));
  if (a === 0) return '0';
  // small: show `digits` significant digits
  const lead = -Math.floor(Math.log10(a)) - 1; // zeros after decimal point
  return trimZeros(x.toFixed(Math.min(lead + digits, 18)));
}

function trimZeros(s) {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

export const fmtUsd = (x, digits = 3) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : (x < 0 ? '-$' : '$') + compact(Math.abs(x), digits));
export const fmtPct = (x, decimals = 1) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : `${Number(x.toFixed(decimals))}%`);
export const fmtSignedPct = (x, decimals = 1) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : `${x > 0 ? '+' : ''}${Number(x.toFixed(decimals))}%`);
export const fmtCount = (x) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : Math.round(x).toLocaleString('en-US'));

/** Hours -> human age with unit the verifier understands ("5.2 hours", "3.1 days"). */
export function fmtAge(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return 'n/a';
  if (hours < 1) return `${Math.round(hours * 60)} minutes`;
  if (hours < 48) return `${Number(hours.toFixed(1))} hours`;
  return `${Number((hours / 24).toFixed(1))} days`;
}

/** Hours between an ISO timestamp (or unix seconds) and `now`. */
export function hoursSince(ts, now = Date.now()) {
  if (ts === null || ts === undefined || ts === '') return null;
  let t;
  if (typeof ts === 'number' || /^\d+$/.test(String(ts))) t = Number(ts) * (String(ts).length <= 10 ? 1000 : 1);
  else t = Date.parse(String(ts));
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (now - t) / 3_600_000);
}
