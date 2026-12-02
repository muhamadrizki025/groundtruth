// @ts-check
// Wallet audit: read every SPL / Token-2022 token a wallet holds straight from Solana
// (getTokenAccountsByOwner), price them with CoinGecko's on-chain price endpoint, run the full
// due-diligence dossier on the largest positions, and rank them by risk.
// The wallet memo is verified like a token memo: every number cites the wallet ledger.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ledger } from '../evidence/ledger.js';
import { links, ATTRIBUTION } from '../evidence/links.js';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM, parseMintAccount, isSolanaAddress } from '../sources/solana.js';
import { buildDossier } from '../collect/dossier.js';
import { verifyMemo } from '../verify/verifier.js';
import { renderHtml, renderJson } from '../report/html.js';
import { writeMemo } from '../agent/agent.js';
import { fmtUsd, fmtPct, fmtCount } from '../util/num.js';
import { SYSTEM_PROGRAM, KNOWN_ISSUER_TOKENS } from '../labels/known.js';

const LEVEL_RANK = { HIGH: 0, ELEVATED: 1, MODERATE: 2, LOW: 3, UNKNOWN: 4 };
const WSOL = 'So11111111111111111111111111111111111111112';

/**
 * Is this address a token mint, a wallet, or something else?
 * @returns {Promise<'mint'|'wallet'|'other'>}
 */
export async function classifyInput(address, rpc) {
  if (!isSolanaAddress(address)) return 'other';
  const r = await rpc.getMint(address);
  const v = r.result?.value;
  if (!v) return 'wallet'; // an empty account can still own token accounts
  if (parseMintAccount(r.result).isMint) return 'mint';
  if (v.owner === SYSTEM_PROGRAM) return 'wallet';
  return 'other';
}

/** Aggregate jsonParsed token accounts by mint (non-zero balances only). */
export function holdingsFromAccounts(results) {
  const by = new Map();
  for (const { program, value } of results) {
    for (const a of value || []) {
      const info = a.account?.data?.parsed?.info;
      if (!info?.mint) continue;
      const ui = Number(info.tokenAmount?.uiAmountString ?? info.tokenAmount?.uiAmount ?? 0);
      if (!(ui > 0)) continue;
      const cur = by.get(info.mint) || { mint: info.mint, amount: 0, accounts: 0, program, decimals: info.tokenAmount?.decimals ?? null };
      cur.amount += ui;
      cur.accounts += 1;
      by.set(info.mint, cur);
    }
  }
  return [...by.values()];
}

/**
 * @param {string} wallet
 * @param {{cg:any, rpc:any, log?:(s:string)=>void, now?:number, maxTokens?:number, minUsd?:number, concurrency?:number, outDir?:string|null}} o
 */
export async function auditWallet(wallet, { cg, rpc, log = () => {}, now = Date.now(), maxTokens = 8, minUsd = 1, concurrency = 3, outDir = null }) {
  const ledger = new Ledger();
  const errors = [];
  // 1. token accounts, both token programs
  const progs = [TOKEN_PROGRAM, TOKEN_2022_PROGRAM];
  const resps = await Promise.all(progs.map((p) => rpc.getTokenAccountsByOwner(wallet, p).catch((e) => (errors.push({ step: `getTokenAccountsByOwner ${p.slice(0, 6)}`, message: String(e.message || e) }), null))));
  const holdings = holdingsFromAccounts(resps.map((r, i) => ({ program: i ? 'token-2022' : 'spl-token', value: r?.result?.value || [] })));
  const at = resps.find(Boolean)?.meta?.at;
  const synthetic = resps.some((r) => r?.meta?.synthetic);
  if (cg.cfg?.fixtures && !synthetic && at && Number.isFinite(Date.parse(at))) now = Date.parse(at); // replay: as of recording
  const eAccounts = ledger.add({
    source: 'solana-rpc', endpoint: 'RPC getTokenAccountsByOwner (spl-token + token-2022)', params: { wallet }, at, synthetic,
    title: 'Token accounts held by the wallet (read from Solana)',
    fields: { token_accounts: resps.reduce((s, r) => s + (r?.result?.value?.length || 0), 0), tokens_held: holdings.length, token2022_tokens: holdings.filter((h) => h.program === 'token-2022').length },
    links: [links.solscanAccount(wallet)],
  }).id;

  // 2. prices (CoinGecko on-chain simple price, batches of 30)
  const prices = new Map();
  let priceMeta = null;
  for (let i = 0; i < holdings.length; i += 30) {
    const batch = holdings.slice(i, i + 30).map((h) => h.mint);
    try {
      const r = await cg.onchainPrice(batch);
      priceMeta = r.meta;
      const a = r.data?.data?.attributes || {};
      for (const m of batch) {
        const p = a.token_prices?.[m];
        if (p !== undefined && p !== null) prices.set(m, { price: Number(p), liquidity: a.total_reserve_in_usd?.[m] != null ? Number(a.total_reserve_in_usd[m]) : null });
      }
    } catch (e) {
      errors.push({ step: 'onchain token price', message: String(/** @type {any} */ (e)?.message || e) });
    }
  }
  for (const h of holdings) {
    const p = prices.get(h.mint);
    h.price_usd = p ? p.price : null;
    h.value_usd = p ? h.amount * p.price : null;
  }
  const priced = holdings.filter((h) => h.value_usd !== null).sort((a, b) => b.value_usd - a.value_usd);
  const unpriced = holdings.filter((h) => h.value_usd === null);
  const totalUsd = priced.reduce((s, h) => s + h.value_usd, 0);

  // 3. deep-check the largest positions (+ up to 2 unpriced tokens: unknown tokens are the risky ones)
  const targets = [...priced.filter((h) => h.value_usd >= minUsd && h.mint !== WSOL).slice(0, maxTokens), ...unpriced.slice(0, 2)];
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const h = targets[next++];
      log(`wallet: checking ${h.mint}`);
      try {
        // a wallet audit runs several dossiers at once against the same rate limits: looser budgets
        const d = await buildDossier(h.mint, { cg, rpc, now, replay: !!cg.cfg?.fixtures, budgets: { rpcMs: 30_000, pdaMs: 10_000 } });
        let files = null;
        if (outDir) {
          const m = await writeMemo(d, { cg, llm: null });
          const r = { dossier: d, ...m, generatedAt: new Date(now).toISOString(), mode: synthetic || priceMeta?.synthetic ? 'FIXTURES' : 'live', llmFailures: [] };
          mkdirSync(outDir, { recursive: true });
          const base = `${(d.symbol || 'token').replace(/[^A-Za-z0-9_-]/g, '')}-${d.mint.slice(0, 8)}`;
          files = { html: join(outDir, `${base}.html`), json: join(outDir, `${base}.json`) };
          writeFileSync(files.html, renderHtml(r));
          writeFileSync(files.json, JSON.stringify(renderJson(r), null, 1));
        }
        results.push({ h, d, files });
      } catch (e) {
        results.push({ h, d: null, error: String(/** @type {any} */ (e)?.message || e).slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));

  // 4. one ledger entry per checked token (so every number in the wallet memo verifies)
  const rows = results.map(({ h, d, files, error }) => {
    const level = d?.risk?.level || 'UNKNOWN';
    const red = d ? d.risk.flags.filter((f) => f.severity !== 'info') : [];
    const fields = {
      mint: h.mint, symbol: d?.symbol || null, amount: Number(h.amount.toPrecision(8)), price_usd: h.price_usd, value_usd: h.value_usd === null ? null : Number(h.value_usd.toFixed(2)),
      position_pct: h.value_usd !== null && totalUsd ? Number(((h.value_usd / totalUsd) * 100).toFixed(3)) : null,
      risk_level: level, red_flags: red.length, critical_flags: red.filter((f) => f.severity === 'critical').length, flag_codes: red.map((f) => f.code),
    };
    const id = ledger.add({ source: 'derived', endpoint: 'wallet position + due-diligence dossier', params: { mint: h.mint }, title: `Position: ${d?.symbol || h.mint.slice(0, 6)}`, fields, inputs: [eAccounts], synthetic: synthetic || !!d?.ledger?.anySynthetic, links: [links.gtToken(h.mint), links.solscanToken(h.mint)], note: error ? `dossier failed: ${error}` : undefined }).id;
    return { id, h, d, files, level, red, fields, error };
  });
  rows.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || (b.h.value_usd ?? -1) - (a.h.value_usd ?? -1));
  const atRisk = rows.filter((r) => r.level === 'HIGH' || r.level === 'ELEVATED');
  const atRiskUsd = atRisk.reduce((s, r) => s + (r.h.value_usd || 0), 0);
  const eSummary = ledger.add({
    source: 'derived', endpoint: 'wallet summary (CoinGecko on-chain prices x balances)', params: { wallet }, at: priceMeta?.at, synthetic: synthetic || !!priceMeta?.synthetic,
    title: 'Wallet value and risk exposure',
    fields: {
      priced_tokens: priced.length, unpriced_tokens: unpriced.length, checked_tokens: rows.length,
      total_value_usd: Number(totalUsd.toFixed(2)), at_risk_value_usd: Number(atRiskUsd.toFixed(2)), at_risk_value_pct: totalUsd ? Number(((atRiskUsd / totalUsd) * 100).toFixed(2)) : null,
      high_risk_tokens: rows.filter((r) => r.level === 'HIGH').length, elevated_risk_tokens: rows.filter((r) => r.level === 'ELEVATED').length,
    },
    inputs: [eAccounts, ...rows.map((r) => r.id)],
    links: [links.solscanAccount(wallet)],
  }).id;

  // 5. deterministic wallet memo (verified)
  const L = [];
  L.push(`Wallet ${wallet}`);
  L.push(`Holds ${fmtCount(holdings.length)} tokens [${eAccounts}]; ${fmtCount(priced.length)} priced by CoinGecko, worth ${fmtUsd(totalUsd)} in total [${eSummary}].`);
  L.push(`${fmtCount(atRisk.length)} of ${fmtCount(rows.length)} checked positions are HIGH or ELEVATED risk, worth ${fmtUsd(atRiskUsd)} (${fmtPct(totalUsd ? (atRiskUsd / totalUsd) * 100 : 0)} of the wallet) [${eSummary}].`);
  L.push('');
  L.push('Positions, riskiest first');
  for (const r of rows) {
    const sym = r.d?.symbol || `${r.h.mint.slice(0, 4)}…`;
    const issuer = KNOWN_ISSUER_TOKENS[r.h.mint] ? ' (issuer-controlled stablecoin)' : '';
    const val = r.h.value_usd !== null ? `${fmtUsd(r.h.value_usd)}` : 'unpriced';
    const why = r.error ? 'check failed' : r.red.length ? r.red.slice(0, 3).map((f) => f.code).join(', ') : 'no red flags';
    L.push(`- ${sym}${issuer}: ${r.level}, ${val} [${r.id}]; ${why}.`);
  }
  if (unpriced.length > 2) L.push(`- ${fmtCount(unpriced.length - 2)} more unpriced tokens not checked (no CoinGecko on-chain price) [${eSummary}].`);
  const memo = L.join('\n');
  const verification = verifyMemo(memo, ledger, { mode: 'strip' });

  const result = { wallet, ledger, rows, totalUsd, atRiskUsd, holdings, verification, memo, errors, generatedAt: new Date(now).toISOString(), synthetic: ledger.anySynthetic };
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const base = `wallet-${wallet.slice(0, 8)}`;
    result.files = { html: join(outDir, `${base}.html`), json: join(outDir, `${base}.json`) };
    writeFileSync(result.files.html, renderWalletHtml(result));
    writeFileSync(result.files.json, JSON.stringify({ schema: 'groundtruth.wallet/v1', wallet, generated_at: result.generatedAt, attribution: ATTRIBUTION.text, memo: verification.clean, verification: { score: verification.score, summary: verification.summary }, positions: rows.map((r) => ({ ...r.fields, report: r.files?.html?.split('/').pop() || null })), errors, evidence: ledger.entries }, null, 1));
  }
  return result;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LV = { HIGH: ['#b42318', '#fef3f2'], ELEVATED: ['#b54708', '#fffaeb'], MODERATE: ['#a15c07', '#fefbe8'], LOW: ['#067647', '#ecfdf3'], UNKNOWN: ['#475467', '#f2f4f7'] };

export function renderWalletHtml(r) {
  const v = r.verification;
  const pct = Math.round(v.score * 100);
  const rows = r.rows.map((x) => {
    const [fg, bg] = LV[x.level];
    return `<tr><td><b>${esc(x.d?.symbol || x.h.mint.slice(0, 6))}</b><div class="muted small"><a href="https://solscan.io/token/${esc(x.h.mint)}" target="_blank" rel="noopener"><code>${esc(x.h.mint.slice(0, 8))}…</code></a></div></td>
<td class="num">${x.h.value_usd !== null ? esc(fmtUsd(x.h.value_usd)) : '<span class="muted">unpriced</span>'}</td><td class="num">${esc(x.h.amount.toLocaleString('en-US', { maximumFractionDigits: 4 }))}</td>
<td><span class="pill" style="color:${fg};background:${bg};border-color:${fg}44">${x.level}</span></td>
<td class="small">${x.error ? esc(x.error) : x.red.length ? x.red.map((f) => `<div><b style="color:${f.severity === 'critical' ? '#b42318' : f.severity === 'high' ? '#c4320a' : '#b54708'}">${f.severity}</b> ${esc(f.code)}</div>`).join('') : '<span class="muted">none</span>'}</td>
<td class="small">${x.files?.html ? `<a href="${esc(x.files.html.split('/').pop())}">full report →</a>` : ''} <a class="cite" href="#${x.id}">${x.id}</a></td></tr>`;
  }).join('');
  const ev = r.ledger.entries.map((e) => `<tr id="${e.id}"><td><span class="eid">${e.id}</span></td><td>${esc(e.title)}<div class="muted small"><code>${esc(e.endpoint)}</code></div></td><td class="small">${Object.entries(e.fields).map(([k, val]) => `<div><span class="muted">${esc(k)}</span> ${esc(Array.isArray(val) ? val.join(', ') : val)}</div>`).join('')}</td><td class="small">${e.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join('<br>')}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wallet audit ${esc(r.wallet.slice(0, 8))} · Groundtruth</title>
<style>body{margin:0;font:15px/1.55 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#101828;background:#f9fafb}main{max-width:1040px;margin:0 auto;padding:28px 20px 60px}
a{color:#0b6bcb}code{font:12.5px ui-monospace,Menlo,monospace;background:#f2f4f7;padding:1px 5px;border-radius:5px}.muted{color:#667085}.small{font-size:12.5px}
.card{background:#fff;border:1px solid #eaecf0;border-radius:16px;padding:18px 20px;margin:14px 0}h1{font-size:26px;margin:0}h2{font-size:17px;margin:0 0 10px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.k{background:#fff;border:1px solid #eaecf0;border-radius:12px;padding:10px 12px}.k .v{font-size:20px;font-weight:700}
table{border-collapse:collapse;width:100%;font-size:13.5px}th,td{border-bottom:1px solid #eaecf0;padding:8px;text-align:left;vertical-align:top}th{font-size:12px;color:#667085;background:#f9fafb}td.num{text-align:right;font-variant-numeric:tabular-nums}
.pill{font-weight:700;font-size:12px;border:1px solid;border-radius:999px;padding:2px 10px}.memo{white-space:pre-wrap;font-size:14px}
a.cite{font:600 11.5px ui-monospace,Menlo,monospace;text-decoration:none;background:#eff8ff;color:#175cd3;border:1px solid #d1e9ff;padding:0 5px;border-radius:5px}.eid{font:700 12px ui-monospace,Menlo,monospace;background:#175cd3;color:#fff;border-radius:6px;padding:1px 7px}
.banner{border-radius:10px;padding:10px 14px;font-weight:600;font-size:14px;background:#eff8ff;border:1px solid #b2ddff;color:#175cd3}.attrib{font-size:12.5px;color:#667085;margin-top:10px}footer{text-align:center;font-size:12.5px;color:#667085;margin-top:24px}
@media(max-width:640px){.kpis{grid-template-columns:repeat(2,1fr)}}</style></head><body><main>
<div class="muted small"><b style="color:#101828">GROUNDTRUTH</b> · wallet audit</div>
${r.synthetic ? '<div class="banner" style="background:#fffaeb;border-color:#fedf89;color:#93370d">SYNTHETIC FIXTURE DATA in this report.</div>' : ''}
<div class="card"><h1>Wallet audit</h1><div class="muted">Wallet <a href="https://solscan.io/account/${esc(r.wallet)}" target="_blank" rel="noopener"><code>${esc(r.wallet)}</code></a> · generated ${esc(r.generatedAt)} · grounding <b>${pct}%</b> (${v.summary.verified}/${v.summary.total} figures verified)</div>
<div class="kpis"><div class="k"><div class="muted small">Tokens held</div><div class="v">${fmtCount(r.holdings.length)}</div></div><div class="k"><div class="muted small">Priced value</div><div class="v">${esc(fmtUsd(r.totalUsd))}</div></div><div class="k"><div class="muted small">HIGH / ELEVATED value</div><div class="v" style="color:${r.atRiskUsd ? '#b42318' : '#067647'}">${esc(fmtUsd(r.atRiskUsd))}</div></div><div class="k"><div class="muted small">Positions checked</div><div class="v">${r.rows.length}</div></div></div></div>
<div class="card"><h2>Positions ranked by risk</h2><table><tr><th>Token</th><th>Value</th><th>Amount</th><th>Risk</th><th>Red flags</th><th></th></tr>${rows}</table>
<div class="attrib">Balances read from Solana RPC (getTokenAccountsByOwner). Prices: Data provided by <a href="${ATTRIBUTION.url}">CoinGecko</a> · On-chain data provided by <a href="${ATTRIBUTION.onchainUrl}">GeckoTerminal</a>.</div></div>
<div class="card"><h2>Verified summary</h2><div class="memo">${esc(v.clean)}</div></div>
<div class="card"><h2>Evidence</h2><table><tr><th>ID</th><th>What</th><th>Fields</th><th>Check it</th></tr>${ev}</table></div>
<footer>${esc(ATTRIBUTION.text)} · ${esc(ATTRIBUTION.onchainText)} · Informational only; not financial advice.</footer></main></body></html>`;
}
