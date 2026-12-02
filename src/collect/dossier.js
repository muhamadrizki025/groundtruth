// @ts-check
// Builds the evidence dossier for one Solana token: resolves the input, calls CoinGecko + Solana RPC
// (in parallel), then writes ledger entries in a FIXED order so evidence ids are reproducible.
import { Ledger } from '../evidence/ledger.js';
import { links } from '../evidence/links.js';
import { PlanRestrictedError } from '../sources/coingecko.js';
import { isSolanaAddress, parseMintAccount, parseLargestAccounts } from '../sources/solana.js';
import * as X from './extract.js';
import { crossCheck } from '../analysis/crosscheck.js';
import { assessRisk } from '../analysis/risk.js';
import { accountMap, analyseHolders, pdaProbeCandidates, programsInTx, classifyAddress } from '../analysis/holders.js';
import { KNOWN_AUTHORITIES, KNOWN_PROGRAMS } from '../labels/known.js';
import { noTimings } from '../util/timings.js';

/**
 * @typedef {object} Dossier
 * @property {string} mint
 * @property {string|null} symbol
 * @property {string|null} name
 * @property {Ledger} ledger
 * @property {Record<string, any>} ev    evidence ids by role (info, data, pools[], ohlcv, trades, topHolders, ...)
 * @property {Record<string, any>} facts parsed values by role
 * @property {any} resolution
 * @property {{step:string,message:string}[]} errors
 * @property {{step:string,reason:string}[]} skipped
 * @property {any} crosscheck
 * @property {any} risk
 * @property {string} builtAt
 */

/** Pull a Solana address out of a GeckoTerminal / Solscan / pump.fun / Birdeye URL, or return input. */
export function normaliseInput(input) {
  const s = String(input || '').trim();
  const m = s.match(/(?:tokens|token|pools|address|coin)\/([1-9A-HJ-NP-Za-km-z]{32,44})/) || s.match(/pump\.fun\/(?:coin\/)?([1-9A-HJ-NP-Za-km-z]{32,44})/);
  if (m) return { kind: /pools\//.test(s) ? 'pool' : 'address', value: m[1] };
  if (isSolanaAddress(s)) return { kind: 'address', value: s };
  return { kind: 'ticker', value: s.replace(/^\$/, '') };
}

/** Default time budgets for one /dd (ms). Solana reads past their budget are reported as gaps, never guessed. */
export const DOSSIER_BUDGETS = { rpcMs: 8_000, pdaMs: 6_000 };

const settle = async (step, fn, errors, skipped, timings = noTimings) => {
  try {
    return await timings.call(step, fn);
  } catch (e) {
    if (e instanceof PlanRestrictedError) skipped.push({ step, reason: e.message });
    else errors.push({ step, message: String(e?.message || e).slice(0, 300) });
    return null;
  }
};

/**
 * @param {string} input mint address, pool address/URL, or ticker
 * @param {{cg: import('../sources/coingecko.js').CoinGecko, rpc: import('../sources/solana.js').SolanaRpc, log?:(s:string)=>void, now?:number, replay?:boolean, timings?:any, budgets?:{rpcMs?:number, pdaMs?:number}}} deps  replay: offline fixtures; ages are computed as of the moment the token data was recorded
 * @returns {Promise<Dossier>}
 */
export async function buildDossier(input, { cg, rpc, log = () => {}, now = Date.now(), replay = false, timings = noTimings, budgets = DOSSIER_BUDGETS }) {
  const ledger = new Ledger();
  /** @type {Record<string, any>} */
  const ev = { pools: [], categories: [] };
  /** @type {Record<string, any>} */
  const facts = {};
  const errors = [];
  const skipped = [];
  const meta = (m) => ({ endpoint: m.endpoint, params: m.params, at: m.at, synthetic: m.synthetic, cached: m.cached });

  // ---------- 1. resolve input -> mint ----------
  const norm = normaliseInput(input);
  let mint = norm.kind === 'address' ? norm.value : null;
  let resolution = { query: input, kind: norm.kind, ambiguous: false, candidates: [] };
  if (norm.kind === 'pool') {
    const p = await settle('resolve pool', () => cg.pool(norm.value), errors, skipped, timings);
    const base = p?.data?.data?.relationships?.base_token?.data?.id;
    if (base) mint = String(base).replace(/^solana_/, '');
  } else if (norm.kind === 'ticker') {
    log(`resolving ticker ${norm.value} via /onchain/search/pools`);
    const r = await settle('resolve ticker', () => cg.searchPools(norm.value), errors, skipped, timings);
    const inc = X.includedMap(r?.data);
    const best = new Map();
    for (const p of r?.data?.data || []) {
      for (const side of ['base_token', 'quote_token']) {
        const id = p.relationships?.[side]?.data?.id;
        const t = inc.get(id);
        if (!t || String(t.symbol).toLowerCase() !== norm.value.toLowerCase()) continue;
        const liq = Number(p.attributes?.reserve_in_usd || 0);
        const cur = best.get(t.address);
        if (!cur || liq > cur.liquidity_usd) best.set(t.address, { address: t.address, symbol: t.symbol, name: t.name, liquidity_usd: liq, pool: p.attributes?.address, coingecko_coin_id: t.coingecko_coin_id || null });
      }
    }
    const cands = [...best.values()].sort((a, b) => b.liquidity_usd - a.liquidity_usd);
    resolution = { query: norm.value, kind: 'ticker', ambiguous: cands.length > 1, candidates: cands.slice(0, 8) };
    if (cands[0]) {
      mint = cands[0].address;
      const e = ledger.add({
        source: 'geckoterminal', ...meta(r.meta), title: `Ticker resolution for "${norm.value}"`,
        fields: { query: norm.value, candidates_count: cands.length, chosen_mint: mint, chosen_liquidity_usd: Number(cands[0].liquidity_usd.toFixed(2)), runner_up_liquidity_usd: cands[1] ? Number(cands[1].liquidity_usd.toFixed(2)) : null },
        links: [links.gtToken(mint)],
      });
      ev.resolution = e.id;
    }
  }
  if (!mint) throw new Error(`could not resolve "${input}" to a Solana token mint${errors.length ? ': ' + errors.map((e) => e.message).join('; ') : ''}`);

  // ---------- 2-3. evidence calls, started as soon as their inputs exist ----------
  // Every independent call starts at once; dependent calls chain on just the promise they need, so a slow
  // or rate-limited Solana read never holds up CoinGecko calls (and vice versa). Solana reads are bounded by
  // a time budget: a source that cannot answer in time is recorded under "gaps" as unavailable this run.
  log(`collecting evidence for ${mint}`);
  const S = (step, fn) => settle(step, fn, errors, skipped, timings);
  const ro = budgets.rpcMs ? { budgetMs: budgets.rpcMs } : {};
  const infoP = S('token info', () => cg.tokenInfo(mint));
  const dataP = S('token data', () => cg.tokenData(mint));
  const poolsP = S('token pools', () => cg.tokenPools(mint));
  const rpcMintP = S('solana getAccountInfo', () => rpc.getMint(mint, ro));
  const rpcLargestP = S('solana getTokenLargestAccounts', () => rpc.getLargestAccounts(mint, ro));
  const topHoldersP = S('top holders', () => cg.topHolders(mint, 20));
  const holdersChartP = S('holders chart', () => cg.holdersChart(mint, '7'));
  const coinP = S('coin by contract', () => cg.coinByContract(mint).catch((e) => (e?.status === 404 ? { notListed: true } : Promise.reject(e))));

  // market branch: pools -> main pool -> candles + trades
  const marketP = Promise.all([dataP, poolsP]).then(async ([data, pools]) => {
    // offline replay of a REAL recording: measure ages (pool age, last trade) as of when it was recorded
    if (replay && data?.meta && !data.meta.synthetic && Number.isFinite(Date.parse(data.meta.at))) now = Date.parse(data.meta.at);
    const poolObjs = (pools?.data?.data || []).map((p) => X.extractPool(p, mint, now)).sort((a, b) => (b.liquidity_usd || 0) - (a.liquidity_usd || 0));
    const topPool = poolObjs[0]?.pool_address || (data ? X.extractTokenData(data.data, now).top_pools[0] : null);
    const [ohlcvR, tradesR] = await Promise.all([
      topPool ? S('pool ohlcv', () => cg.poolOhlcv(topPool, 'hour', 1, 72)) : null,
      topPool ? S('pool trades', () => cg.poolTrades(topPool)) : null,
    ]);
    return { poolObjs, topPool, ohlcvR, tradesR };
  });
  // listing branch: CoinGecko coin -> categories + insights
  const listingP = coinP.then(async (coinR) => {
    const coin = coinR && !coinR.notListed ? X.extractCoin(coinR.data) : null;
    const [catsR, insightsR] = await Promise.all([
      coin?.categories?.length ? S('categories', () => cg.categories()) : null,
      coin?.coin_id ? S('coin insights', () => cg.insights(coin.coin_id)) : null,
    ]);
    return { coin, catsR, insightsR };
  });
  // on-chain owners of the largest token accounts
  const ownersP = rpcLargestP.then(async (rpcLargestR) => {
    const largestRaw = rpcLargestR?.result?.value || [];
    const ownersR = largestRaw.length ? await S('solana getMultipleAccounts (owners)', () => rpc.getMultipleAccounts(largestRaw.slice(0, 10).map((a) => a.address), ro)) : null;
    return { largestRaw, ownersR };
  });
  // account info of CoinGecko's top-holder wallets (owner program, executable) for labelling
  const holderAcctsP = topHoldersP.then((topHoldersR) => {
    const w = (topHoldersR?.data?.data?.attributes?.holders || []).slice(0, 20).map((h) => String(h.address));
    return w.length ? S('solana getMultipleAccounts (holder wallets)', () => rpc.getMultipleAccounts(w, ro)) : null;
  });

  const [info, data, rpcMintR, topHoldersR, holderAcctsR, market] = await Promise.all([infoP, dataP, rpcMintP, topHoldersP, holderAcctsP, marketP]);
  timings.mark('dossier_core');
  const { poolObjs, topPool, ohlcvR, tradesR } = market;
  const rpcMint = rpcMintR ? parseMintAccount(rpcMintR.result) : null;
  const supplyForPct = rpcMint?.supply ?? (data ? X.extractTokenData(data.data, now).total_supply : null) ?? null;
  const cgHolderList = (topHoldersR?.data?.data?.attributes?.holders || []).slice(0, 20).map((h) => ({ rank: Number(h.rank), address: String(h.address), pct: X.holderPct(h, supplyForPct) || 0, cgLabel: h.label ?? null }));
  const cgWallets = cgHolderList.map((h) => h.address);
  const accounts = holderAcctsR ? accountMap(cgWallets, holderAcctsR.result) : new Map();
  const poolAddrMap = new Map(poolObjs.map((p) => [p.pool_address, p.dex || '']));

  // ---------- 3b. holder labelling (on-chain account owner + curve check, then name PDAs from recent txs) ----------
  // CoinGecko wallet-level top holders are used when available; otherwise on-chain largest accounts grouped
  // by owner (that path has to wait for the largest-accounts read).
  const tokenAcctOwner = new Map();
  let largestRaw = [];
  let rpcLargestR = null;
  const joinOwners = async () => {
    rpcLargestR = await rpcLargestP;
    const o = await ownersP;
    largestRaw = o.largestRaw;
    for (const [i, v] of (o.ownersR?.result?.value || []).entries()) tokenAcctOwner.set(largestRaw[i]?.address, v?.data?.parsed?.info?.owner || null);
    const extraOwners = [...new Set([...tokenAcctOwner.values()].filter((x) => x && !accounts.has(x)))];
    if (extraOwners.length) {
      const r = await S('solana getMultipleAccounts (token-account owners)', () => rpc.getMultipleAccounts(extraOwners, ro));
      if (r) for (const [k, v] of accountMap(extraOwners, r.result)) accounts.set(k, v);
    }
  };
  let holderList = /** @type {{rank:number,address:string,pct:number,cgLabel:string|null,pct_indexed?:number,live?:boolean}[]} */ (cgHolderList);
  let holderSource = /** @type {'coingecko-top-holders'|'rpc-largest-owners'} */ ('coingecko-top-holders');
  /** @type {Promise<void>|null} */
  let ownersJoin = null;
  if (!holderList.length) {
    await joinOwners();
    if (largestRaw.length) {
      const sup = rpcMint?.supply ?? null;
      const agg = new Map();
      for (const a of largestRaw) {
        const o = tokenAcctOwner.get(a.address) || a.address;
        agg.set(o, (agg.get(o) || 0) + Number(a.uiAmountString ?? a.uiAmount ?? 0));
      }
      holderList = [...agg.entries()].sort((x, y) => y[1] - x[1]).map(([address, ui], i) => ({ rank: i + 1, address, pct: sup ? (ui / sup) * 100 : 0, cgLabel: null }));
      holderSource = 'rpc-largest-owners';
    }
  } else ownersJoin = joinOwners(); // runs alongside the live-balance and PDA reads below

  // live balances: CoinGecko's top-holder list is an index snapshot; read the developer wallet and the
  // largest ordinary wallets straight from the chain so a dump since indexing is visible.
  const supplyNow = rpcMint?.supply ?? null;
  const devAddr = info ? X.extractTokenInfo(info.data).developer_address : null;
  const liveTargets = [...new Set([devAddr, ...holderList.filter((h) => classifyAddress(h.address, accounts.get(h.address), { poolAddresses: poolAddrMap }).category === 'unlabeled').slice(0, 3).map((h) => h.address)].filter(Boolean))].slice(0, 4);
  /** @type {Map<string,{ui:number, pct:number|null}>} */
  const live = new Map();
  let liveAt = null;
  let liveSynthetic = false;
  if (rpcMint?.isMint && rpcMint.programId && holderSource === 'coingecko-top-holders') {
    await Promise.all(liveTargets.map(async (w) => {
      const r = await S(`solana getTokenAccountsByOwner (${w.slice(0, 6)})`, () => rpc.getTokenAccountsByOwner(w, rpcMint.programId, ro));
      if (!r) return;
      liveAt = r.meta.at;
      liveSynthetic = liveSynthetic || !!r.meta.synthetic;
      const ui = (r.result?.value || []).filter((a) => a.account?.data?.parsed?.info?.mint === mint).reduce((sum, a) => sum + Number(a.account.data.parsed.info.tokenAmount?.uiAmountString ?? 0), 0);
      live.set(w, { ui, pct: supplyNow ? (ui / supplyNow) * 100 : null });
    }));
    holderList = holderList.map((h) => (live.has(h.address) && live.get(h.address).pct !== null ? { ...h, pct_indexed: h.pct, pct: /** @type {number} */ (live.get(h.address).pct), live: true } : h));
  }
  timings.mark('dossier_live_balances');
  // name the program behind large PDA holders from their latest transactions; bounded by one shared
  // deadline (unnamed PDAs stay labeled "program-controlled, program unidentified")
  const pdaPrograms = new Map();
  const probe = pdaProbeCandidates(holderList, accounts).filter((a) => !KNOWN_AUTHORITIES[a] && !poolAddrMap.has(a));
  const pdaDeadline = Date.now() + (budgets.pdaMs || 60_000);
  const left = () => ({ budgetMs: Math.max(1, pdaDeadline - Date.now()), retries: 1 });
  const probeAll = Promise.all(probe.map(async (addr) => {
    const sigs = await S(`solana getSignaturesForAddress (${addr.slice(0, 6)})`, () => rpc.getSignatures(addr, 3, left()));
    const progs = new Set();
    const txs = await Promise.all((sigs?.result || []).slice(0, 2).map((sg) => S(`solana getTransaction (${String(sg.signature).slice(0, 6)})`, () => rpc.getTransaction(sg.signature, left()))));
    for (const tx of txs) for (const p of programsInTx(tx?.result)) progs.add(p);
    pdaPrograms.set(addr, [...progs]);
  }));
  // hard stop even if a transport ignores its budget: whatever was named by the deadline is used
  let probeTimer;
  const probeTimedOut = await Promise.race([probeAll.then(() => false), new Promise((r) => (probeTimer = setTimeout(() => r(true), Math.max(0, pdaDeadline - Date.now()) + 250)))]);
  clearTimeout(probeTimer);
  if (probeTimedOut) errors.push({ step: 'solana PDA program naming', message: `time budget exceeded: ${budgets.pdaMs || 60_000}ms; unnamed PDAs stay "program unidentified"` });
  timings.mark('dossier_pda_probe');
  if (ownersJoin) await ownersJoin;
  const { coin, catsR, insightsR } = await listingP;
  const [pools, holdersChartR, coinR] = await Promise.all([poolsP, holdersChartP, coinP]);
  timings.mark('dossier_all_reads');
  const holderAnalysis = holderList.length ? analyseHolders({ holders: holderList, accounts, poolAddresses: poolAddrMap, pdaPrograms: new Map(pdaPrograms), source: holderSource }) : null;

  // ---------- 4. ledger, fixed order ----------
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')));
  if (info) {
    facts.info = X.extractTokenInfo(info.data);
    ev.info = ledger.add({ source: 'geckoterminal', ...meta(info.meta), title: 'Token info & security (GT Score, holders, authorities)', fields: facts.info, links: [links.gtToken(mint)] }).id;
  }
  if (data) {
    facts.data = X.extractTokenData(data.data, now);
    ev.data = ledger.add({ source: 'geckoterminal', ...meta(data.meta), title: 'Token market data (price, FDV, liquidity, volume)', fields: facts.data, links: [links.gtToken(mint)] }).id;
  }
  for (const p of poolObjs.slice(0, 3)) {
    const e = ledger.add({ source: 'geckoterminal', ...meta(pools.meta), title: `Pool ${p.pool_name || p.pool_address} (${p.dex || 'dex?'})`, fields: p, links: [links.gtPool(p.pool_address), links.solscanAccount(p.pool_address)] });
    ev.pools.push(e.id);
  }
  facts.pools = poolObjs;
  facts.top = poolObjs[0] || null;
  facts.poolCount = poolObjs.length;
  if (ohlcvR) {
    facts.ohlcv = X.extractOhlcv(ohlcvR.data, 'hour', 1);
    ev.ohlcv = ledger.add({ source: 'geckoterminal', ...meta(ohlcvR.meta), title: `Hourly OHLCV, main pool (${facts.ohlcv.candles} candles)`, fields: { pool_address: topPool, ...facts.ohlcv }, links: [links.gtPool(topPool)] }).id;
  }
  if (tradesR) {
    facts.trades = X.extractTrades(tradesR.data);
    ev.trades = ledger.add({ source: 'geckoterminal', ...meta(tradesR.meta), title: `Recent trades, main pool (${facts.trades.trades_sampled} sampled)`, fields: { pool_address: topPool, ...facts.trades }, links: [links.gtPool(topPool), ...(facts.trades.top_trader ? [links.solscanAccount(facts.trades.top_trader)] : []), ...(facts.trades.largest_trade_tx ? [links.solscanTx(facts.trades.largest_trade_tx)] : [])] }).id;
  }
  if (topHoldersR) {
    facts.topHolders = X.extractTopHolders(topHoldersR.data, supplyForPct);
    ev.topHolders = ledger.add({ source: 'geckoterminal', ...meta(topHoldersR.meta), title: 'Top holders (wallet level)', fields: strip(facts.topHolders), links: [links.solscanHolders(mint), ...(facts.topHolders.top1_address ? [links.solscanAccount(facts.topHolders.top1_address)] : [])] }).id;
  }
  if (holdersChartR) {
    facts.holdersChart = X.extractHoldersChart(holdersChartR.data);
    if (facts.holdersChart.points >= 2) ev.holdersChart = ledger.add({ source: 'geckoterminal', ...meta(holdersChartR.meta), title: 'Holder count trend (7 days)', fields: facts.holdersChart, links: [links.gtToken(mint)] }).id;
  }
  if (coin) {
    facts.coin = coin;
    ev.coin = ledger.add({ source: 'coingecko', ...meta(coinR.meta), title: `CoinGecko listing: ${coin.cg_name}`, fields: coin, links: [links.cgCoin(coin.coin_id)] }).id;
  } else if (coinR?.notListed) {
    facts.coin = null;
  }
  if (catsR && coin) {
    // prefer the most specific (smallest) categories: better comparables than umbrella sectors
    const matched = X.matchCategories(catsR.data, coin.categories).filter((c) => c.category_market_cap_usd).sort((a, b) => a.category_market_cap_usd - b.category_market_cap_usd).slice(0, 3);
    for (const c of matched) ev.categories.push(ledger.add({ source: 'coingecko', ...meta(catsR.meta), title: `Category: ${c.category_name}`, fields: c, links: [links.cgCategory(c.category_id)] }).id);
    facts.categories = matched;
  }
  if (insightsR) {
    facts.insights = X.extractInsights(insightsR.data);
    if (facts.insights.length) ev.insights = ledger.add({ source: 'coingecko', ...meta(insightsR.meta), title: 'CoinGecko AI coin insights', fields: { insights_count: facts.insights.length, titles: facts.insights.map((i) => i.title) }, links: coin ? [links.cgCoin(coin.coin_id)] : [] }).id;
  }
  if (rpcMintR && rpcMint) {
    facts.rpcMint = rpcMint;
    ev.rpcMint = ledger.add({
      source: 'solana-rpc', endpoint: 'RPC getAccountInfo (jsonParsed)', params: { account: mint }, at: rpcMintR.meta.at, synthetic: rpcMintR.meta.synthetic,
      title: 'Mint account read directly from Solana',
      fields: {
        program: rpcMint.program, mint_authority: rpcMint.mintAuthority ?? 'none', freeze_authority: rpcMint.freezeAuthority ?? 'none',
        decimals: rpcMint.decimals, supply: rpcMint.supply, extensions: rpcMint.extensions.map((e) => e.name), risky_extensions: rpcMint.riskyExtensions.map((e) => e.name),
        transfer_fee_pct: rpcMint.transferFeeBps === null ? null : rpcMint.transferFeeBps / 100,
      },
      links: [links.solscanToken(mint)],
    }).id;
  }
  if (rpcLargestR) {
    const owners = tokenAcctOwner;
    const conc = parseLargestAccounts(rpcLargestR.result, rpcMint?.supply ?? facts.data?.total_supply ?? null);
    const isPoolOwner = (o) => !!o && (poolAddrMap.has(o) || KNOWN_POOL_AUTHORITIES.has(o) || holderAnalysis?._rows.find((r) => r.address === o)?.category === 'pool' || (accounts.get(o)?.owner && classifyPoolProgram(accounts.get(o).owner)));
    const accts = conc.accounts.map((a) => ({ ...a, owner: owners.get(a.address) || null, isPool: isPoolOwner(owners.get(a.address) || '') }));
    const exPools = accts.filter((a) => !a.isPool).slice(0, 10).reduce((s, a) => s + (a.pct || 0), 0);
    facts.rpcLargest = { ...conc, accounts: accts, top10ExPoolsPct: conc.top10Pct === null ? null : exPools, poolOwnedAccounts: accts.filter((a) => a.isPool).length };
    ev.rpcLargest = ledger.add({
      source: 'solana-rpc', endpoint: 'RPC getTokenLargestAccounts + getMultipleAccounts', params: { mint }, at: rpcLargestR.meta.at, synthetic: rpcLargestR.meta.synthetic,
      title: 'Largest token accounts read directly from Solana',
      fields: { accounts_returned: conc.count, rpc_top1_pct: round(conc.top1Pct, 4), rpc_top10_pct: round(conc.top10Pct, 4), rpc_top10_ex_pools_pct: round(facts.rpcLargest.top10ExPoolsPct, 4), pool_owned_accounts: facts.rpcLargest.poolOwnedAccounts, top1_owner: accts[0]?.owner || null },
      links: [links.solscanHolders(mint), ...(accts[0]?.owner ? [links.solscanAccount(accts[0].owner)] : [])],
    }).id;
  }

  if (live.size) {
    const rows = [...live.entries()].map(([w, v]) => {
      const h = cgHolderList.find((x) => x.address === w);
      return { w, ui: v.ui, pct: v.pct, idx: h ? h.pct : null, dev: w === devAddr };
    });
    facts.liveBalances = rows;
    const fields = {};
    rows.forEach((r, i) => {
      const k = r.dev ? 'developer' : `holder${i + 1}`;
      fields[`${k}_wallet`] = r.w;
      fields[`${k}_balance_now`] = Number(r.ui.toFixed(2));
      fields[`${k}_now_pct`] = r.pct === null ? null : Number(r.pct.toFixed(4));
      fields[`${k}_indexed_pct`] = r.idx === null ? null : Number(r.idx.toFixed(4));
      fields[`${k}_change_pp`] = r.pct === null || r.idx === null ? null : Number((r.pct - r.idx).toFixed(2));
    });
    ev.liveBalances = ledger.add({
      source: 'solana-rpc', endpoint: 'RPC getTokenAccountsByOwner (jsonParsed)', params: { wallets: rows.length, mint }, at: liveAt || undefined, synthetic: liveSynthetic,
      title: 'Key holder balances read live from Solana (developer + largest wallets)',
      fields, links: rows.slice(0, 3).map((r) => links.solscanAccount(r.w)),
      note: '*_indexed_pct = CoinGecko top-holders snapshot; *_now_pct = balance on-chain right now / on-chain supply',
    }).id;
  }
  if (holderAnalysis) {
    facts.holderLabels = holderAnalysis;
    const { _rows, ...f } = holderAnalysis;
    ev.holderLabels = ledger.add({
      source: 'derived', endpoint: 'holder labelling: getMultipleAccounts owner program + ed25519 curve check + curated labels', params: { holders: holderAnalysis.sample_size, source: holderAnalysis.source },
      title: 'Who the large holders are (labeled vs unlabeled)',
      fields: { ...f, labels: _rows.slice(0, 20).map((r) => `#${r.rank} ${r.address.slice(0, 4)}…${r.address.slice(-4)} ${Number((r.pct || 0).toFixed(2))}% ${r.category}: ${r.label}`) },
      inputs: [ev.topHolders, ev.rpcLargest, ev.pools[0], ev.liveBalances].filter(Boolean),
      note: 'Unlabeled = ordinary keypair wallets with no public attribution. Exchanges, locks, multisigs, pools and program-controlled (PDA) addresses are labeled from on-chain owner data.',
      links: _rows.filter((r) => r.category === 'unlabeled').slice(0, 3).map((r) => links.solscanAccount(r.address)),
      synthetic: !!(topHoldersR?.meta?.synthetic || rpcLargestR?.meta?.synthetic),
    }).id;
  }

  // ---------- 5. derived metrics (deterministic, cite inputs) ----------
  const d = facts.data || {};
  const top = facts.top || {};
  const derived = {
    liquidity_to_fdv_pct: d.liquidity_usd && d.fdv_usd ? round((d.liquidity_usd / d.fdv_usd) * 100, 3) : null,
    volume_to_liquidity: d.volume_24h_usd && d.liquidity_usd ? round(d.volume_24h_usd / d.liquidity_usd, 3) : null,
    buy_sell_ratio_24h: top.buys_24h && top.sells_24h ? round(top.buys_24h / top.sells_24h, 3) : null,
    cg_vs_onchain_price_gap_pct: facts.coin?.cg_price_usd && d.price_usd ? round(((d.price_usd - facts.coin.cg_price_usd) / facts.coin.cg_price_usd) * 100, 3) : null,
    rpc_top10_ex_pools_pct: facts.rpcLargest ? round(facts.rpcLargest.top10ExPoolsPct, 4) : null,
    pools_indexed: facts.poolCount ?? null,
  };
  facts.derived = derived;
  const inputs = [ev.data, ev.pools[0], ev.coin, ev.rpcLargest].filter(Boolean);
  if (Object.values(derived).some((v) => v !== null)) ev.derived = ledger.add({ source: 'derived', endpoint: 'derived (deterministic arithmetic)', params: {}, title: 'Derived ratios', fields: derived, inputs, note: 'computed from the cited entries; no external call', synthetic: inputs.some((i) => ledger.get(i)?.synthetic) }).id;

  // ---------- 6. cross-check ----------
  const xc = crossCheck({ cgInfo: facts.info, cgData: facts.data, cgTopHolders: facts.topHolders, rpcMint: facts.rpcMint, rpcLargest: facts.rpcLargest, holders: holderAnalysis?._rows || [], liveBalances: facts.liveBalances || [], ids: { liveBalances: ev.liveBalances, info: ev.info, data: ev.data, topHolders: ev.topHolders, rpcMint: ev.rpcMint, rpcLargest: ev.rpcLargest, holderLabels: ev.holderLabels } });
  if (xc.checks.length) ev.crosscheck = ledger.add({ source: 'derived', endpoint: 'cross-check CoinGecko vs Solana RPC', params: {}, title: 'Cross-check: CoinGecko vs chain', fields: { checks: xc.checks.length, agreements: xc.checks.filter((c) => c.status === 'agree').length, disagreements: xc.checks.filter((c) => c.status === 'disagree').length, ...xc.derived }, inputs: [ev.info, ev.data, ev.topHolders, ev.rpcMint, ev.rpcLargest, ev.holderLabels].filter(Boolean), synthetic: ledger.anySynthetic }).id;

  /** @type {Dossier} */
  const dossier = {
    mint,
    symbol: facts.info?.symbol || facts.data?.symbol || null,
    name: facts.info?.name || facts.data?.name || null,
    ledger, ev, facts, resolution, errors, skipped, crosscheck: xc, risk: null, builtAt: new Date(now).toISOString(),
  };
  dossier.risk = assessRisk(dossier);
  return dossier;
}

const round = (x, d) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(d)));

/** Owners of AMM vault token accounts. Pool-address owners are detected from CoinGecko pools. */
export const KNOWN_POOL_AUTHORITIES = new Set(Object.keys(KNOWN_AUTHORITIES));
const classifyPoolProgram = (programId) => KNOWN_PROGRAMS[programId]?.category === 'pool';
