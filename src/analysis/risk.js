// @ts-check
// Deterministic risk rules over the dossier. Every flag cites the evidence ids it rests on.
// Thresholds are deliberately conservative and documented in README ("Risk rules").
import { fmtUsd, fmtPct, fmtAge, fmtCount } from '../util/num.js';
import { KNOWN_ISSUER_TOKENS } from '../labels/known.js';

/**
 * @typedef {{code:string, severity:'critical'|'high'|'medium'|'info', text:string, evidence:string[]}} Flag
 */

export const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, info: 3 };

/** @param {import('../collect/dossier.js').Dossier} d */
export function assessRisk(d) {
  /** @type {Flag[]} */
  const flags = [];
  const add = (code, severity, text, evidence) => flags.push({ code, severity, text, evidence: evidence.filter(Boolean) });
  const { info, data, top, rpcMint, rpcLargest, topHolders, ohlcv, trades, derived } = d.facts;
  const E = d.ev;
  const est = establishedSignals(d);

  // --- authorities (chain wins; fall back to CoinGecko if RPC unavailable)
  if (rpcMint?.isMint) {
    if (rpcMint.mintAuthority) add('MINT_AUTHORITY_LIVE', 'critical', `Mint authority is live on-chain: supply can be inflated at will [${E.rpcMint}].`, [E.rpcMint]);
    if (rpcMint.freezeAuthority) add('FREEZE_AUTHORITY_LIVE', 'high', `Freeze authority is live on-chain: holder accounts can be frozen [${E.rpcMint}].`, [E.rpcMint]);
    for (const x of rpcMint.riskyExtensions || []) add(`T22_${x.name}`, 'high', `Token-2022 extension ${x.name}: ${x.why} [${E.rpcMint}].`, [E.rpcMint]);
  } else if (info) {
    if (String(info.mint_authority).toLowerCase() === 'yes') add('MINT_AUTHORITY_LIVE', 'critical', `CoinGecko reports a live mint authority (chain read unavailable) [${E.info}].`, [E.info]);
    if (String(info.freeze_authority).toLowerCase() === 'yes') add('FREEZE_AUTHORITY_LIVE', 'high', `CoinGecko reports a live freeze authority (chain read unavailable) [${E.info}].`, [E.info]);
  }
  for (const c of d.crosscheck?.checks || []) {
    if (c.status === 'disagree' && (c.severity === 'critical' || c.severity === 'high' || c.severity === 'medium')) add(`XCHECK_${c.check.toUpperCase().replace(/\W+/g, '_')}`, c.severity === 'critical' ? 'high' : c.severity, `Sources disagree on ${c.check.toLowerCase()}: CoinGecko "${c.coingecko}" vs chain "${c.chain}" [${c.evidence.join(', ')}].`, c.evidence);
  }
  if (info && ['true', 'yes'].includes(String(info.is_honeypot).toLowerCase())) add('HONEYPOT', 'critical', `Flagged as a honeypot by GeckoTerminal [${E.info}].`, [E.info]);

  // --- liquidity
  if (data?.liquidity_usd !== null && data?.liquidity_usd !== undefined) {
    if (data.liquidity_usd < 10_000) add('LIQ_VERY_THIN', 'high', `Total liquidity is only ${fmtUsd(data.liquidity_usd)} [${E.data}].`, [E.data]);
    else if (data.liquidity_usd < 50_000) add('LIQ_THIN', 'medium', `Total liquidity is ${fmtUsd(data.liquidity_usd)} [${E.data}], thin for any size.`, [E.data]);
  }
  if (derived?.volume_to_liquidity !== null && derived?.volume_to_liquidity !== undefined && derived.volume_to_liquidity > 50) add('VOLUME_CHURN', 'medium', `24h volume is ${derived.volume_to_liquidity}x liquidity [${E.derived}]: likely bot churn or wash trading; volume is not demand.`, [E.derived]);
  if (derived?.liquidity_to_fdv_pct !== null && derived?.liquidity_to_fdv_pct !== undefined && derived.liquidity_to_fdv_pct < 2) {
    if (est.established) add('LIQ_VS_FDV', 'info', `On-chain liquidity is ${fmtPct(derived.liquidity_to_fdv_pct, 2)} of FDV [${E.derived}]; normal for an established token that also trades on centralised exchanges [${E.coin}].`, [E.derived, E.coin]);
    else add('LIQ_VS_FDV', 'medium', `Liquidity is ${fmtPct(derived.liquidity_to_fdv_pct, 2)} of FDV [${E.derived}]: the valuation is mostly paper.`, [E.derived]);
  }

  // --- concentration. Raw top-10 counts exchanges, vesting locks, team multisigs and pool vaults, so for
  // established tokens it overstates risk. When holder labels are available, the rules run on UNLABELED
  // wallets (ordinary keypair wallets nobody has attributed); the raw figure is still shown.
  const HL = d.facts.holderLabels;
  const top10 = topHolders?.top10_pct ?? info?.holders_top10_pct ?? null;
  const top10Ev = topHolders?.top10_pct !== undefined && topHolders?.top10_pct !== null ? E.topHolders : E.info;
  if (HL && HL.sample_size >= 5) {
    const u10 = HL.unlabeled_top10_pct;
    const ev = [E.holderLabels, top10Ev];
    if (u10 > 50) add('CONC_HIGH', 'high', `The top 10 unlabeled wallets own ${fmtPct(u10)} of supply [${E.holderLabels}].`, ev);
    else if (u10 > 30) add('CONC_ELEVATED', 'medium', `The top 10 unlabeled wallets own ${fmtPct(u10)} of supply [${E.holderLabels}].`, ev);
    if (HL.unlabeled_top1_pct > 10) add('WHALE_WALLET', HL.unlabeled_top1_pct > 20 ? 'high' : 'medium', `One unlabeled wallet holds ${fmtPct(HL.unlabeled_top1_pct)} of supply [${E.holderLabels}].`, [E.holderLabels]);
    if (top10 !== null && HL.raw_top10_labeled_pct > 0) add('CONC_LABELED', 'info', `Raw top 10 is ${fmtPct(top10)} [${top10Ev}], but ${fmtPct(HL.raw_top10_labeled_pct)} of supply in the top 10 sits with labeled holders (exchanges, locks, multisigs, pools, program-controlled addresses) [${E.holderLabels}].`, ev);
    if (HL.program_controlled_pct >= 40) add('SUPPLY_OVERHANG', 'medium', `${fmtPct(HL.program_controlled_pct)} of supply sits in program-controlled addresses (PDAs) whose program could not be identified [${E.holderLabels}]: likely team/treasury/escrow custody that could be released. Check the unlock schedule.`, [E.holderLabels]);
    else if (HL.program_controlled_pct + HL.multisig_pct >= 20) add('CUSTODY', 'info', `${fmtPct(HL.program_controlled_pct + HL.multisig_pct)} of supply is in multisig or program-controlled custody [${E.holderLabels}] (team/treasury; check the unlock schedule).`, [E.holderLabels]);
  } else if (top10 !== null) {
    if (top10 > 50) add('CONC_HIGH', 'high', `Top 10 holders own ${fmtPct(top10)} of supply [${top10Ev}] (counts every wallet type: exchanges, treasuries, lockups).`, [top10Ev]);
    else if (top10 > 30) add('CONC_ELEVATED', 'medium', `Top 10 holders own ${fmtPct(top10)} of supply [${top10Ev}].`, [top10Ev]);
  } else if (derived?.rpc_top10_ex_pools_pct !== null && derived?.rpc_top10_ex_pools_pct !== undefined && derived.rpc_top10_ex_pools_pct > 50) {
    add('CONC_HIGH', 'high', `Largest non-pool token accounts hold ${fmtPct(derived.rpc_top10_ex_pools_pct)} of supply [${E.derived}].`, [E.derived]);
  }
  if (info?.developer_holding_pct !== null && info?.developer_holding_pct !== undefined) {
    if (info.developer_holding_pct > 20) add('DEV_HOLDING_HIGH', 'high', `Developer wallet holds ${fmtPct(info.developer_holding_pct)} of supply [${E.info}].`, [E.info]);
    else if (info.developer_holding_pct > 10) add('DEV_HOLDING', 'medium', `Developer wallet holds ${fmtPct(info.developer_holding_pct)} of supply [${E.info}].`, [E.info]);
  }
  if (info?.holders_count !== null && info?.holders_count !== undefined && info.holders_count < 100) add('FEW_HOLDERS', 'medium', `Only ${fmtCount(info.holders_count)} holders [${E.info}].`, [E.info]);

  // --- age / activity
  if (top?.pool_age_hours !== null && top?.pool_age_hours !== undefined && top.pool_age_hours < 24) add('NEW_POOL', 'medium', `Main pool is ${fmtAge(top.pool_age_hours)} old [${E.pools?.[0]}].`, [E.pools?.[0]]);
  if (top && top.sells_24h !== null && top.buys_24h !== null && top.buys_24h > 0 && top.sells_24h > 2 * top.buys_24h) add('SELL_PRESSURE', 'medium', `Sells outnumber buys ${fmtCount(top.sells_24h)} to ${fmtCount(top.buys_24h)} in 24h [${E.pools?.[0]}].`, [E.pools?.[0]]);
  if (ohlcv?.max_drawdown_window_pct !== undefined && ohlcv.max_drawdown_window_pct !== null && ohlcv.max_drawdown_window_pct > 50) add('DRAWDOWN', 'medium', `Max drawdown of ${fmtPct(ohlcv.max_drawdown_window_pct)} over the last ${fmtAge(ohlcv.window_hours)} [${E.ohlcv}].`, [E.ohlcv]);
  if (trades?.top_trader_volume_share_pct !== undefined && trades.top_trader_volume_share_pct !== null && trades.top_trader_volume_share_pct > 40) {
    // In a deep, long-lived pool the last 300 trades are minutes of router/market-maker flow, not one holder's intent.
    const deep = (top?.liquidity_usd ?? 0) >= 1_000_000;
    add('ONE_TRADER', est.established || deep ? 'info' : 'medium', `One wallet is ${fmtPct(trades.top_trader_volume_share_pct)} of recent trade volume [${E.trades}] (could be a market maker or bot; check the wallet).`, [E.trades]);
  }
  if (data?.last_trade_age_hours !== undefined && data.last_trade_age_hours !== null && data.last_trade_age_hours > 24) add('STALE', 'medium', `No trade for ${fmtAge(data.last_trade_age_hours)} [${E.data}].`, [E.data]);

  // --- metadata / reputation
  if (info?.gt_score !== null && info?.gt_score !== undefined && info.gt_score < 30) add('LOW_GT_SCORE', 'medium', `GT Score is ${info.gt_score} out of 100 [${E.info}].`, [E.info]);
  if (top?.community_sus_report) add('SUS_REPORTS', est.established && top.community_sus_report < 3 ? 'info' : 'medium', `${fmtCount(top.community_sus_report)} community suspicious-activity report(s) on the main pool [${E.pools?.[0]}].`, [E.pools?.[0]]);
  if (info && info.socials_count === 0) add('NO_SOCIALS', 'info', `No website or socials listed [${E.info}].`, [E.info]);
  if (d.resolution?.ambiguous) add('TICKER_AMBIGUOUS', 'medium', `${d.resolution.candidates.length} different Solana tokens trade as "${d.resolution.query}"; picked the deepest-liquidity one [${E.resolution}]. Check the mint address.`, [E.resolution]);

  // Regulated issuer-backed stablecoins keep live authorities by design: show them as context, not red flags.
  // Tokenized stocks/RWAs are issuer-controlled by design too; CoinGecko's own curated categories identify them.
  const issuerCat = (d.facts.coin?.categories || []).find((c) => ISSUER_CATEGORIES.has(c));
  const issuer = KNOWN_ISSUER_TOKENS[d.mint] ? `${KNOWN_ISSUER_TOKENS[d.mint].name} is an issuer-controlled stablecoin` : issuerCat ? `CoinGecko lists it under "${issuerCat}" [${E.coin}], an issuer-controlled asset class` : null;
  if (issuer) {
    for (const f of flags) {
      if (/^(MINT_AUTHORITY_LIVE|FREEZE_AUTHORITY_LIVE|T22_)/.test(f.code)) {
        f.severity = 'info';
        f.text += ` Expected: ${issuer}. The issuer can still mint, freeze or claw back.`;
        if (issuerCat) f.evidence.push(E.coin);
      }
    }
  }
  flags.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const c = (s) => flags.filter((f) => f.severity === s).length;
  const level = c('critical') ? 'HIGH' : c('high') >= 2 ? 'HIGH' : c('high') ? 'ELEVATED' : c('medium') >= 2 ? 'ELEVATED' : c('medium') ? 'MODERATE' : 'LOW';
  return { level, flags, established: est, issuer_controlled: issuer, counts: { critical: c('critical'), high: c('high'), medium: c('medium'), info: c('info') } };
}

/**
 * "Established token" signals, used only to calibrate market-structure rules (liquidity vs FDV, one big
 * trader in the trade sample, a stray community report). Never used to soften security rules
 * (authorities, honeypot, Token-2022 extensions, cross-check disagreements, unlabeled concentration).
 * All three must hold: CoinGecko market-cap rank <= 500, >= 50,000 holders, main pool >= 180 days old.
 * @param {import('../collect/dossier.js').Dossier} d
 */
export function establishedSignals(d) {
  const rank = d.facts.coin?.market_cap_rank ?? null;
  const holders = d.facts.info?.holders_count ?? null;
  const ageDays = d.facts.top?.pool_age_hours != null ? d.facts.top.pool_age_hours / 24 : null;
  const established = rank !== null && rank <= 500 && holders !== null && holders >= 50_000 && ageDays !== null && ageDays >= 180;
  return { established, market_cap_rank: rank, holders, main_pool_age_days: ageDays === null ? null : Math.round(ageDays) };
}

/** CoinGecko categories whose tokens are issuer-controlled by design (authorities are expected, not a rug signal). */
export const ISSUER_CATEGORIES = new Set(['Stablecoins', 'USD Stablecoin', 'EUR Stablecoin', 'Fiat-backed Stablecoin', 'Tokenized Stocks', 'Tokenized Assets', 'Tokenized Treasury Bills (T-Bills)', 'Tokenized Gold', 'Real World Assets (RWA)']);
