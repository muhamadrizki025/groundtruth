// @ts-check
// Deterministic VERIFIER. Extracts every numeric claim from a memo, finds the evidence id it cites,
// and checks the number against the values recorded in the ledger (with rounding-aware tolerance).
// No LLM is involved: the same memo + ledger always gives the same verdict.
//
// Claim statuses:
//   verified    number matches a field of a cited entry
//   miscited    number matches a ledger field, but not in the entry it cites  -> citation repaired
//   uncited     number matches a ledger field, but carries no citation       -> citation added
//   unverified  number matches nothing in the ledger                         -> removed (strip) or flagged
// grounding score = verified / all claims (computed on the RAW memo, before repairs).

const MULT = { k: 1e3, K: 1e3, thousand: 1e3, M: 1e6, mn: 1e6, million: 1e6, B: 1e9, bn: 1e9, billion: 1e9, T: 1e12, trillion: 1e12 };
const DUR_HOURS = { minute: 1 / 60, min: 1 / 60, hour: 1, hr: 1, h: 1, day: 24, d: 24, week: 168 };

const CLAIM_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_.\-])` +
    String.raw`(?<qual>(?:~|≈|about |approximately |approx\. |around |roughly |nearly |almost |over |more than |above |under |less than |below |at least |at most )?)` +
    String.raw`(?<sign>[+\-−]?)(?<cur>\$?)(?<sign2>[+\-−]?)` +
    String.raw`(?<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)` +
    String.raw`(?<suf>\s?(?:thousand|million|billion|trillion|bn|mn)\b|[KMBTk](?![A-Za-z]))?` +
    String.raw`(?<pct>\s?%|\s?percent\b|\s?pp\b|\s?percentage points?\b)?` +
    String.raw`(?<unit>\s?(?:USD|SOL|minutes?|mins?|hours?|hrs?|days?|weeks?)\b|x(?![A-Za-z0-9]))?`,
  'g',
);
const CITE_RE = /\[(E\d+(?:\s*[,;]\s*E\d+)*)\]/g;
const UP = /\b(up|rose|risen|gain(?:ed|s)?|increas(?:ed|e|es)|jump(?:ed|s)?|climb(?:ed|s)?|surg(?:ed|es)?|grew|added|higher)\b/i;
const DOWN = /\b(down|fell|fallen|drop(?:ped|s)?|decreas(?:ed|e|es)|declin(?:ed|e|es)|lost|plung(?:ed|es)?|shed|lower|outflow|slid|sank)\b/i;

/**
 * @typedef {object} Claim
 * @property {string} text          the claim as written
 * @property {number} start
 * @property {number} end
 * @property {number} value         numeric value in base units (USD, %, hours, count)
 * @property {'usd'|'pct'|'duration'|'sol'|'number'} kind
 * @property {number} step          precision implied by the written digits (same units as value)
 * @property {string} qual
 * @property {-1|0|1} direction     sign implied by explicit sign or direction words
 * @property {string[]} cites       evidence ids attached to this claim
 * @property {number} group         index of the citation group used (-1 none)
 * @property {string[]} context     stemmed words of the clause around the claim
 * @property {string} sentence
 * @property {'verified'|'miscited'|'uncited'|'unverified'} [status]
 * @property {{id:string, field:string, value:number}|null} [match]
 * @property {string} [reason]
 */

/** Mask substrings that contain digits but are not claims (addresses, urls, dates, names) keeping indices. */
export function maskText(text, protectedStrings = []) {
  let t = text;
  const mask = (re) => {
    t = t.replace(re, (m) => '§'.repeat(m.length));
  };
  mask(/https?:\/\/\S+/g);
  mask(/\b[1-9A-HJ-NP-Za-km-z]{32,88}\b/g); // base58 addresses / signatures
  mask(/\b\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?\b/g); // ISO dates
  mask(/\bToken-2022\b/gi);
  mask(/\b(?:UTC|GMT)[+\-]\d{1,2}(?::\d{2})?\b/g);
  for (const s of protectedStrings) {
    if (!s || s.length < 2) continue;
    let i = t.indexOf(s);
    while (i !== -1) {
      t = t.slice(0, i) + '§'.repeat(s.length) + t.slice(i + s.length);
      i = t.indexOf(s, i + s.length);
    }
  }
  return t;
}

/** Sentence ranges: split at newlines and at . ! ? followed by whitespace. */
function sentences(text) {
  const out = [];
  let start = 0;
  const re = /\n+|(?<=[.!?])\s+(?=[A-Z\-*•(\[])/g;
  let m;
  while ((m = re.exec(text))) {
    out.push([start, m.index]);
    start = m.index + m[0].length;
  }
  out.push([start, text.length]);
  return out.filter(([a, b]) => b > a);
}

/**
 * Extract numeric claims from a memo.
 * @param {string} text
 * @param {string[]} [protectedStrings]
 * @returns {{claims: Claim[], citations: {start:number,end:number,ids:string[]}[]}}
 */
export function extractClaims(text, protectedStrings = []) {
  const masked0 = maskText(text, protectedStrings);
  const citations = [];
  let masked = masked0.replace(CITE_RE, (m, ids, off) => {
    citations.push({ start: off, end: off + m.length, ids: ids.split(/\s*[,;]\s*/) });
    return '§'.repeat(m.length);
  });
  const sents = sentences(text);
  /** @type {Claim[]} */
  const claims = [];
  for (const m of masked.matchAll(CLAIM_RE)) {
    const g = m.groups || {};
    const start = m.index ?? 0;
    const raw = m[0];
    const end = start + raw.trimEnd().length;
    const before = masked.slice(Math.max(0, start - 12), start);
    const after = masked.slice(start + raw.length, start + raw.length + 12);
    // ---- exemptions: windows, ranks, ranges, identifiers
    if (/^(?:h|d|m|w|hr|min|s)\b/i.test(after) && !g.pct && !g.unit && !g.suf) continue; // 24h, 7d, 5m
    if (/^[-‑–](?:hour|day|minute|week|candle|month|year)/i.test(after)) continue; // 24-hour window
    if (/^[-–]\d/.test(after) || /\d[-–]$/.test(before)) continue; // 11-20 range
    if (/^[A-Za-z0-9]/.test(after) && !g.unit) continue; // part of an identifier (v4, 1st, 2x? -> "x" handled below)
    if (/(?:\btop[\s-]|#|\bout of\s|\bpage\s|\bstep\s|\bTier\s)$/i.test(before)) continue;
    const numStr = g.num.replace(/,/g, '');
    const decimals = (numStr.split('.')[1] || '').length;
    const sufKey = (g.suf || '').trim();
    const mult = sufKey ? MULT[sufKey] ?? MULT[sufKey.toLowerCase()] ?? 1 : 1;
    let value = Number(numStr) * mult;
    let step = Math.pow(10, -decimals) * mult;
    const unit = (g.unit || '').trim().toLowerCase();
    /** @type {Claim['kind']} */
    let kind = 'number';
    if (g.pct) kind = 'pct';
    else if (g.cur || unit === 'usd') kind = 'usd';
    else if (unit === 'sol') kind = 'sol';
    else if (unit && unit !== 'x') {
      kind = 'duration';
      const u = unit.replace(/s$/, '');
      const f = DUR_HOURS[u] ?? 1;
      value *= f;
      step *= f;
    }
    if (kind === 'number' && /^(?:19|20)\d{2}$/.test(numStr) && !g.suf) continue; // bare year
    const sign = (g.sign || g.sign2 || '').replace('−', '-');
    const sIdx = sents.find(([a, b]) => start >= a && start < b) || [0, text.length];
    const sentence = text.slice(sIdx[0], sIdx[1]);
    const lead = masked.slice(Math.max(sIdx[0], start - 40), start);
    let direction = /** @type {-1|0|1} */ (sign === '-' ? -1 : sign === '+' ? 1 : 0);
    if (!direction) {
      const words = lead.split(/\s+/).slice(-5).join(' ');
      if (DOWN.test(words)) direction = -1;
      else if (UP.test(words)) direction = 1;
    }
    // citations: first group after the claim within the sentence, else the last group before it
    const inSent = citations.filter((c) => c.start >= sIdx[0] && c.start < sIdx[1]);
    const afterC = inSent.find((c) => c.start >= end);
    const beforeC = [...inSent].reverse().find((c) => c.end <= start);
    const group = afterC || beforeC || null;
    const cites = group?.ids || [];
    // clause around the claim (between , ; : boundaries) -> context words used to pick the right field
    const cs = Math.max(sIdx[0], ...[',', ';', ':', '(', ' - '].map((ch) => text.lastIndexOf(ch, start - 1) + 1));
    const ceCands = [',', ';', ':', ')', ' - '].map((ch) => text.indexOf(ch, end)).filter((i) => i !== -1 && i < sIdx[1]);
    const clause = text.slice(cs, ceCands.length ? Math.min(...ceCands) : sIdx[1]);
    claims.push({ text: raw.trim(), start, end, value: sign === '-' ? -value : value, kind, step, qual: (g.qual || '').trim().toLowerCase(), direction, cites, group: group ? citations.indexOf(group) : -1, context: contextWords(clause), sentence: sentence.trim() });
  }
  return { claims, citations };
}

const STOP = new Set(['pct', 'usd', 'the', 'and', 'of', 'in', 'is', 'a', 'to', 'on', 'at', 'by', 'for', 'with', 'vs', 'only', 'h24', 'window', 'rpc', 'cg']);
const SYN = { wallet: 'holder', wallets: 'holder', holds: 'holder', hold: 'holder', own: 'holder', owns: 'holder', fell: 'change', rose: 'change', dropped: 'change', drop: 'change', price: 'price', liquidity: 'liquidity', reserve: 'liquidity', trades: 'trade', trade: 'trade', sold: 'sell', selling: 'sell', bought: 'buy', buying: 'buy', valuation: 'fdv', old: 'age', created: 'age', ago: 'age', fee: 'fee', tax: 'fee' };
const stem = (w) => {
  const x = w.toLowerCase().replace(/[^a-z0-9]/g, '');
  const y = SYN[x] || x;
  return y.length > 3 && y.endsWith('s') ? y.slice(0, -1) : y;
};
/** @param {string} s */
export function contextWords(s) {
  return [...new Set(s.split(/[^A-Za-z0-9]+/).map(stem).filter((w) => w && w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w)))];
}
/** overlap between claim context and a field name ("max_drawdown_window_pct" -> max, drawdown) */
export function contextScore(c, field) {
  const f = field.split('_').map(stem).filter((w) => !STOP.has(w));
  return f.filter((w) => (c.context || []).includes(w)).length;
}

/** Is a ledger field compatible with a claim kind? */
export function compatible(kind, field) {
  if (kind === 'usd') return /_usd$/.test(field);
  if (kind === 'pct') return /_pct$|_pp$/.test(field);
  if (kind === 'sol') return /_sol$/.test(field);
  if (kind === 'duration') return /_hours$|_days$/.test(field);
  return true; // plain numbers may match counts, ratios, scores, supplies...
}

/** Does claim c match field value v (rounding/truncation aware)? */
export function matches(c, field, v) {
  if (!compatible(c.kind, field)) return false;
  let target = v;
  if (c.kind === 'duration' && /_days$/.test(field)) target = v * 24;
  // direction words vs sign of the evidence
  if (c.direction === 1 && target < 0) return false;
  if (c.direction === -1 && target > 0 && /change|flow|gap/.test(field)) return false;
  const a = Math.abs(c.value);
  const b = Math.abs(target);
  const q = c.qual;
  if (['over', 'more than', 'above', 'at least'].includes(q)) return b >= a * 0.999 && b <= a * 2;
  if (['under', 'less than', 'below', 'at most'].includes(q)) return b <= a * 1.001 && b >= a / 2;
  const rel = ['~', '≈', 'about', 'approximately', 'approx.', 'around', 'roughly', 'nearly', 'almost'].includes(q) ? 0.05 : 0.0025;
  // half a unit of the last written digit (rounding) or the relative slack, whichever is larger
  const tol = Math.max((c.step / 2) * 1.0000001, b * rel, 1e-12);
  return Math.abs(a - b) <= tol;
}

/**
 * Verify a memo against a ledger.
 * @param {string} memo
 * @param {import('../evidence/ledger.js').Ledger} ledger
 * @param {{mode?:'strip'|'flag'}} [opts]
 */
export function verifyMemo(memo, ledger, opts = {}) {
  const mode = opts.mode || 'strip';
  const { claims } = extractClaims(memo, ledger.stringValues());
  const facts = ledger.numericFacts();
  const order = new Map(ledger.entries.map((e, i) => [e.id, i]));
  // best candidate: most context overlap, then the newest entry (tool results are usually the freshest)
  const best = (list) => list.map((f) => ({ f, sc: contextScore(c0, f.field) })).sort((a, b) => b.sc - a.sc || order.get(b.f.id) - order.get(a.f.id))[0] || null;
  let c0 = null;
  for (const c of claims) {
    c0 = c;
    const valid = c.cites.filter((id) => ledger.get(id));
    const inCitedAll = facts.filter((f) => valid.includes(f.id) && matches(c, f.field, f.value));
    if (inCitedAll.length) {
      c.status = 'verified';
      c.match = best(inCitedAll).f;
      continue;
    }
    // outside the cited entries a bare number must also share context with the field name,
    // otherwise "14 large sells" could "match" some unrelated 14.4% elsewhere
    const cand = best(facts.filter((f) => matches(c, f.field, f.value)));
    const anywhere = cand && (c.kind !== 'number' || cand.sc > 0) ? cand.f : null;
    if (anywhere) {
      c.status = c.cites.length ? 'miscited' : 'uncited';
      c.match = anywhere;
      c.reason = c.cites.length ? `cited ${c.cites.join(',')} but value is in ${anywhere.id}.${anywhere.field}` : `value found in ${anywhere.id}.${anywhere.field}`;
    } else {
      c.status = 'unverified';
      c.match = null;
      c.reason = c.cites.length ? `no ${c.kind} field in ${c.cites.join(',')} (or anywhere in the ledger) matches` : 'no citation and no matching ledger value';
    }
  }
  // Build the sanitized memo (edits applied right-to-left on the original text)
  // A citation group whose claims are ALL miscited to the same entry is rewritten in place;
  // otherwise the correct id is inserted right after the claim.
  const { citations } = extractClaims(memo, ledger.stringValues());
  const rewrite = new Map();
  citations.forEach((g, gi) => {
    const users = claims.filter((c) => c.group === gi);
    const ids = new Set(users.map((c) => (c.status === 'miscited' ? c.match.id : null)));
    if (users.length && users.every((c) => c.status === 'miscited') && ids.size === 1) rewrite.set(gi, [...ids][0]);
  });
  const edits = [];
  for (const [gi, id] of rewrite) edits.push({ start: citations[gi].start, end: citations[gi].end, text: `[${id}]` });
  for (const c of claims) {
    if (c.status === 'uncited' || (c.status === 'miscited' && !rewrite.has(c.group))) edits.push({ start: c.end, end: c.end, text: ` [${c.match.id}]` });
    else if (c.status === 'unverified') edits.push(mode === 'strip' ? { start: c.start, end: c.end, text: '[unverified figure removed]' } : { start: c.end, end: c.end, text: ' [UNVERIFIED]' });
  }
  let clean = memo;
  for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end)) clean = clean.slice(0, e.start) + e.text + clean.slice(e.end);
  const n = claims.length;
  const count = (s) => claims.filter((c) => c.status === s).length;
  const summary = { total: n, verified: count('verified'), miscited: count('miscited'), uncited: count('uncited'), unverified: count('unverified') };
  return {
    claims,
    summary,
    score: n ? summary.verified / n : 1,
    clean,
    mode,
  };
}
