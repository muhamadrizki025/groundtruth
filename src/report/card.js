// @ts-check
// Risk card: the deterministic first answer, sent as soon as the evidence is collected and before the
// LLM memo. No model involved: risk level and flags come from the rules in analysis/risk.js, figures
// from the ledger, each with its [E#], and the card itself goes through the same verifier as the memo.
import { fmtUsd, fmtPct, fmtCount } from '../util/num.js';
import { verifyMemo } from '../verify/verifier.js';

/** @param {import('../collect/dossier.js').Dossier} d @returns {string} plain text card with [E#] citations */
export function riskCardText(d) {
  const { data, info, rpcMint, topHolders, holderLabels: HL } = d.facts;
  const E = d.ev;
  const L = [];
  L.push(`${d.symbol || '?'}${d.name ? ` (${d.name})` : ''}: risk ${d.risk.level}`);
  L.push(`Mint: ${d.mint}`);
  if (data) {
    const parts = [];
    if (data.price_usd !== null && data.price_usd !== undefined) parts.push(`price ${fmtUsd(data.price_usd)}`);
    if (data.liquidity_usd !== null && data.liquidity_usd !== undefined) parts.push(`liquidity ${fmtUsd(data.liquidity_usd)}`);
    if (data.fdv_usd !== null && data.fdv_usd !== undefined) parts.push(`FDV ${fmtUsd(data.fdv_usd)}`);
    if (parts.length) L.push(`- ${parts.join(', ')} [${E.data}]`);
  }
  if (rpcMint?.isMint) {
    L.push(`- On-chain: mint authority ${rpcMint.mintAuthority ? 'LIVE' : 'revoked'}, freeze authority ${rpcMint.freezeAuthority ? 'LIVE' : 'revoked'}${rpcMint.riskyExtensions.length ? `, risky Token-2022 extensions: ${rpcMint.riskyExtensions.map((x) => x.name).join(', ')}` : ''} [${E.rpcMint}]`);
  } else if (info) {
    L.push(`- Chain read unavailable; CoinGecko reports mint authority ${info.mint_authority ?? 'n/a'}, freeze authority ${info.freeze_authority ?? 'n/a'} [${E.info}]`);
  }
  if (HL) L.push(`- Top 10 unlabeled wallets hold ${fmtPct(HL.unlabeled_top10_pct)} (${fmtCount(HL.labeled_in_sample)} of the ${fmtCount(HL.sample_size)} largest holders are labeled) [${E.holderLabels}]`);
  else if (topHolders?.top1_pct !== null && topHolders?.top1_pct !== undefined) L.push(`- Largest wallet holds ${fmtPct(topHolders.top1_pct)} of supply [${E.topHolders}]`);
  for (const b of d.facts.liveBalances || []) if (b.dev && b.pct !== null) L.push(`- Developer wallet holds ${fmtPct(b.pct, 2)} of supply on-chain right now [${E.liveBalances}]`);
  const checks = d.crosscheck?.checks || [];
  if (checks.length && E.crosscheck) {
    const dis = checks.filter((c) => c.status === 'disagree');
    L.push(dis.length ? `- CoinGecko vs chain DISAGREE on: ${dis.map((c) => c.check).join(', ')} [${E.crosscheck}]` : `- CoinGecko and chain agree on all ${fmtCount(checks.filter((c) => c.status === 'agree').length)} cross-checks [${E.crosscheck}]`);
  }
  const flags = d.risk.flags.filter((f) => f.severity !== 'info').slice(0, 5);
  L.push(flags.length ? 'Flags:' : 'Flags: none triggered by the rules.');
  for (const f of flags) L.push(`- ${f.severity.toUpperCase()}: ${f.text}`);
  if (d.risk.flags.filter((f) => f.severity !== 'info').length > flags.length) L.push('- more flags in the full memo and report');
  // one line per source that could not answer (per-wallet / per-signature reads grouped by method)
  const gaps = [...new Set([...d.errors.map((e) => e.step), ...d.skipped.map((s) => s.step)].map((g) => g.replace(/\s*\([^)]*\)\s*$/, '')))];
  if (gaps.length) L.push(`Unavailable this run: ${gaps.join('; ')}`);
  return L.join('\n');
}

/** Card text + its verification (same verifier, same rules as the memo). */
export function riskCard(d) {
  const text = riskCardText(d);
  const verification = verifyMemo(text, d.ledger, { mode: 'strip' });
  return { text, verification };
}
