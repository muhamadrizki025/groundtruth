// @ts-check
// CoinGecko API client (Pro/Analyst, Demo, or keyless) with retry/backoff, throttle, cache, fixtures.
// Endpoints follow https://docs.coingecko.com/reference/endpoint-overview . Onchain endpoints use the
// GeckoTerminal network id `solana`; coin endpoints use the asset platform id `solana`.
import { fetchJson, Throttle, HttpError } from '../util/http.js';
import { ResponseCache } from '../util/cache.js';
import { loadFixture, recordFixture, fixtureKey } from './fixtures.js';

export const NETWORK = 'solana'; // GeckoTerminal network id
export const PLATFORM = 'solana'; // CoinGecko asset platform id

export class PlanRestrictedError extends Error {
  constructor(endpoint) {
    super(`${endpoint} needs a CoinGecko Analyst/Pro plan (set CG_PRO_API_KEY, or CG_ANALYST_FEATURES=1)`);
    this.endpoint = endpoint;
  }
}

/** Params that change the response for the same path become part of the fixture file name. */
export function keySuffix(params) {
  const parts = [];
  for (const k of ['coin_id', 'query', 'contract_addresses', 'trade_volume_in_usd_greater_than']) if (params[k] !== undefined) parts.push(`${k}-${params[k]}`);
  if (params.aggregate !== undefined && String(params.aggregate) !== '1') parts.push(`agg-${params.aggregate}`);
  if (params.days !== undefined && String(params.days) !== '7') parts.push(`days-${params.days}`);
  return parts.length ? '__' + parts.join('_') : '';
}

/** Default cache TTLs per endpoint family (ms). */
const TTL = {
  info: 10 * 60_000,
  market: 60_000,
  trades: 30_000,
  slow: 60 * 60_000,
};

/**
 * @typedef {object} CgResult
 * @property {any} data
 * @property {{endpoint:string, path:string, params:Record<string,any>, url:string, at:string, cached:boolean, synthetic:boolean}} meta
 */

export class CoinGecko {
  /** @param {import('../config.js').Config} cfg @param {{fetchImpl?:typeof fetch, log?:(s:string)=>void}} [deps] */
  constructor(cfg, deps = {}) {
    this.cfg = cfg;
    this.fetchImpl = deps.fetchImpl || fetch;
    this.log = deps.log || (() => {});
    this.throttle = new Throttle(cfg.cgMaxRpm);
    this.cache = new ResponseCache(cfg.fixtures ? null : cfg.cacheDir + '/cg');
    this.analyst = cfg.analyst;
    this.calls = 0;
  }

  /**
   * @param {string} template  documented path template (recorded in the ledger)
   * @param {string} path      concrete path
   * @param {Record<string,any>} [params]
   * @param {{ttl?:number, analyst?:boolean, budgetMs?:number}} [opts]
   * @returns {Promise<CgResult>}
   */
  async get(template, path, params = {}, opts = {}) {
    const endpoint = `GET ${template}`;
    if (opts.analyst && !this.analyst) throw new PlanRestrictedError(template);
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    const qs = new URLSearchParams(Object.entries(clean).map(([k, v]) => [k, String(v)])).toString();
    const url = `${this.cfg.cgBaseUrl}${path}${qs ? '?' + qs : ''}`; // key goes in a header, never in the URL
    const at = new Date().toISOString();
    if (this.cfg.fixtures) {
      const fx = loadFixture('cg', fixtureKey(path + keySuffix(clean)), this.cfg.fixtureVariant);
      return { data: fx.response, meta: { endpoint, path, params: clean, url, at: fx.at, cached: false, synthetic: fx.synthetic } };
    }
    const headers = { accept: 'application/json', 'user-agent': 'groundtruth/0.1' };
    if (this.cfg.cgKeyHeader) headers[this.cfg.cgKeyHeader] = this.cfg.cgKey;
    try {
      const r = await this.cache.wrap(url, opts.ttl ?? TTL.market, async () => {
        this.calls++;
        return fetchJson(url, {
          init: { headers },
          throttle: this.throttle,
          fetchImpl: this.fetchImpl,
          budgetMs: opts.budgetMs ?? this.cfg.cgBudgetMs ?? undefined,
          throttleInBudget: false,
          onRetry: (i) => this.log(`coingecko ${template}: ${i.status}, retry ${i.attempt} in ${Math.round(i.delayMs)}ms`),
        });
      });
      if (this.cfg.record) recordFixture('cg', fixtureKey(path + keySuffix(clean)), { endpoint, path, params: clean }, r.value);
      return { data: r.value, meta: { endpoint, path, params: clean, url, at: new Date(r.at).toISOString(), cached: r.cached, synthetic: false } };
    } catch (e) {
      if (this.cfg.record && e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429) recordFixture('cg', fixtureKey(path + keySuffix(clean)), { endpoint, path, params: clean }, e.body, e.status);
      // 10005 = endpoint not on this plan -> stop trying analyst endpoints for this process
      if (e instanceof HttpError && (e.body?.status?.error_code === 10005 || e.body?.error_code === 10005)) {
        this.analyst = false;
        throw new PlanRestrictedError(template);
      }
      throw e;
    }
  }

  // ---------- onchain (GeckoTerminal) ----------
  tokenInfo(addr) {
    return this.get('/onchain/networks/{network}/tokens/{address}/info', `/onchain/networks/${NETWORK}/tokens/${addr}/info`, {}, { ttl: TTL.info });
  }
  tokenData(addr) {
    return this.get('/onchain/networks/{network}/tokens/{address}', `/onchain/networks/${NETWORK}/tokens/${addr}`, { include: 'top_pools' });
  }
  tokenPools(addr, page = 1) {
    return this.get('/onchain/networks/{network}/tokens/{token_address}/pools', `/onchain/networks/${NETWORK}/tokens/${addr}/pools`, { include: 'base_token,quote_token,dex', include_gt_community_data: true, page });
  }
  pool(poolAddr) {
    return this.get('/onchain/networks/{network}/pools/{address}', `/onchain/networks/${NETWORK}/pools/${poolAddr}`, { include: 'base_token,quote_token,dex', include_gt_community_data: true });
  }
  /** @param {'day'|'hour'|'minute'|'second'} timeframe */
  poolOhlcv(poolAddr, timeframe = 'hour', aggregate = 1, limit = 72) {
    return this.get('/onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}', `/onchain/networks/${NETWORK}/pools/${poolAddr}/ohlcv/${timeframe}`, { aggregate, limit, currency: 'usd' });
  }
  poolTrades(poolAddr, minUsd = 0) {
    return this.get('/onchain/networks/{network}/pools/{pool_address}/trades', `/onchain/networks/${NETWORK}/pools/${poolAddr}/trades`, { trade_volume_in_usd_greater_than: minUsd || undefined }, { ttl: TTL.trades });
  }
  newPools(page = 1) {
    return this.get('/onchain/networks/{network}/new_pools', `/onchain/networks/${NETWORK}/new_pools`, { include: 'base_token,quote_token,dex', include_gt_community_data: true, page }, { ttl: TTL.trades });
  }
  trendingPools(page = 1) {
    return this.get('/onchain/networks/{network}/trending_pools', `/onchain/networks/${NETWORK}/trending_pools`, { include: 'base_token,quote_token,dex', page });
  }
  searchPools(query) {
    return this.get('/onchain/search/pools', '/onchain/search/pools', { query, network: NETWORK, include: 'base_token,quote_token,dex' }, { ttl: TTL.info });
  }
  onchainPrice(addrs) {
    const a = [].concat(addrs).join(',');
    return this.get('/onchain/simple/networks/{network}/token_price/{addresses}', `/onchain/simple/networks/${NETWORK}/token_price/${a}`, { include_market_cap: true, include_24hr_vol: true, include_24hr_price_change: true, include_total_reserve_in_usd: true });
  }
  // Analyst / Pro-only
  topHolders(addr, n = 20) {
    return this.get('/onchain/networks/{network}/tokens/{address}/top_holders', `/onchain/networks/${NETWORK}/tokens/${addr}/top_holders`, { holders: n }, { analyst: true, ttl: TTL.info });
  }
  holdersChart(addr, days = '7') {
    return this.get('/onchain/networks/{network}/tokens/{token_address}/holders_chart', `/onchain/networks/${NETWORK}/tokens/${addr}/holders_chart`, { days }, { analyst: true, ttl: TTL.info });
  }
  tokenTrades(addr, minUsd = 0) {
    return this.get('/onchain/networks/{network}/tokens/{token_address}/trades', `/onchain/networks/${NETWORK}/tokens/${addr}/trades`, { trade_volume_in_usd_greater_than: minUsd || undefined }, { analyst: true, ttl: TTL.trades });
  }
  /** @param {Record<string,any>} filters documented megafilter query params */
  megafilter(filters) {
    return this.get('/onchain/pools/megafilter', '/onchain/pools/megafilter', { networks: NETWORK, include: 'base_token,quote_token,dex', ...filters }, { analyst: true, ttl: TTL.trades });
  }

  // ---------- CoinGecko (aggregated) ----------
  coinByContract(addr) {
    return this.get('/coins/{id}/contract/{contract_address}', `/coins/${PLATFORM}/contract/${addr}`, {}, { ttl: TTL.info });
  }
  simpleTokenPrice(addr) {
    return this.get('/simple/token_price/{id}', `/simple/token_price/${PLATFORM}`, { contract_addresses: addr, vs_currencies: 'usd', include_market_cap: true, include_24hr_vol: true, include_24hr_change: true, include_last_updated_at: true });
  }
  categories() {
    return this.get('/coins/categories', '/coins/categories', { order: 'market_cap_desc' }, { ttl: TTL.slow });
  }
  insights(coinId) {
    return this.get('/insights', '/insights', { coin_id: coinId, per_page: 5 }, { analyst: true, ttl: TTL.slow });
  }
}
