// @ts-check
// Watchlist: periodically re-reads a token (3 calls: GT token info, GT token data, Solana mint account)
// and alerts on risk changes versus the previous snapshot:
//   - mint authority re-enabled / freeze authority enabled (chain read)
//   - liquidity drop >= WATCH_LIQ_DROP_PCT
//   - top-10 holder concentration jump >= WATCH_TOP10_JUMP_PP percentage points
//   - new risky Token-2022 extension, honeypot flag
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Ledger } from '../evidence/ledger.js';
import { links } from '../evidence/links.js';
import { parseMintAccount } from '../sources/solana.js';
import { extractTokenInfo, extractTokenData } from '../collect/extract.js';
import { verifyMemo } from '../verify/verifier.js';
import { fmtUsd, fmtPct } from '../util/num.js';

/** @typedef {{at:string, symbol:string|null, mintAuthority:string|null, freezeAuthority:string|null, riskyExtensions:string[], liquidityUsd:number|null, top10Pct:number|null, holders:number|null, honeypot:string|null, priceUsd:number|null}} Snapshot */

/** @returns {Promise<{snap:Snapshot, ledger:Ledger, ev:Record<string,string>}>} */
export async function takeSnapshot(mint, { cg, rpc }) {
  const ledger = new Ledger();
  const ev = {};
  const meta = (m) => ({ endpoint: m.endpoint, params: m.params, at: m.at, synthetic: m.synthetic, cached: m.cached });
  const [infoR, dataR, mintR] = await Promise.all([cg.tokenInfo(mint).catch(() => null), cg.tokenData(mint).catch(() => null), rpc.getMint(mint).catch(() => null)]);
  const info = infoR ? extractTokenInfo(infoR.data) : null;
  const data = dataR ? extractTokenData(dataR.data) : null;
  const m = mintR ? parseMintAccount(mintR.result) : null;
  if (info) ev.info = ledger.add({ source: 'geckoterminal', ...meta(infoR.meta), title: 'Token info', fields: { symbol: info.symbol, holders_top10_pct: info.holders_top10_pct, holders_count: info.holders_count, is_honeypot: info.is_honeypot }, links: [links.gtToken(mint)] }).id;
  if (data) ev.data = ledger.add({ source: 'geckoterminal', ...meta(dataR.meta), title: 'Token market data', fields: { liquidity_usd: data.liquidity_usd, price_usd: data.price_usd }, links: [links.gtToken(mint)] }).id;
  if (m?.isMint) ev.rpcMint = ledger.add({ source: 'solana-rpc', endpoint: 'RPC getAccountInfo (jsonParsed)', params: { account: mint }, at: mintR.meta.at, synthetic: mintR.meta.synthetic, title: 'Mint account', fields: { mint_authority: m.mintAuthority ?? 'none', freeze_authority: m.freezeAuthority ?? 'none', risky_extensions: m.riskyExtensions.map((x) => x.name) }, links: [links.solscanToken(mint)] }).id;
  return {
    snap: {
      at: new Date().toISOString(),
      symbol: info?.symbol || data?.symbol || null,
      mintAuthority: m?.isMint ? m.mintAuthority : null,
      freezeAuthority: m?.isMint ? m.freezeAuthority : null,
      riskyExtensions: m?.isMint ? m.riskyExtensions.map((x) => x.name) : [],
      liquidityUsd: data?.liquidity_usd ?? null,
      top10Pct: info?.holders_top10_pct ?? null,
      holders: info?.holders_count ?? null,
      honeypot: info?.is_honeypot ?? null,
      priceUsd: data?.price_usd ?? null,
    },
    ledger,
    ev,
  };
}

/**
 * Compare snapshots. Previous values are recorded in the ledger as a "previous snapshot" entry so that
 * every number in an alert is verifiable.
 * @param {Snapshot} prev @param {{snap:Snapshot, ledger:Ledger, ev:Record<string,string>}} cur
 */
export function diffSnapshots(prev, cur, { liqDropPct = 30, top10JumpPp = 10 } = {}) {
  const s = cur.snap;
  const L = cur.ledger;
  const alerts = [];
  const prevE = L.add({ source: 'derived', endpoint: 'previous watch snapshot (local store)', params: {}, at: prev.at, title: 'Previous snapshot', fields: { liquidity_usd: prev.liquidityUsd, holders_top10_pct: prev.top10Pct, mint_authority: prev.mintAuthority ?? 'none', freeze_authority: prev.freezeAuthority ?? 'none' } }).id;
  const ch = {};
  if (prev.liquidityUsd && s.liquidityUsd !== null) ch.liquidity_change_pct = Number((((s.liquidityUsd - prev.liquidityUsd) / prev.liquidityUsd) * 100).toFixed(2));
  if (prev.top10Pct !== null && s.top10Pct !== null) ch.top10_change_pp = Number((s.top10Pct - prev.top10Pct).toFixed(2));
  const chE = Object.keys(ch).length ? L.add({ source: 'derived', endpoint: 'derived (snapshot diff)', params: {}, title: 'Change since previous snapshot', fields: ch, inputs: [prevE, cur.ev.data, cur.ev.info].filter(Boolean) }).id : null;

  if (!prev.mintAuthority && s.mintAuthority) alerts.push({ code: 'MINT_AUTHORITY_ENABLED', severity: 'critical', text: `Mint authority is now LIVE on-chain (was revoked) [${cur.ev.rpcMint}, ${prevE}]. New supply can be minted.` });
  if (!prev.freezeAuthority && s.freezeAuthority) alerts.push({ code: 'FREEZE_AUTHORITY_ENABLED', severity: 'high', text: `Freeze authority is now LIVE on-chain (was revoked) [${cur.ev.rpcMint}, ${prevE}].` });
  const newExt = s.riskyExtensions.filter((x) => !prev.riskyExtensions.includes(x));
  if (newExt.length) alerts.push({ code: 'NEW_RISKY_EXTENSION', severity: 'high', text: `New risky Token-2022 extension(s): ${newExt.join(', ')} [${cur.ev.rpcMint}].` });
  if (ch.liquidity_change_pct !== undefined && ch.liquidity_change_pct <= -liqDropPct) alerts.push({ code: 'LIQUIDITY_DROP', severity: 'high', text: `Liquidity fell ${fmtPct(Math.abs(ch.liquidity_change_pct))} [${chE}], from ${fmtUsd(prev.liquidityUsd)} [${prevE}] to ${fmtUsd(s.liquidityUsd)} [${cur.ev.data}].` });
  if (ch.top10_change_pp !== undefined && ch.top10_change_pp >= top10JumpPp) alerts.push({ code: 'CONCENTRATION_JUMP', severity: 'medium', text: `Top-10 holder share rose ${ch.top10_change_pp} pp [${chE}], from ${fmtPct(prev.top10Pct)} [${prevE}] to ${fmtPct(s.top10Pct)} [${cur.ev.info}].` });
  if (String(prev.honeypot) !== 'true' && ['true', 'yes'].includes(String(s.honeypot).toLowerCase())) alerts.push({ code: 'HONEYPOT', severity: 'critical', text: `Now flagged as a honeypot by GeckoTerminal [${cur.ev.info}].` });
  const text = alerts.map((a) => `${a.severity.toUpperCase()}: ${a.text}`).join('\n');
  const verification = verifyMemo(text, L);
  return { alerts, verification, text: verification.clean };
}

/** Tiny JSON-file store: { items: { [mint]: { chats: string[], last: Snapshot, addedAt } } } */
export class WatchStore {
  constructor(dir) {
    this.file = join(dir, 'watch.json');
    mkdirSync(dir, { recursive: true });
    this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { items: {} };
  }
  save() {
    writeFileSync(this.file, JSON.stringify(this.state, null, 1));
  }
  add(mint, chat, snap) {
    const it = this.state.items[mint] || { chats: [], last: snap, addedAt: new Date().toISOString() };
    if (!it.chats.includes(String(chat))) it.chats.push(String(chat));
    it.last = it.last || snap;
    this.state.items[mint] = it;
    this.save();
  }
  remove(mint, chat) {
    const it = this.state.items[mint];
    if (!it) return false;
    it.chats = it.chats.filter((c) => c !== String(chat));
    if (!it.chats.length) delete this.state.items[mint];
    this.save();
    return true;
  }
  list(chat) {
    return Object.entries(this.state.items).filter(([, v]) => !chat || v.chats.includes(String(chat))).map(([mint, v]) => ({ mint, ...v }));
  }
}

/** One pass over the watchlist. Returns alerts per mint and updates stored snapshots. */
export async function checkWatchlist(store, { cg, rpc, thresholds, log = () => {} }) {
  const out = [];
  for (const it of store.list()) {
    try {
      const cur = await takeSnapshot(it.mint, { cg, rpc });
      const d = diffSnapshots(it.last, cur, thresholds);
      store.state.items[it.mint].last = cur.snap;
      if (d.alerts.length) out.push({ mint: it.mint, symbol: cur.snap.symbol, chats: it.chats, ...d, ledger: cur.ledger });
    } catch (e) {
      log(`watch ${it.mint}: ${e?.message || e}`);
    }
  }
  store.save();
  return out;
}
