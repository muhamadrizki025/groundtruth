// @ts-check
// Direct Solana JSON-RPC reads. These are the ground truth that CoinGecko's security fields are checked against.
import { fetchJson, Throttle } from '../util/http.js';
import { ResponseCache } from '../util/cache.js';

/** In-process cache TTLs (ms). Transactions are immutable; account state is cached only briefly so
 *  repeat /dd of the same token within seconds does not re-hit the rate-limited public endpoint. */
export const RPC_TTL = { getTransaction: 24 * 3600_000, getSignaturesForAddress: 120_000, default: 20_000 };
import { loadFixture, recordFixture, fixtureKey } from './fixtures.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

/** Token-2022 extensions that let an issuer take, tax, block or freeze holders' tokens. */
export const RISKY_EXTENSIONS = {
  permanentDelegate: 'a permanent delegate can transfer or burn tokens from any holder',
  transferFeeConfig: 'transfers pay a fee to the issuer (tax token)',
  transferHook: 'every transfer calls an issuer-controlled program',
  defaultAccountState: 'new token accounts may start frozen',
  nonTransferable: 'tokens cannot be transferred',
  pausableConfig: 'issuer can pause all transfers',
  mintCloseAuthority: 'mint account can be closed by an authority',
};

/** base58 Solana address check (length + alphabet only). */
export const isSolanaAddress = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

export class SolanaRpc {
  /** @param {import('../config.js').Config} cfg @param {{fetchImpl?:typeof fetch, log?:(s:string)=>void}} [deps] */
  constructor(cfg, deps = {}) {
    this.cfg = cfg;
    this.fetchImpl = deps.fetchImpl || fetch;
    this.log = deps.log || (() => {});
    // the public endpoint allows ~100 req/10s per IP but rate-limits heavy methods; paid RPCs allow far more
    this.throttle = new Throttle(Number(process.env.SOLANA_MAX_RPM || (/api\.mainnet-beta\.solana\.com/.test(cfg.solanaRpcUrl) ? 240 : 600)));
    this.id = 0;
    this.cache = new ResponseCache(null);
    this.calls = 0;
  }
  /**
   * @param {{budgetMs?:number, retries?:number}} [o] budgetMs: total time for this call incl. throttle waits and retries
   * @returns {Promise<{result:any, meta:{method:string, params:any[], at:string, synthetic:boolean, cached?:boolean}}>}
   */
  async call(method, params, keySuffix = '', o = {}) {
    const at = new Date().toISOString();
    const key = fixtureKey(`${method}_${typeof params[0] === 'string' ? params[0] : Array.isArray(params[0]) ? params[0][0] : 'x'}${keySuffix ? '_' + keySuffix : ''}`);
    if (this.cfg.fixtures) {
      const fx = loadFixture('rpc', key, this.cfg.fixtureVariant);
      if (fx.response.error) throw new Error(`RPC ${method}: ${fx.response.error.message}`);
      return { result: fx.response.result, meta: { method, params, at: fx.at, synthetic: fx.synthetic } };
    }
    const r = await this.cache.wrap(JSON.stringify([method, params]), RPC_TTL[method] ?? RPC_TTL.default, async () => {
      this.calls++;
      const body = await fetchJson(this.cfg.solanaRpcUrl, {
        init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) },
        throttle: this.throttle,
        fetchImpl: this.fetchImpl,
        budgetMs: o.budgetMs,
        ...(o.retries !== undefined ? { retries: o.retries } : {}),
        onRetry: (i) => this.log(`solana ${method}: ${i.status}, retry ${i.attempt}`),
      });
      if (body?.error) throw new Error(`RPC ${method}: ${body.error.message}`);
      return body;
    });
    const body = r.value;
    if (this.cfg.record && !r.cached) recordFixture('rpc', key, { method, params }, { jsonrpc: '2.0', result: body.result });
    return { result: body.result, meta: { method, params, at: r.cached ? new Date(r.at).toISOString() : at, synthetic: false, cached: r.cached } };
  }
  getMint(mint, o = {}) {
    return this.call('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }], '', o);
  }
  getLargestAccounts(mint, o = {}) {
    return this.call('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }], '', o);
  }
  getMultipleAccounts(addrs, o = {}) {
    return this.call('getMultipleAccounts', [addrs, { encoding: 'jsonParsed', commitment: 'confirmed' }], '', o);
  }
  getSignatures(address, limit = 3, o = {}) {
    return this.call('getSignaturesForAddress', [address, { limit, commitment: 'confirmed' }], '', o);
  }
  getTransaction(signature, o = {}) {
    return this.call('getTransaction', [signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], '', o);
  }
  /** SPL token accounts owned by a wallet, for one token program. */
  getTokenAccountsByOwner(owner, programId, o = {}) {
    return this.call('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }], programId === TOKEN_2022_PROGRAM ? 't22' : 'spl', o);
  }
}

/**
 * Parse a jsonParsed getAccountInfo result for an SPL / Token-2022 mint.
 * @returns {{exists:boolean, isMint:boolean, program:string|null, programId:string|null, mintAuthority:string|null, freezeAuthority:string|null, supplyRaw:string|null, decimals:number|null, supply:number|null, extensions:{name:string,state:any}[], riskyExtensions:{name:string,why:string,state:any}[], transferFeeBps:number|null}}
 */
export function parseMintAccount(result) {
  const empty = { exists: false, isMint: false, program: null, programId: null, mintAuthority: null, freezeAuthority: null, supplyRaw: null, decimals: null, supply: null, extensions: [], riskyExtensions: [], transferFeeBps: null };
  const v = result?.value;
  if (!v) return empty;
  const parsed = v.data?.parsed;
  const program = v.data?.program || null;
  if (!parsed || parsed.type !== 'mint') return { ...empty, exists: true, program, programId: v.owner || null };
  const info = parsed.info || {};
  const extensions = (info.extensions || []).map((x) => ({ name: x.extension, state: x.state ?? null }));
  const riskyExtensions = [];
  let transferFeeBps = null;
  for (const x of extensions) {
    if (x.name === 'transferFeeConfig') {
      const bps = x.state?.newerTransferFee?.transferFeeBasisPoints ?? x.state?.olderTransferFee?.transferFeeBasisPoints ?? null;
      transferFeeBps = bps === null ? null : Number(bps);
      if (!transferFeeBps) continue; // a zero-fee config is harmless today (authority could raise it; noted elsewhere)
    }
    if (x.name === 'defaultAccountState' && x.state?.accountState !== 'frozen') continue;
    if (x.name === 'transferHook' && !x.state?.programId) continue;
    if (x.name === 'permanentDelegate' && !x.state?.delegate) continue;
    if (RISKY_EXTENSIONS[x.name]) riskyExtensions.push({ name: x.name, why: RISKY_EXTENSIONS[x.name], state: x.state });
  }
  const decimals = typeof info.decimals === 'number' ? info.decimals : null;
  const supplyRaw = info.supply ?? null;
  return {
    exists: true,
    isMint: true,
    program,
    programId: v.owner || null,
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    supplyRaw,
    decimals,
    supply: supplyRaw !== null && decimals !== null ? Number(BigInt(supplyRaw)) / 10 ** decimals : null,
    extensions,
    riskyExtensions,
    transferFeeBps,
  };
}

/**
 * Concentration from getTokenLargestAccounts (token ACCOUNTS, not owners; pool vaults included).
 * @param {any} result @param {number|null} supply UI supply
 */
export function parseLargestAccounts(result, supply) {
  const accts = (result?.value || []).map((a) => ({ address: a.address, ui: Number(a.uiAmountString ?? a.uiAmount ?? 0) }));
  const pct = (x) => (supply ? (x / supply) * 100 : null);
  const top1 = accts[0]?.ui ?? 0;
  const top10 = accts.slice(0, 10).reduce((s, a) => s + a.ui, 0);
  return {
    accounts: accts.map((a) => ({ ...a, pct: pct(a.ui) })),
    top1Pct: pct(top1),
    top10Pct: pct(top10),
    count: accts.length,
  };
}
