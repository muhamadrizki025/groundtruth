// @ts-check
// Pure parsers: CoinGecko / RPC response bodies -> flat ledger fields (see naming convention in ledger.js).
import { num, hoursSince } from '../util/num.js';

const r = (x, d = 6) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(d)));

/** GET /onchain/networks/solana/tokens/{address}/info */
export function extractTokenInfo(body) {
  const a = body?.data?.attributes || {};
  const d = a.holders?.distribution_percentage || {};
  const g = a.gt_score_details || {};
  const socials = [a.twitter_handle, a.telegram_handle, a.discord_url, a.farcaster_url, a.zora_url, ...(a.websites || [])].filter(Boolean);
  const lp = a.launchpad_details;
  return {
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    coingecko_coin_id: a.coingecko_coin_id ?? null,
    gt_score: r(num(a.gt_score), 2),
    gt_score_pool: r(num(g.pool), 2),
    gt_score_transaction: r(num(g.transaction), 2),
    gt_score_creation: r(num(g.creation), 2),
    gt_score_info: r(num(g.info), 2),
    gt_score_holders: r(num(g.holders), 2),
    gt_verified: a.gt_verified ?? null,
    holders_count: num(a.holders?.count),
    holders_top10_pct: num(d.top_10),
    holders_11_20_pct: num(d['11_20']),
    holders_21_40_pct: num(d['21_40']),
    holders_rest_pct: num(d.rest),
    holders_last_updated: a.holders?.last_updated ?? null,
    mint_authority: a.mint_authority ?? null, // documented as a status string, e.g. "no"
    freeze_authority: a.freeze_authority ?? null,
    is_honeypot: a.is_honeypot === undefined ? null : String(a.is_honeypot),
    is_nsfw: a.is_nsfw ?? null,
    developer_address: a.developer_address ?? null,
    developer_holding_pct: num(a.developer_holding_percentage),
    socials_count: socials.length,
    twitter_handle: a.twitter_handle ?? null,
    websites: a.websites || [],
    categories: a.categories || [],
    gt_category_ids: a.gt_category_ids || [],
    launchpad_graduation_pct: lp ? num(lp.graduation_percentage) : null,
    launchpad_completed: lp ? !!lp.completed : null,
  };
}

/** GET /onchain/networks/solana/tokens/{address}?include=top_pools */
export function extractTokenData(body, now = Date.now()) {
  const a = body?.data?.attributes || {};
  const topPools = (body?.data?.relationships?.top_pools?.data || []).map((p) => String(p.id).replace(/^solana_/, ''));
  return {
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    price_usd: num(a.price_usd),
    fdv_usd: r(num(a.fdv_usd), 2),
    market_cap_usd: r(num(a.market_cap_usd), 2),
    liquidity_usd: r(num(a.total_reserve_in_usd), 2),
    volume_24h_usd: r(num(a.volume_usd?.h24), 2),
    total_supply: num(a.normalized_total_supply),
    decimals: num(a.decimals),
    last_trade_age_hours: r(hoursSince(a.last_trade_timestamp, now), 2),
    top_pools: topPools,
  };
}

/** One pool object (from token pools / new pools / pool by address). `mint` decides which side is "our" token. */
export function extractPool(p, mint, now = Date.now()) {
  const a = p?.attributes || {};
  const baseId = p?.relationships?.base_token?.data?.id || '';
  const quoteId = p?.relationships?.quote_token?.data?.id || '';
  const isBase = !mint || baseId === `solana_${mint}`;
  const tx = a.transactions || {};
  const pc = a.price_change_percentage || {};
  const v = a.volume_usd || {};
  const age = hoursSince(a.pool_created_at, now);
  return {
    pool_address: a.address ?? String(p?.id || '').replace(/^solana_/, ''),
    pool_name: a.name ?? null,
    dex: p?.relationships?.dex?.data?.id ?? null,
    base_token: baseId.replace(/^solana_/, '') || null,
    quote_token: quoteId.replace(/^solana_/, '') || null,
    token_is_base: isBase,
    price_usd: num(isBase ? a.base_token_price_usd : a.quote_token_price_usd),
    liquidity_usd: r(num(a.reserve_in_usd), 2),
    fdv_usd: r(num(a.fdv_usd), 2),
    market_cap_usd: r(num(a.market_cap_usd), 2),
    volume_1h_usd: r(num(v.h1), 2),
    volume_6h_usd: r(num(v.h6), 2),
    volume_24h_usd: r(num(v.h24), 2),
    price_change_1h_pct: num(pc.h1),
    price_change_6h_pct: num(pc.h6),
    price_change_24h_pct: num(pc.h24),
    buys_1h: num(tx.h1?.buys),
    sells_1h: num(tx.h1?.sells),
    buys_24h: num(tx.h24?.buys),
    sells_24h: num(tx.h24?.sells),
    buyers_24h: num(tx.h24?.buyers),
    sellers_24h: num(tx.h24?.sellers),
    pool_created_at: a.pool_created_at ?? null,
    pool_age_hours: r(age, 3),
    pool_age_days: r(age === null ? null : age / 24, 2),
    community_sus_report: num(a.community_sus_report),
    sentiment_negative_pct: num(a.sentiment_vote_negative_percentage),
  };
}

/** `included` array -> map id -> attributes (tokens, dexes). */
export function includedMap(body) {
  const m = new Map();
  for (const x of body?.included || []) m.set(x.id, x.attributes || {});
  return m;
}

/** GET .../pools/{pool}/ohlcv/{timeframe}: rows [ts, o, h, l, c, v], newest first. */
export function extractOhlcv(body, timeframe = 'hour', aggregate = 1) {
  const rows = (body?.data?.attributes?.ohlcv_list || []).map((x) => x.map(Number)).sort((a, b) => a[0] - b[0]);
  if (!rows.length) return { candles: 0 };
  const stepH = timeframe === 'day' ? 24 * aggregate : timeframe === 'hour' ? aggregate : timeframe === 'minute' ? aggregate / 60 : aggregate / 3600;
  const last = rows[rows.length - 1];
  const first = rows[0];
  let peak = -Infinity;
  let mdd = 0;
  for (const c of rows) {
    peak = Math.max(peak, c[2]);
    mdd = Math.max(mdd, (peak - c[3]) / peak);
  }
  const back = Math.round(24 / stepH);
  const ref24 = rows.length > back ? rows[rows.length - 1 - back][4] : null;
  return {
    timeframe: `${aggregate}${timeframe}`,
    candles: rows.length,
    window_hours: r(rows.length * stepH, 2),
    last_close_usd: last[4],
    first_open_usd: first[1],
    change_window_pct: r(((last[4] - first[1]) / first[1]) * 100, 2),
    change_24h_pct: ref24 ? r(((last[4] - ref24) / ref24) * 100, 2) : null,
    high_window_usd: Math.max(...rows.map((c) => c[2])),
    low_window_usd: Math.min(...rows.map((c) => c[3])),
    max_drawdown_window_pct: r(mdd * 100, 2),
    volume_window_usd: r(rows.reduce((s, c) => s + c[5], 0), 2),
    last_candle_at: new Date(last[0] * 1000).toISOString(),
  };
}

/** GET .../pools/{pool}/trades or .../tokens/{token}/trades (most recent first, up to 300). */
export function extractTrades(body) {
  const t = (body?.data || []).map((x) => x.attributes || {});
  if (!t.length) return { trades_sampled: 0 };
  let buys = 0, sells = 0, bv = 0, sv = 0, maxv = 0;
  const byWallet = new Map();
  const times = [];
  let largestTx = null;
  for (const x of t) {
    const v = num(x.volume_in_usd) || 0;
    if (x.kind === 'buy') { buys++; bv += v; } else { sells++; sv += v; }
    if (v > maxv) { maxv = v; largestTx = x.tx_hash || null; }
    byWallet.set(x.tx_from_address, (byWallet.get(x.tx_from_address) || 0) + v);
    const ts = Date.parse(x.block_timestamp);
    if (Number.isFinite(ts)) times.push(ts);
  }
  const total = bv + sv;
  const topWallet = [...byWallet.entries()].sort((a, b) => b[1] - a[1])[0];
  const span = times.length ? (Math.max(...times) - Math.min(...times)) / 3_600_000 : null;
  return {
    trades_sampled: t.length,
    buys,
    sells,
    buy_volume_usd: r(bv, 2),
    sell_volume_usd: r(sv, 2),
    net_flow_usd: r(bv - sv, 2),
    largest_trade_usd: r(maxv, 2),
    largest_trade_tx: largestTx,
    unique_traders: byWallet.size,
    top_trader: topWallet?.[0] ?? null,
    top_trader_volume_share_pct: total ? r((topWallet[1] / total) * 100, 2) : null,
    sample_span_hours: r(span, 2),
  };
}

/** GET .../tokens/{address}/top_holders (Analyst) */
export function extractTopHolders(body, supply = null) {
  const h = body?.data?.attributes?.holders || [];
  const pct = h.map((x) => holderPct(x, supply) || 0);
  return {
    holders_returned: h.length,
    top1_pct: pct.length ? r(pct[0], 4) : null,
    top10_pct: pct.length ? r(pct.slice(0, 10).reduce((s, x) => s + x, 0), 4) : null,
    top1_address: h[0]?.address ?? null,
    top1_label: h[0]?.label ?? null,
    top1_value_usd: num(h[0]?.value),
    last_updated_at: body?.data?.attributes?.last_updated_at ?? null,
    pct_basis: h.some((x) => num(x.percentage) === null) ? 'amount / on-chain supply (CoinGecko percentage not yet indexed)' : 'CoinGecko percentage',
    _holders: h.slice(0, 10).map((x) => ({ rank: x.rank, address: x.address, label: x.label, pct: holderPct(x, supply) })),
  };
}

/** CoinGecko leaves `percentage` null for freshly launched tokens; fall back to amount / supply. */
export function holderPct(x, supply) {
  const p = num(x?.percentage);
  if (p !== null) return p;
  const a = num(x?.amount);
  return a !== null && supply ? (a / supply) * 100 : null;
}

/** GET .../tokens/{token}/holders_chart (Analyst): [[iso, count], ...] */
export function extractHoldersChart(body) {
  const l = (body?.data?.attributes?.token_holders_list || []).map(([t, c]) => [String(t), Number(c)]).sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
  if (l.length < 2) return { points: l.length };
  const first = l[0][1];
  const last = l[l.length - 1][1];
  return {
    points: l.length,
    holders_start: first,
    holders_end: last,
    holders_change_pct: r(((last - first) / first) * 100, 2),
    holders_change: last - first,
    from: l[0][0],
    to: l[l.length - 1][0],
  };
}

/** GET /coins/solana/contract/{address} */
export function extractCoin(body) {
  const m = body?.market_data || {};
  return {
    coin_id: body?.id ?? null,
    cg_name: body?.name ?? null,
    market_cap_rank: num(body?.market_cap_rank),
    cg_price_usd: num(m.current_price?.usd),
    cg_market_cap_usd: num(m.market_cap?.usd),
    cg_volume_24h_usd: num(m.total_volume?.usd),
    cg_price_change_24h_pct: r(num(m.price_change_percentage_24h), 2),
    cg_price_change_7d_pct: r(num(m.price_change_percentage_7d), 2),
    ath_usd: num(m.ath?.usd),
    ath_change_pct: r(num(m.ath_change_percentage?.usd), 2),
    watchlist_users: num(body?.watchlist_portfolio_users),
    categories: body?.categories || [],
  };
}

/** GET /coins/categories -> the rows matching the given names (case-insensitive). */
export function matchCategories(body, names) {
  const want = new Set((names || []).map((s) => String(s).toLowerCase()));
  return (Array.isArray(body) ? body : []).filter((c) => want.has(String(c.name).toLowerCase()) || want.has(String(c.id).toLowerCase())).map((c) => ({
    category_id: c.id,
    category_name: c.name,
    category_market_cap_usd: r(num(c.market_cap), 0),
    category_mcap_change_24h_pct: r(num(c.market_cap_change_24h), 2),
    category_volume_24h_usd: r(num(c.volume_24h), 0),
  }));
}

/** GET /insights?coin_id= */
export function extractInsights(body) {
  const l = Array.isArray(body) ? body : body?.data || [];
  return l.slice(0, 5).map((x) => ({ title: x.title, posted_at: x.posted_at, description: x.description }));
}
