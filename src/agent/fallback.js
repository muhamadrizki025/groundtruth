// @ts-check
// Deterministic memo writer (no LLM). Used when LLM_API_KEY is empty or the LLM fails.
// Every figure is printed with the same formatters the verifier understands, and cites its entry.
import { fmtUsd, fmtPct, fmtSignedPct, fmtCount, fmtAge } from '../util/num.js';

const LEVEL_LINE = {
  HIGH: 'High risk on the evidence below. Treat as unsafe until the critical items are resolved.',
  ELEVATED: 'Elevated risk. Tradeable only with small size and a plan to exit.',
  MODERATE: 'Moderate risk. No critical red flags in the data, but check the items below.',
  LOW: 'Low risk on the available data. No red flags found by the rules (not a guarantee).',
};

/** @param {import('../collect/dossier.js').Dossier} d */
export function writeFallbackMemo(d) {
  const { info, data, top, ohlcv, trades, topHolders, holdersChart, coin, rpcMint, rpcLargest, derived, categories, insights } = d.facts;
  const E = d.ev;
  const L = [];
  const label = `${d.symbol || '?'}${d.name ? ` (${d.name})` : ''}`;
  L.push(`${label}: risk ${d.risk.level}`);
  L.push(`Mint: ${d.mint}`);
  L.push(`Verdict: ${LEVEL_LINE[d.risk.level]}`);
  L.push('');
  L.push('Market');
  if (data) {
    const parts = [];
    if (data.price_usd !== null) parts.push(`price ${fmtUsd(data.price_usd)}`);
    if (data.fdv_usd !== null) parts.push(`FDV ${fmtUsd(data.fdv_usd)}`);
    if (data.market_cap_usd) parts.push(`market cap ${fmtUsd(data.market_cap_usd)}`);
    if (data.liquidity_usd !== null) parts.push(`liquidity ${fmtUsd(data.liquidity_usd)}`);
    if (data.volume_24h_usd !== null) parts.push(`24h volume ${fmtUsd(data.volume_24h_usd)}`);
    L.push(`- ${cap(parts.join(', '))} [${E.data}].`);
  }
  if (derived?.liquidity_to_fdv_pct !== null && derived?.liquidity_to_fdv_pct !== undefined) L.push(`- Liquidity equals ${fmtPct(derived.liquidity_to_fdv_pct, 2)} of FDV [${E.derived}].`);
  if (top) {
    L.push(`- Main pool ${top.pool_name || ''} on ${top.dex || 'unknown DEX'}: liquidity ${fmtUsd(top.liquidity_usd)}, created ${fmtAge(top.pool_age_hours)} ago, 24h change ${fmtSignedPct(top.price_change_24h_pct)}, ${fmtCount(top.buys_24h)} buys vs ${fmtCount(top.sells_24h)} sells in 24h [${E.pools[0]}].`);
  }
  if (ohlcv?.candles) L.push(`- Last ${fmtAge(ohlcv.window_hours)} of hourly candles: change ${fmtSignedPct(ohlcv.change_window_pct)}, max drawdown ${fmtPct(ohlcv.max_drawdown_window_pct)}, range ${fmtUsd(ohlcv.low_window_usd)} to ${fmtUsd(ohlcv.high_window_usd)} [${E.ohlcv}].`);
  if (trades?.trades_sampled) L.push(`- Latest ${fmtCount(trades.trades_sampled)} trades: ${fmtCount(trades.buys)} buys / ${fmtCount(trades.sells)} sells, net flow ${fmtUsd(trades.net_flow_usd)}, ${fmtCount(trades.unique_traders)} distinct wallets, largest trade ${fmtUsd(trades.largest_trade_usd)} [${E.trades}].`);
  if (coin) L.push(`- CoinGecko listing: market-cap rank ${coin.market_cap_rank ?? 'n/a'}, aggregated price ${fmtUsd(coin.cg_price_usd)}, 24h ${fmtSignedPct(coin.cg_price_change_24h_pct)} [${E.coin}].`);
  else if (d.facts.coin === null) L.push('- Not listed on CoinGecko (only indexed on-chain by GeckoTerminal).');
  if (categories?.length) {
    const c = categories[0];
    L.push(`- Sector context: ${c.category_name} market cap ${fmtUsd(c.category_market_cap_usd)}, 24h ${fmtSignedPct(c.category_mcap_change_24h_pct)} [${E.categories[0]}].`);
  }
  L.push('');
  L.push('Holders & control');
  if (info) {
    const parts = [];
    if (info.holders_count !== null) parts.push(`${fmtCount(info.holders_count)} holders`);
    if (info.holders_top10_pct !== null) parts.push(`top 10 hold ${fmtPct(info.holders_top10_pct)}`);
    if (info.developer_holding_pct !== null) parts.push(`developer wallet ${fmtPct(info.developer_holding_pct)}`);
    if (info.gt_score !== null) parts.push(`GT Score ${info.gt_score.toFixed(1)}`);
    if (parts.length) L.push(`- ${cap(parts.join(', '))} [${E.info}].`);
  }
  if (topHolders?.top1_pct !== null && topHolders?.top1_pct !== undefined) L.push(`- Largest wallet holds ${fmtPct(topHolders.top1_pct)} of supply [${E.topHolders}].`);
  if (holdersChart?.points >= 2) L.push(`- Holder count ${fmtSignedPct(holdersChart.holders_change_pct)} over the charted period, now ${fmtCount(holdersChart.holders_end)} [${E.holdersChart}].`);
  if (rpcMint?.isMint) {
    L.push(`- On-chain mint (${rpcMint.program}): mint authority ${rpcMint.mintAuthority ? 'LIVE' : 'revoked'}, freeze authority ${rpcMint.freezeAuthority ? 'LIVE' : 'revoked'}${rpcMint.riskyExtensions.length ? `, risky extensions: ${rpcMint.riskyExtensions.map((x) => x.name).join(', ')}` : ''} [${E.rpcMint}].`);
  }
  if (rpcLargest?.top10Pct !== null && rpcLargest?.top10Pct !== undefined) L.push(`- Top 10 token accounts on-chain hold ${fmtPct(rpcLargest.top10Pct)}; excluding pool vaults ${fmtPct(rpcLargest.top10ExPoolsPct)} [${E.rpcLargest}].`);
  for (const b of d.facts.liveBalances || []) {
    if (!b.dev || b.pct === null) continue;
    L.push(`- Developer wallet holds ${fmtPct(b.pct, 2)} of supply on-chain right now${b.idx !== null ? `, versus ${fmtPct(b.idx, 2)} in CoinGecko's top-holder index` : ''} [${E.liveBalances}].`);
  }
  const HL = d.facts.holderLabels;
  if (HL) {
    const parts = [];
    for (const [k, t] of [['exchange_pct', 'exchanges'], ['lock_pct', 'locks/vesting'], ['multisig_pct', 'multisigs'], ['program_controlled_pct', 'program-controlled (PDA)'], ['pool_pct', 'pools'], ['burn_pct', 'burn']]) if (HL[k] > 0.05) parts.push(`${t} ${fmtPct(HL[k])}`);
    L.push(`- Of the ${fmtCount(HL.sample_size)} largest holders, ${fmtCount(HL.labeled_in_sample)} ${HL.labeled_in_sample === 1 ? 'is' : 'are'} labeled${parts.length ? ` (${parts.join(', ')})` : ''}; the top 10 unlabeled wallets hold ${fmtPct(HL.unlabeled_top10_pct)} [${E.holderLabels}].`);
  }
  L.push('');
  L.push('Red flags');
  const shown = d.risk.flags.filter((f) => f.severity !== 'info');
  if (!shown.length) L.push('- None triggered by the rules.');
  for (const f of shown) L.push(`- ${f.severity.toUpperCase()}: ${f.text}`);
  const ctx = d.risk.flags.filter((f) => f.severity === 'info' && f.code !== 'NO_SOCIALS');
  if (ctx.length) {
    L.push('');
    L.push('Context (not counted as red flags)');
    for (const f of ctx) L.push(`- ${f.text}`);
  }
  const dis = d.crosscheck.checks.filter((c) => c.status === 'disagree');
  L.push('');
  L.push('Cross-check (CoinGecko vs chain)');
  if (!d.crosscheck.checks.length) L.push('- Not possible (one side unavailable).');
  else if (!dis.length) L.push(`- ${d.crosscheck.checks.filter((c) => c.status === 'agree').length} checks agree, none disagree [${E.crosscheck}].`);
  for (const c of dis) {
    const ids = [...c.evidence, E.crosscheck].filter(Boolean).join(', ');
    L.push(`- DISAGREE on ${c.check}: CoinGecko "${c.coingecko}", chain "${c.chain}" [${ids}]. ${c.note} [${ids}].`);
  }
  if (insights?.length) {
    L.push('');
    L.push('Recent CoinGecko insights');
    for (const i of insights.slice(0, 2)) L.push(`- "${i.title}" [${E.insights}]`);
  }
  if (d.errors.length || d.skipped.length) {
    L.push('');
    L.push('Gaps');
    for (const e of d.errors) L.push(`- ${e.step}: unavailable this run (see report)`);
    for (const s of d.skipped) L.push(`- ${s.step}: skipped (plan)`);
  }
  return L.join('\n');
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
