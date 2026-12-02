// @ts-check
// Cross-check CoinGecko/GeckoTerminal security & supply data against direct Solana RPC reads.
// Disagreements are surfaced (they usually mean stale indexer data or an authority change since indexing).

/**
 * @typedef {object} Check
 * @property {string} check
 * @property {string} coingecko   value as CoinGecko reports it
 * @property {string} chain       value read from Solana RPC
 * @property {'agree'|'disagree'|'n/a'|'info'} status
 * @property {'critical'|'high'|'medium'|'info'} severity
 * @property {string} note
 * @property {string[]} evidence
 */

/** CG reports authorities as status strings ("yes"/"no"/null). Normalise to true (present) / false / null. */
export function cgAuthorityPresent(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).toLowerCase().trim();
  if (['no', 'false', 'none', 'revoked', 'disabled', '0', ''].includes(s)) return false;
  if (['yes', 'true', 'enabled', 'present', '1'].includes(s)) return true;
  return s.length >= 32 ? true : null; // an address means present
}

/**
 * @param {{cgInfo?:any, cgData?:any, cgTopHolders?:any, rpcMint?:any, rpcLargest?:any, ids:Record<string,string|undefined>}} x
 * @returns {{checks:Check[], derived:Record<string,number|null>}}
 */
export function crossCheck({ cgInfo, cgData, cgTopHolders, rpcMint, rpcLargest, holders = [], liveBalances = [], ids }) {
  /** @type {Check[]} */
  const checks = [];
  const ev = (...k) => k.map((n) => ids[n]).filter(Boolean);
  const derived = { supply_gap_pct: null, top10_gap_pp: null, top1_gap_pp: null, dev_holding_gap_pp: null };

  for (const [label, cgKey, rpcKey, sevIfLive] of [
    ['Mint authority', 'mint_authority', 'mintAuthority', 'critical'],
    ['Freeze authority', 'freeze_authority', 'freezeAuthority', 'high'],
  ]) {
    const cg = cgInfo ? cgAuthorityPresent(cgInfo[cgKey]) : null;
    const chainKnown = !!rpcMint?.isMint;
    const chain = chainKnown ? rpcMint[rpcKey] !== null : null;
    const cgStr = cgInfo ? String(cgInfo[cgKey] ?? 'not reported') : 'unavailable';
    const chainStr = chainKnown ? (rpcMint[rpcKey] ? `live (${rpcMint[rpcKey]})` : 'revoked (null)') : 'unavailable';
    if (cg === null || chain === null) {
      checks.push({ check: label, coingecko: cgStr, chain: chainStr, status: 'n/a', severity: 'info', note: 'one side unavailable; chain value wins when present', evidence: ev('info', 'rpcMint') });
    } else if (cg === chain) {
      checks.push({ check: label, coingecko: cgStr, chain: chainStr, status: 'agree', severity: chain ? /** @type {any} */ (sevIfLive) : 'info', note: chain ? 'both sources say the authority is live' : 'both sources say revoked', evidence: ev('info', 'rpcMint') });
    } else {
      checks.push({
        check: label,
        coingecko: cgStr,
        chain: chainStr,
        status: 'disagree',
        severity: chain ? /** @type {any} */ (sevIfLive) : 'medium',
        note: chain ? 'CoinGecko reports revoked but the chain shows it LIVE right now (authority may have been re-enabled or indexer is stale)' : 'CoinGecko reports live but the chain shows revoked (indexer likely stale)',
        evidence: ev('info', 'rpcMint'),
      });
    }
  }

  // Supply
  if (cgData?.total_supply && rpcMint?.supply) {
    const gap = (Math.abs(cgData.total_supply - rpcMint.supply) / rpcMint.supply) * 100;
    derived.supply_gap_pct = Number(gap.toFixed(3));
    checks.push({ check: 'Total supply', coingecko: String(cgData.total_supply), chain: String(rpcMint.supply), status: gap <= 0.5 ? 'agree' : rpcMint.supply < cgData.total_supply ? 'info' : 'disagree', severity: gap <= 0.5 || rpcMint.supply < cgData.total_supply ? 'info' : 'high', note: gap <= 0.5 ? 'within 0.5%' : `differs by ${derived.supply_gap_pct}%: chain supply is ${rpcMint.supply < cgData.total_supply ? 'LOWER (tokens burned since indexing)' : 'HIGHER (tokens minted since indexing)'}`, evidence: ev('data', 'rpcMint') });
  }
  // Decimals
  if (cgData?.decimals !== null && cgData?.decimals !== undefined && rpcMint?.decimals !== null && rpcMint?.decimals !== undefined) {
    const ok = Number(cgData.decimals) === rpcMint.decimals;
    checks.push({ check: 'Decimals', coingecko: String(cgData.decimals), chain: String(rpcMint.decimals), status: ok ? 'agree' : 'disagree', severity: ok ? 'info' : 'medium', note: ok ? '' : 'decimals mismatch: wrong token or bad index', evidence: ev('data', 'rpcMint') });
  }
  // Concentration (different definitions -> informational unless the gap is large)
  const cgTop10 = cgTopHolders?.top10_pct ?? cgInfo?.holders_top10_pct ?? null;
  if (cgTop10 !== null && rpcLargest?.top10Pct !== null && rpcLargest?.top10Pct !== undefined) {
    const gap = Math.abs(cgTop10 - rpcLargest.top10Pct);
    derived.top10_gap_pp = Number(gap.toFixed(2));
    checks.push({
      check: 'Top-10 concentration',
      coingecko: `${cgTop10}%`,
      chain: `${rpcLargest.top10Pct.toFixed(2)}% (largest token accounts)`,
      status: gap <= 10 ? 'agree' : 'info',
      severity: 'info',
      note: gap <= 10 ? 'within 10 pp (definitions differ: wallets vs token accounts)' : `gap of ${derived.top10_gap_pp} pp: RPC counts token accounts incl. pool vaults; CoinGecko counts wallets`,
      evidence: ev(cgTopHolders ? 'topHolders' : 'info', 'rpcLargest'),
    });
  }
  if (cgTopHolders?.top1_pct !== null && cgTopHolders?.top1_pct !== undefined && rpcLargest?.top1Pct !== null && rpcLargest?.top1Pct !== undefined) {
    derived.top1_gap_pp = Number(Math.abs(cgTopHolders.top1_pct - rpcLargest.top1Pct).toFixed(2));
  }
  // Holder balances: CoinGecko top-holders snapshot vs the wallet's balance on-chain right now
  for (const b of liveBalances) {
    if (b.idx === null || b.pct === null) continue;
    const delta = b.pct - b.idx;
    if (Math.abs(delta) <= (b.dev ? 2 : 5)) continue;
    const who = b.dev ? 'Developer wallet balance' : `Top holder ${b.w.slice(0, 4)}…${b.w.slice(-4)} balance`;
    checks.push({
      check: who,
      coingecko: `${Number(b.idx.toFixed(2))}% of supply (top-holders index)`,
      chain: `${Number(b.pct.toFixed(2))}% of supply now`,
      status: 'disagree',
      severity: delta < 0 && b.dev ? 'high' : 'medium',
      note: delta < 0 ? `${b.dev ? 'The developer wallet' : 'This wallet'} has sold or moved about ${Number((-delta).toFixed(1))} pp of supply since CoinGecko indexed it` : `This wallet has accumulated about ${Number(delta.toFixed(1))} pp of supply since CoinGecko indexed it`,
      evidence: ev('topHolders', 'liveBalances'),
    });
  }
  // Developer holding: CoinGecko's developer_holding_pct vs what the developer wallet it names actually holds now
  const dev = cgInfo?.developer_address;
  if (dev && holders.length) {
    const h = holders.find((x) => x.address === dev);
    const cgPct = cgInfo.developer_holding_pct ?? null;
    if (h && cgPct !== null) {
      const gap = Math.abs((h.pct || 0) - cgPct);
      derived.dev_holding_gap_pp = Number(gap.toFixed(2));
      checks.push({
        check: 'Developer holding',
        coingecko: `${cgPct}% (developer ${dev.slice(0, 4)}…${dev.slice(-4)})`,
        chain: `${Number((h.pct || 0).toFixed(2))}% held by that wallet now`,
        status: gap <= 5 ? 'agree' : 'disagree',
        severity: gap <= 5 ? 'info' : (h.pct || 0) > 10 ? 'high' : 'medium',
        note: gap <= 5 ? "within 5 pp" : `The developer wallet CoinGecko names is a top holder with ${Number((h.pct || 0).toFixed(2))}% of supply, not ${cgPct}%`,
        evidence: ev('info', 'holderLabels'),
      });
    }
  }
  // Token-2022 extensions are only visible on-chain
  if (rpcMint?.isMint) {
    const risky = rpcMint.riskyExtensions || [];
    checks.push({
      check: 'Token program / extensions',
      coingecko: 'not reported',
      chain: `${rpcMint.program}${rpcMint.extensions?.length ? ' [' + rpcMint.extensions.map((e) => e.name).join(', ') + ']' : ''}`,
      status: 'info',
      severity: risky.length ? 'high' : 'info',
      note: risky.length ? risky.map((x) => `${x.name}: ${x.why}`).join('; ') : 'no risky Token-2022 extensions',
      evidence: ev('rpcMint'),
    });
  }
  return { checks, derived };
}
