// @ts-check
// The evidence ledger. Every API call (and every deterministic derivation) becomes an entry E1, E2, ...
// The memo may only state numbers that appear here; the verifier enforces it.
//
// Field naming convention (the verifier relies on it):
//   *_usd  -> US dollar amounts        *_pct  -> percentages (already x100)
//   *_hours / *_days -> durations      *_sol  -> SOL amounts
//   anything else numeric -> plain number/count. Non-numeric fields are kept for display/cross-checks.

/**
 * @typedef {object} EvidenceEntry
 * @property {string} id                E1, E2, ...
 * @property {'coingecko'|'geckoterminal'|'solana-rpc'|'derived'} source
 * @property {string} endpoint          e.g. GET /onchain/networks/{network}/tokens/{address}/info
 * @property {Record<string,any>} params  request params (never includes the API key)
 * @property {string} at                ISO timestamp of the call (or of the cached response)
 * @property {string} title             human label
 * @property {Record<string,string|number|boolean|null|string[]>} fields  extracted values
 * @property {{label:string,url:string}[]} links  where a human can check this
 * @property {boolean} synthetic        true when served from a hand-built fixture
 * @property {boolean} cached
 * @property {string[]} [inputs]        for derived entries: ids of the entries used
 * @property {string} [note]
 */

const SECRET_PARAM = /^(x[-_]cg[-_](pro|demo)[-_]api[-_]key|api[-_]?key|key|token)$/i;

export class Ledger {
  constructor() {
    /** @type {EvidenceEntry[]} */
    this.entries = [];
  }
  /**
   * @param {Omit<EvidenceEntry,'id'|'at'|'synthetic'|'cached'|'links'> & {at?:string,synthetic?:boolean,cached?:boolean,links?:{label:string,url:string}[]}} e
   * @returns {EvidenceEntry}
   */
  add(e) {
    const params = {};
    for (const [k, v] of Object.entries(e.params || {})) if (!SECRET_PARAM.test(k)) params[k] = v;
    const fields = {};
    for (const [k, v] of Object.entries(e.fields || {})) {
      if (v === undefined) continue;
      fields[k] = typeof v === 'number' && !Number.isFinite(v) ? null : v;
    }
    const entry = {
      id: `E${this.entries.length + 1}`,
      source: e.source,
      endpoint: e.endpoint,
      params,
      at: e.at || new Date().toISOString(),
      title: e.title,
      fields,
      links: e.links || [],
      synthetic: !!e.synthetic,
      cached: !!e.cached,
      ...(e.inputs ? { inputs: e.inputs } : {}),
      ...(e.note ? { note: e.note } : {}),
    };
    this.entries.push(entry);
    return entry;
  }
  /** @param {string} id */
  get(id) {
    return this.entries.find((e) => e.id === id) || null;
  }
  get size() {
    return this.entries.length;
  }
  get anySynthetic() {
    return this.entries.some((e) => e.synthetic);
  }
  /** All numeric fields across the ledger: [{id, field, value}] */
  numericFacts() {
    const out = [];
    for (const e of this.entries) for (const [field, value] of Object.entries(e.fields)) if (typeof value === 'number' && Number.isFinite(value)) out.push({ id: e.id, field, value });
    return out;
  }
  /** All string values worth masking before claim extraction (names, symbols, addresses). */
  stringValues() {
    const s = new Set();
    for (const e of this.entries) for (const v of Object.values(e.fields)) {
      if (typeof v === 'string' && v.length >= 2 && /\d/.test(v)) s.add(v);
      if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && /\d/.test(x)) s.add(x);
    }
    return [...s].sort((a, b) => b.length - a.length);
  }
  toJSON() {
    return this.entries;
  }
}
