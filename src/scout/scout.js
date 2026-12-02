// @ts-check
// New-pool scout: screens fresh Solana pools against explicit rules and writes a short brief with reasons.
// Stage 1 (cheap, one call): candidates from megafilter (Analyst; server-side filters) or /new_pools.
// Stage 2 (per survivor): GeckoTerminal token info (security, holders) + direct Solana mint read.
// Every number in the brief cites the ledger and the brief goes through the same verifier as memos.
import { Ledger } from '../evidence/ledger.js';
import { links } from '../evidence/links.js';
import { PlanRestrictedError } from '../sources/coingecko.js';
import { parseMintAccount, parseLargestAccounts } from '../sources/solana.js';
import { extractPool, extractTokenInfo, includedMap } from '../collect/extract.js';
import { cgAuthorityPresent } from '../analysis/crosscheck.js';
import { verifyMemo } from '../verify/verifier.js';
import { fmtUsd, fmtPct, fmtAge, fmtCount } from '../util/num.js';

export const DEFAULT_RULES = {
  maxAgeHours: 24,
  minLiquidityUsd: 10_000,
  minTx24h: 30,
  maxTop10Pct: 40,
  maxDevHoldingPct: 10,
  requireMintRevoked: true,
  requireFreezeRevoked: true,
  maxCandidatesDeepChecked: 12,
  excludeQuoteSymbols: [], // e.g. skip pools quoted in tokenized stocks
};

const SOL = 'So11111111111111111111111111111111111111112';
const STABLES = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);

/**
 * @param {{cg:any, rpc:any, rules?:Partial<typeof DEFAULT_RULES>, log?:(s:string)=>void, now?:number}} deps
 */
export async function runScout({ cg, rpc, rules: r0 = {}, log = () => {}, now = Date.now() }) {
  const rules = { ...DEFAULT_RULES, ...r0 };
  const ledger = new Ledger();
  const meta = (m) => ({ endpoint: m.endpoint, params: m.params, at: m.at, synthetic: m.synthetic, cached: m.cached });
  let source = 'megafilter';
  let res;
  try {
    res = await cg.megafilter({ sort: 'pool_created_at_desc', pool_created_hour_max: rules.maxAgeHours, reserve_in_usd_min: rules.minLiquidityUsd, tx_count_min: rules.minTx24h, tx_count_duration: '24h' });
  } catch (e) {
    if (!(e instanceof PlanRestrictedError)) log(`megafilter failed (${e.message}); falling back to new_pools`);
    source = 'new_pools';
    res = await cg.newPools(1);
  }
  const inc = includedMap(res.data);
  const pools = (res.data?.data || []).map((p) => {
    const f = extractPool(p, null, now);
    const base = inc.get(p.relationships?.base_token?.data?.id) || {};
    const quote = inc.get(p.relationships?.quote_token?.data?.id) || {};
    return { ...f, base_symbol: base.symbol || null, base_name: base.name || null, quote_symbol: quote.symbol || null };
  });
  const listEntry = ledger.add({ source: 'geckoterminal', ...meta(res.meta), title: source === 'megafilter' ? 'Megafilter: newest Solana pools matching server-side rules' : 'Newest Solana pools', fields: { pools_returned: pools.length, rule_max_age_hours: rules.maxAgeHours, rule_min_liquidity_usd: rules.minLiquidityUsd, rule_min_tx_24h: rules.minTx24h, rule_max_top10_pct: rules.maxTop10Pct, rule_max_dev_holding_pct: rules.maxDevHoldingPct } });

  /** @type {{pool:any, token:string, reasons:string[], stage:string, ev:string[]}[]} */
  const dropped = [];
  const survivors = [];
  for (const p of pools) {
    // pick the non-SOL/non-stable side as "the token"
    const token = p.base_token && p.base_token !== SOL && !STABLES.has(p.base_token) ? p.base_token : p.quote_token;
    const reasons = [];
    if (p.pool_age_hours !== null && p.pool_age_hours > rules.maxAgeHours) reasons.push(`older than ${rules.maxAgeHours} hours`);
    if ((p.liquidity_usd ?? 0) < rules.minLiquidityUsd) reasons.push(`liquidity below ${fmtUsd(rules.minLiquidityUsd)}`);
    const tx = (p.buys_24h ?? 0) + (p.sells_24h ?? 0);
    if (tx < rules.minTx24h) reasons.push(`fewer than ${rules.minTx24h} trades in 24h`);
    if (rules.excludeQuoteSymbols.includes(p.quote_symbol)) reasons.push(`quote token ${p.quote_symbol} excluded`);
    if (reasons.length) dropped.push({ pool: p, token, reasons, stage: 'pool stats', ev: [listEntry.id] });
    else survivors.push({ pool: p, token });
  }
  const deep = survivors.slice(0, rules.maxCandidatesDeepChecked);
  const unchecked = survivors.slice(rules.maxCandidatesDeepChecked);
  log(`scout: ${pools.length} pools, ${survivors.length} pass stage 1, deep-checking ${deep.length}`);

  const checked = await Promise.all(
    deep.map(async ({ pool, token }) => {
      const [infoR, mintR, largestR] = await Promise.all([cg.tokenInfo(token).catch((e) => ({ error: e })), rpc.getMint(token).catch((e) => ({ error: e })), rpc.getLargestAccounts(token).catch((e) => ({ error: e }))]);
      // fresh tokens are often not yet in CoinGecko's holder index: read concentration from chain instead
      let ownersR = null;
      const la = largestR?.result?.value || [];
      if (la.length) ownersR = await rpc.getMultipleAccounts(la.slice(0, 10).map((a) => a.address)).catch(() => null);
      return { pool, token, infoR, mintR, largestR, ownersR };
    }),
  );
  const passed = [];
  for (const { pool, token, infoR, mintR, largestR, ownersR } of checked) {
    const poolE = ledger.add({ source: 'geckoterminal', ...meta(res.meta), title: `Pool ${pool.pool_name}`, fields: pool, links: [links.gtPool(pool.pool_address)] });
    const ev = [poolE.id];
    const reasons = [];
    let info = null;
    if (!infoR.error) {
      info = extractTokenInfo(infoR.data);
      ev.push(ledger.add({ source: 'geckoterminal', ...meta(infoR.meta), title: `Token info ${info.symbol || token}`, fields: info, links: [links.gtToken(token)] }).id);
    }
    let mint = null;
    if (!mintR.error) {
      mint = parseMintAccount(mintR.result);
      ev.push(ledger.add({ source: 'solana-rpc', endpoint: 'RPC getAccountInfo (jsonParsed)', params: { account: token }, at: mintR.meta.at, synthetic: mintR.meta.synthetic, title: `Mint account ${info?.symbol || token}`, fields: { program: mint.program, mint_authority: mint.mintAuthority ?? 'none', freeze_authority: mint.freezeAuthority ?? 'none', risky_extensions: mint.riskyExtensions.map((x) => x.name) }, links: [links.solscanToken(token)] }).id);
    }
    let chainTop10 = null;
    if (largestR && !largestR.error && mint?.supply) {
      const la = largestR.result?.value || [];
      const owners = (ownersR?.result?.value || []).map((v) => v?.data?.parsed?.info?.owner || null);
      const conc = parseLargestAccounts(largestR.result, mint.supply);
      // exclude vaults owned by this pool (or the bonding curve) so the pool itself is not counted as a whale
      const ex = conc.accounts.map((a, i) => ({ ...a, owner: owners[i] || null })).filter((a) => a.owner !== pool.pool_address).slice(0, 10);
      chainTop10 = Number(ex.reduce((s2, a) => s2 + (a.pct || 0), 0).toFixed(2));
      ev.push(ledger.add({ source: 'solana-rpc', endpoint: 'RPC getTokenLargestAccounts + getMultipleAccounts', params: { mint: token }, at: largestR.meta.at, synthetic: largestR.meta.synthetic, title: `Largest accounts ${info?.symbol || token}`, fields: { accounts_returned: la.length, rpc_top10_ex_pool_pct: chainTop10, top1_owner: ex[0]?.owner || null }, links: [links.solscanHolders(token)] }).id);
    }
    const mintLive = mint?.isMint ? !!mint.mintAuthority : info ? cgAuthorityPresent(info.mint_authority) : null;
    const freezeLive = mint?.isMint ? !!mint.freezeAuthority : info ? cgAuthorityPresent(info.freeze_authority) : null;
    if (rules.requireMintRevoked && mintLive !== false) reasons.push(mintLive ? 'mint authority live' : 'mint authority unknown');
    if (rules.requireFreezeRevoked && freezeLive !== false) reasons.push(freezeLive ? 'freeze authority live' : 'freeze authority unknown');
    if (mint?.riskyExtensions?.length) reasons.push(`risky Token-2022 extension (${mint.riskyExtensions.map((x) => x.name).join(', ')})`);
    const top10 = info?.holders_top10_pct ?? chainTop10;
    if (top10 !== null && top10 !== undefined && top10 > rules.maxTop10Pct) reasons.push(`top 10 ${info?.holders_top10_pct != null ? 'holders' : 'non-pool accounts'} hold ${fmtPct(top10)}`);
    if (top10 === null || top10 === undefined) reasons.push('holder concentration unknown');
    if (info?.developer_holding_pct !== null && info?.developer_holding_pct !== undefined && info.developer_holding_pct > rules.maxDevHoldingPct) reasons.push(`developer holds ${fmtPct(info.developer_holding_pct)}`);
    if (info && ['true', 'yes'].includes(String(info.is_honeypot).toLowerCase())) reasons.push('honeypot flag');
    const item = { pool, token, info, mint, chainTop10, reasons, ev, stage: 'security' };
    if (reasons.length) dropped.push(item);
    else passed.push(item);
  }
  passed.sort((a, b) => (b.info?.gt_score ?? 0) - (a.info?.gt_score ?? 0) || (b.pool.liquidity_usd ?? 0) - (a.pool.liquidity_usd ?? 0));

  // ---- tallies first, so every count in the brief can cite them
  const stage1 = dropped.filter((d) => d.stage === 'pool stats').length;
  const T = ledger.add({ source: 'derived', endpoint: 'derived (scout counts)', params: {}, title: 'Scout tallies', fields: { pools_screened: pools.length, passed: passed.length, failed_pool_stats: stage1, deep_checked: deep.length, not_deep_checked: unchecked.length }, inputs: [listEntry.id], synthetic: ledger.anySynthetic }).id;

  // ---- brief (deterministic text, then verified)
  const L = [];
  L.push(`Solana new-pool scout: ${passed.length} of ${pools.length} fresh pools pass [${T}]`);
  L.push(`Rules: pool younger than ${fmtAge(rules.maxAgeHours)}, liquidity of at least ${fmtUsd(rules.minLiquidityUsd)}, at least ${rules.minTx24h} trades in 24h, mint and freeze authority revoked on-chain, top 10 holders at most ${fmtPct(rules.maxTop10Pct)} [${listEntry.id}].`);
  L.push(`Source: ${source === 'megafilter' ? 'CoinGecko megafilter (server-side filters)' : 'CoinGecko new pools feed'}.`);
  L.push('');
  if (passed.length) {
    L.push('Passed');
    for (const x of passed.slice(0, 8)) {
      const p = x.pool;
      const infoId = x.ev.find((id) => ledger.get(id)?.title.startsWith('Token info'));
      const rpcId = x.ev.find((id) => ledger.get(id)?.title.startsWith('Mint account'));
      const laId = x.ev.find((id) => ledger.get(id)?.title.startsWith('Largest accounts'));
      const sym = x.info?.symbol || p.base_symbol || '?';
      L.push(`- ${sym} (${p.pool_name}, ${p.dex}): liquidity ${fmtUsd(p.liquidity_usd)}, age ${fmtAge(p.pool_age_hours)}, ${fmtCount(p.buys_24h ?? 0)} buys / ${fmtCount(p.sells_24h ?? 0)} sells [${x.ev[0]}]` + (x.info?.holders_top10_pct != null && infoId ? `; top 10 holders ${fmtPct(x.info.holders_top10_pct)} [${infoId}]` : x.chainTop10 !== null && laId ? `; top 10 non-pool accounts ${fmtPct(x.chainTop10)} on-chain [${laId}]` : '') + (x.info?.gt_score != null && infoId ? `; GT Score ${x.info.gt_score} [${infoId}]` : '') + (rpcId ? `; authorities revoked on-chain [${rpcId}]` : '') + `. Mint ${x.token}`);
    }
  } else L.push('Nothing passed this run. That is a valid answer.');
  const symCount = new Map();
  for (const p of pools) if (p.base_symbol) symCount.set(p.base_symbol, (symCount.get(p.base_symbol) || 0) + 1);
  const clones = [...symCount.entries()].filter(([, n]) => n > 1);
  if (clones.length) L.push(`Copycat warning: ${clones.map(([sym]) => sym).join(', ')} each appear on several new pools with different mints; always check the mint address.`);
  L.push('');
  L.push('Dropped (a pool can fail several rules)');
  for (const x of dropped.filter((d) => d.stage === 'security').slice(0, 6)) L.push(`- ${x.info?.symbol || x.pool.base_symbol || '?'}: ${x.reasons.join('; ')} [${x.ev.join(', ')}]`);
  if (stage1) L.push(`- ${stage1} more failed the pool-stat rules (age, liquidity or activity) [${T}]`);
  if (unchecked.length) L.push(`- ${unchecked.length} passed the pool-stat rules but were not deep-checked (cap) [${T}]`);
  const brief = L.join('\n');
  const verification = verifyMemo(brief, ledger);
  return { source, rules, ledger, pools, passed, dropped, unchecked, brief, verification, at: new Date(now).toISOString() };
}
