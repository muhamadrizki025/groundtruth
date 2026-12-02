// @ts-check
// Self-contained HTML evidence report (no external CSS/JS/fonts/images). Every [E#] in the memo links to its
// ledger row, and every ledger row links out to GeckoTerminal / CoinGecko / Solscan.
// Attribution follows https://brand.coingecko.com/resources/attribution-guide: text attribution with a link,
// placed next to the data it covers (memo, metrics, evidence) and in the footer, with the referral UTM.
import { ATTRIBUTION } from '../evidence/links.js';
import { fmtUsd, fmtPct, fmtCount, fmtAge } from '../util/num.js';
import { CATEGORY_TEXT } from '../analysis/holders.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const LEVEL = {
  HIGH: { fg: '#b42318', bg: '#fef3f2', bd: '#fecdca', text: 'High risk' },
  ELEVATED: { fg: '#b54708', bg: '#fffaeb', bd: '#fedf89', text: 'Elevated risk' },
  MODERATE: { fg: '#a15c07', bg: '#fefbe8', bd: '#fde272', text: 'Moderate risk' },
  LOW: { fg: '#067647', bg: '#ecfdf3', bd: '#abefc6', text: 'Low risk' },
};
const SEV = { critical: '#b42318', high: '#c4320a', medium: '#b54708', info: '#475467' };
const STATUS = { verified: '#067647', miscited: '#b54708', uncited: '#b54708', unverified: '#b42318' };
const CAT_COLOR = { exchange: '#2e90fa', lock: '#7a5af8', multisig: '#9e77ed', program: '#667085', pool: '#15b79e', burn: '#98a2b3', unlabeled: '#f04438' };

const solscan = (a) => `https://solscan.io/account/${a}`;

/** memo text -> HTML with [E#] linked, unverified markers highlighted */
function memoHtml(text) {
  return esc(text)
    .replace(/\[(E\d+(?:\s*[,;]\s*E\d+)*)\]/g, (_, ids) => '<span class="cites">' + ids.split(/\s*[,;]\s*/).map((id) => `<a class="cite" href="#${id}">${id}</a>`).join('') + '</span>')
    .replace(/\[unverified figure removed\]|\[UNVERIFIED\]/g, (m) => `<mark class="bad">${m}</mark>`);
}

function fieldValue(v) {
  if (Array.isArray(v)) return v.length ? v.map((x) => `<div>${esc(x)}</div>`).join('') : '<span class="muted">[]</span>';
  if (v === null) return '<span class="muted">null</span>';
  if (typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return `<a href="${solscan(esc(v))}" target="_blank" rel="noopener"><code>${esc(v)}</code></a>`;
  return esc(v);
}

const sourceName = (s) => (s === 'solana-rpc' ? 'Solana RPC' : s === 'derived' ? 'Derived' : s === 'coingecko' ? 'CoinGecko' : 'GeckoTerminal');
const SOURCE_CLASS = { 'solana-rpc': 'src-sol', derived: 'src-der', coingecko: 'src-cg', geckoterminal: 'src-gt' };

function ring(pct) {
  const col = pct >= 95 ? '#12b76a' : pct >= 80 ? '#f79009' : '#f04438';
  return `<div class="ring" style="background:conic-gradient(${col} ${pct * 3.6}deg,#eaecf0 0)"><div class="ring-in"><b>${pct}%</b><span>grounded</span></div></div>`;
}

/**
 * @param {{dossier:any, memo:string, writer:string, verification:any, trace:any[], generatedAt:string, mode:string, llmFailures?:any[]}} r
 */
export function renderHtml(r) {
  const d = r.dossier;
  const v = r.verification;
  const F = d.facts;
  const E = d.ev;
  const synthetic = d.ledger.anySynthetic;
  const recordedOnly = !synthetic && r.mode.startsWith('FIXTURES');
  const pct = Math.round(v.score * 100);
  const L = LEVEL[d.risk.level] || LEVEL.MODERATE;
  const title = `${d.symbol || 'Token'} due diligence · Groundtruth`;
  const cg = `<a href="${ATTRIBUTION.url}" target="_blank" rel="noopener">CoinGecko</a>`;
  const gt = `<a href="${ATTRIBUTION.onchainUrl}" target="_blank" rel="noopener">GeckoTerminal</a>`;
  const attribLine = `<div class="attrib">Data provided by ${cg} · On-chain data provided by ${gt} · authorities, supply and holder owners read from Solana RPC</div>`;

  // ---- metric tiles
  const tiles = [];
  const tile = (label, value, ev, sub = '') => tiles.push(`<div class="tile"><div class="tl">${esc(label)}</div><div class="tv">${esc(value)}</div><div class="ts">${sub ? esc(sub) + ' ' : ''}${ev ? `<a class="cite" href="#${ev}">${ev}</a>` : ''}</div></div>`);
  if (F.data?.price_usd != null) tile('Price', fmtUsd(F.data.price_usd), E.data);
  if (F.data?.liquidity_usd != null) tile('Liquidity', fmtUsd(F.data.liquidity_usd), E.data);
  if (F.data?.fdv_usd != null) tile('FDV', fmtUsd(F.data.fdv_usd), E.data);
  if (F.data?.volume_24h_usd != null) tile('24h volume', fmtUsd(F.data.volume_24h_usd), E.data);
  if (F.info?.holders_count != null) tile('Holders', fmtCount(F.info.holders_count), E.info);
  if (F.holderLabels) tile('Top-10 unlabeled', fmtPct(F.holderLabels.unlabeled_top10_pct), E.holderLabels, (() => { const HLx = F.holderLabels; const live = (HLx._rows || []).some((r) => r.live); const idx = F.topHolders?.top10_pct; const rawTxt = `raw ${fmtPct(HLx.raw_top10_pct)}${live ? ' (live-adjusted)' : ''}`; return idx != null && Math.abs(idx - HLx.raw_top10_pct) >= 0.5 ? `${rawTxt} · CG index ${fmtPct(idx)}` : rawTxt; })());
  if (F.top?.pool_age_hours != null) tile('Main pool age', fmtAge(F.top.pool_age_hours), E.pools?.[0]);
  if (F.rpcMint?.isMint) tile('Authorities (on-chain)', !F.rpcMint.mintAuthority && !F.rpcMint.freezeAuthority ? 'Revoked' : [F.rpcMint.mintAuthority ? 'Mint LIVE' : '', F.rpcMint.freezeAuthority ? 'Freeze LIVE' : ''].filter(Boolean).join(' · '), E.rpcMint, 'mint + freeze');

  // ---- flags
  const red = d.risk.flags.filter((f) => f.severity !== 'info');
  const ctx = d.risk.flags.filter((f) => f.severity === 'info');
  const flagLi = (f) => `<li><span class="sev" style="color:${SEV[f.severity]};border-color:${SEV[f.severity]}">${f.severity.toUpperCase()}</span><span>${memoHtml(f.text)}</span></li>`;

  // ---- holders
  const HL = F.holderLabels;
  let holdersHtml = '';
  if (HL) {
    const segs = ['exchange', 'lock', 'multisig', 'program', 'pool', 'burn', 'unlabeled'].map((c) => ({ c, p: c === 'unlabeled' ? HL.unlabeled_pct : c === 'program' ? HL.program_controlled_pct : HL[`${c}_pct`] })).filter((s) => s.p > 0.05);
    const bar = segs.map((s) => `<span style="width:${Math.max(s.p, 0.6)}%;background:${CAT_COLOR[s.c]}" title="${esc(CATEGORY_TEXT[s.c])}: ${fmtPct(s.p)}"></span>`).join('');
    const legend = segs.map((s) => `<span class="lg"><i style="background:${CAT_COLOR[s.c]}"></i>${esc(CATEGORY_TEXT[s.c])} <b>${fmtPct(s.p)}</b></span>`).join('');
    const rows = HL._rows.slice(0, 20).map((h) => `<tr><td class="num">${h.rank}</td><td class="nowrap"><a href="${solscan(h.address)}" target="_blank" rel="noopener"><code style="word-break:normal">${esc(h.address.slice(0, 6))}…${esc(h.address.slice(-6))}</code></a></td><td class="num">${fmtPct(h.pct, 2)}</td><td><span class="chip" style="background:${CAT_COLOR[h.category]}1a;color:${CAT_COLOR[h.category]};border-color:${CAT_COLOR[h.category]}55">${esc(h.category)}</span> ${esc(h.label)}</td><td class="muted small">${esc(h.basis)}${h.source ? ` · <a href="${esc(h.source)}" target="_blank" rel="noopener">source</a>` : ''}</td></tr>`).join('');
    holdersHtml = `<section class="card"><h2>Who holds it <a class="cite" href="#${E.holderLabels}">${E.holderLabels}</a></h2>
<p class="muted">The ${HL.sample_size} largest holders (${HL.source === 'coingecko-top-holders' ? 'CoinGecko top holders' : 'on-chain largest accounts, grouped by owner'}), labeled from on-chain account owners, the ed25519 curve check (PDAs) and a short list of publicly attributed exchange wallets. Risk rules use the <b>unlabeled</b> share.${(HL._rows || []).some((r) => r.live) ? ` Wallets marked live were re-read from Solana RPC, so these totals can differ from CoinGecko\'s indexed top 10${F.topHolders?.top10_pct != null ? ` (${fmtPct(F.topHolders.top10_pct)})` : ''}.` : ''}</p>
<div class="bar">${bar}</div><div class="legend">${legend}</div>
<div class="split"><div class="big"><div class="tl">Raw top 10${(HL._rows || []).some((r) => r.live) ? ' (live-adjusted)' : ''}</div><div class="tv">${fmtPct(HL.raw_top10_pct)}</div></div><div class="big"><div class="tl">Top 10 unlabeled</div><div class="tv" style="color:${HL.unlabeled_top10_pct > 30 ? '#b42318' : '#067647'}">${fmtPct(HL.unlabeled_top10_pct)}</div></div><div class="big"><div class="tl">Largest unlabeled wallet</div><div class="tv">${fmtPct(HL.unlabeled_top1_pct)}</div></div></div>
<details><summary>All ${HL._rows.length} holders with labels</summary><div class="tw"><table><tr><th>#</th><th>Address</th><th>% supply</th><th>Label</th><th>Basis</th></tr>${rows}</table></div></details></section>`;
  }

  const xcRows = d.crosscheck.checks
    .map((c) => `<tr><td>${esc(c.check)}</td><td>${esc(c.coingecko)}</td><td>${esc(c.chain)}</td><td><span class="chip st-${c.status}">${c.status}</span></td><td class="small">${esc(c.note)}</td><td>${c.evidence.map((id) => `<a class="cite" href="#${id}">${id}</a>`).join('')}</td></tr>`)
    .join('');
  const claimRows = v.claims
    .map((c) => `<tr><td><code>${esc(c.text)}</code></td><td style="color:${STATUS[c.status]};font-weight:600">${c.status}</td><td>${c.cites.map((id) => `<a class="cite" href="#${id}">${id}</a>`).join('') || '<span class="muted">none</span>'}</td><td class="small">${c.match ? `<a href="#${c.match.id}">${c.match.id}</a>.<code>${esc(c.match.field)}</code> = ${esc(c.match.value)}` : ''}${c.reason ? `<div class="muted">${esc(c.reason)}</div>` : ''}</td></tr>`)
    .join('');

  // ---- evidence table (one row per entry, fields expandable)
  const evRows = d.ledger.entries
    .map((e) => {
      const fields = Object.entries(e.fields).map(([k, val]) => `<tr><td class="k">${esc(k)}</td><td>${fieldValue(val)}</td></tr>`).join('');
      return `<tr id="${e.id}" class="evrow"><td><span class="eid">${e.id}</span></td><td><span class="src ${SOURCE_CLASS[e.source] || ''}">${esc(sourceName(e.source))}</span>${e.synthetic ? '<span class="chip syn">synthetic</span>' : ''}</td>
<td><div class="evt">${esc(e.title)}</div><div class="muted small"><code>${esc(e.endpoint)}</code>${Object.keys(e.params).length ? ` <code>${esc(JSON.stringify(e.params))}</code>` : ''}${e.inputs ? ` · from ${e.inputs.map((i) => `<a href="#${i}">${i}</a>`).join(', ')}` : ''}</div>
<details><summary>${Object.keys(e.fields).length} fields</summary><table class="fields">${fields}</table>${e.note ? `<div class="muted small">${esc(e.note)}</div>` : ''}</details></td>
<td class="small nowrap">${esc(String(e.at).replace('T', ' ').replace(/\.\d+Z$/, 'Z'))}</td><td class="small">${e.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}&nbsp;↗</a>`).join('<br>') || '<span class="muted">n/a</span>'}</td></tr>`;
    })
    .join('\n');
  const gaps = [...d.errors.map((e) => `<li>${esc(e.step)}: ${esc(e.message)}</li>`), ...d.skipped.map((s) => `<li>${esc(s.step)}: ${esc(s.reason)}</li>`)].join('');
  const isLlm = r.writer !== 'deterministic';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--fg:#101828;--muted:#667085;--bd:#eaecf0;--bg:#f9fafb;--card:#fff;--brand:#0b6bcb}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;font:15px/1.55 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:1040px;margin:0 auto;padding:28px 20px 64px}
a{color:var(--brand)}code{font:12.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#f2f4f7;padding:1px 5px;border-radius:5px;word-break:break-all}
h1{font-size:28px;letter-spacing:-.02em;margin:0}h2{font-size:17px;margin:0 0 10px;letter-spacing:-.01em;display:flex;gap:8px;align-items:center}
.muted{color:var(--muted)}.small{font-size:12.5px}.nowrap{white-space:nowrap}
.brandbar{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--muted);margin-bottom:14px}
.brandbar b{color:var(--fg);letter-spacing:.02em}
.banner{border-radius:10px;padding:10px 14px;margin:0 0 14px;font-weight:600;font-size:14px}
.b-syn{background:#fffaeb;border:1px solid #fedf89;color:#93370d}.b-rec{background:#eff8ff;border:1px solid #b2ddff;color:#175cd3}
.hero{background:var(--card);border:1px solid var(--bd);border-radius:16px;padding:22px;display:grid;grid-template-columns:1fr auto;gap:18px;align-items:center}
.sub{margin-top:6px;font-size:13px}
.badge{display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:15px;padding:6px 14px;border-radius:999px;border:1px solid;margin-top:12px}
.badge i{width:9px;height:9px;border-radius:50%;display:inline-block}
.verdict{margin-top:10px;font-size:15px}
.ring{width:112px;height:112px;border-radius:50%;display:grid;place-items:center}.ring-in{width:88px;height:88px;border-radius:50%;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center}
.ring-in b{font-size:24px;line-height:1}.ring-in span{font-size:11px;color:var(--muted);margin-top:3px}
.score-meta{font-size:12.5px;color:var(--muted);text-align:center;margin-top:6px}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}
.tile{background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:10px 12px}.tl{font-size:12px;color:var(--muted)}.tv{font-size:19px;font-weight:700;letter-spacing:-.01em}.ts{font-size:12px;color:var(--muted)}
.card{background:var(--card);border:1px solid var(--bd);border-radius:16px;padding:18px 20px;margin:14px 0}
.memo{white-space:pre-wrap;font-size:14.5px;line-height:1.6}
.cites{white-space:nowrap}a.cite{display:inline-block;font:600 11.5px ui-monospace,Menlo,monospace;text-decoration:none;background:#eff8ff;color:#175cd3;border:1px solid #d1e9ff;padding:0 5px;border-radius:5px;margin:0 1px;vertical-align:1px}
a.cite:hover{background:#d1e9ff}mark.bad{background:#fef3f2;color:#b42318;border-radius:4px;padding:0 3px}
.attrib{font-size:12.5px;color:var(--muted);margin-top:10px;padding-top:10px;border-top:1px dashed var(--bd)}
ul.flags{list-style:none;padding:0;margin:0}ul.flags li{display:flex;gap:10px;align-items:baseline;padding:7px 0;border-bottom:1px solid var(--bd)}ul.flags li:last-child{border:0}
.sev{font:700 10.5px ui-monospace,Menlo,monospace;border:1px solid;border-radius:5px;padding:1px 6px;min-width:70px;text-align:center}
.bar{display:flex;height:14px;border-radius:7px;overflow:hidden;background:#f2f4f7;margin:8px 0}.bar span{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12.5px}.lg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.split{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:12px 0}.big{border:1px solid var(--bd);border-radius:12px;padding:10px 12px}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13.5px}th,td{border-bottom:1px solid var(--bd);padding:7px 8px;text-align:left;vertical-align:top}th{font-size:12px;color:var(--muted);font-weight:600;background:#f9fafb}
td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.chip{display:inline-block;font-size:11.5px;font-weight:600;border:1px solid var(--bd);border-radius:999px;padding:0 8px;margin-left:4px}
.chip.st-agree{color:#067647;background:#ecfdf3;border-color:#abefc6}.chip.st-disagree{color:#b42318;background:#fef3f2;border-color:#fecdca}.chip.st-info,.chip.st-n\\/a{color:#475467;background:#f2f4f7}
.chip.syn{color:#93370d;background:#fffaeb;border-color:#fedf89}
.src{font-size:11.5px;font-weight:600;border-radius:6px;padding:2px 7px;white-space:nowrap}.src-gt{background:#f0fdf9;color:#107569}.src-cg{background:#f0fdf4;color:#3b7c0f}.src-sol{background:#f4f3ff;color:#5925dc}.src-der{background:#f2f4f7;color:#344054}
.eid{display:inline-block;font:700 12px ui-monospace,Menlo,monospace;background:#175cd3;color:#fff;border-radius:6px;padding:1px 7px}
tr.evrow:target{background:#eff8ff}.evt{font-weight:600}
table.fields td{padding:3px 6px;font-size:12.5px}td.k{width:36%;color:var(--muted);font:12px ui-monospace,Menlo,monospace}
details summary{cursor:pointer;font-size:12.5px;color:var(--muted);margin-top:4px}
footer{margin-top:28px;font-size:12.5px;color:var(--muted);text-align:center;line-height:1.8}
@media (max-width:640px){.hero{grid-template-columns:1fr}.split{grid-template-columns:1fr}.tiles{grid-template-columns:repeat(2,1fr)}}
</style></head><body><main>
<div class="brandbar"><span><b>GROUNDTRUTH</b> · Solana token due diligence with verified numbers</span><span>${esc(r.mode)}</span></div>
${synthetic ? '<div class="banner b-syn">SYNTHETIC FIXTURE DATA: some evidence below comes from hand-built fixtures (documented response shapes, invented values). It demonstrates the pipeline; it is not real market data.</div>' : ''}
${recordedOnly ? `<div class="banner b-rec">Offline replay of real CoinGecko API and Solana RPC responses, recorded at the timestamps shown in the evidence table. Not live data.</div>` : ''}
<section class="hero"><div>
<h1>${esc(d.symbol || '?')} ${d.name && d.name !== d.symbol ? `<span class="muted" style="font-weight:500">${esc(d.name)}</span>` : ''}</h1>
<div class="sub muted">Mint <a href="https://solscan.io/token/${esc(d.mint)}" target="_blank" rel="noopener"><code>${esc(d.mint)}</code></a> · <a href="https://www.geckoterminal.com/solana/tokens/${esc(d.mint)}?utm_source=groundtruth&amp;utm_medium=referral" target="_blank" rel="noopener">GeckoTerminal ↗</a>${F.coin?.coin_id ? ` · <a href="https://www.coingecko.com/en/coins/${esc(F.coin.coin_id)}?utm_source=groundtruth&amp;utm_medium=referral" target="_blank" rel="noopener">CoinGecko ↗</a>` : ''}</div>
<div class="badge" style="color:${L.fg};background:${L.bg};border-color:${L.bd}"><i style="background:${L.fg}"></i>${L.text} · ${d.risk.counts.critical} critical · ${d.risk.counts.high} high · ${d.risk.counts.medium} medium</div>
<div class="muted small" style="margin-top:8px">Generated ${esc(r.generatedAt)} · memo by <b>${esc(r.writer)}</b>${isLlm ? ' (LLM, numbers checked by the verifier)' : ' (deterministic writer, no LLM)'} · ${d.ledger.size} evidence entries</div>
</div><div>${ring(pct)}<div class="score-meta">${v.summary.verified}/${v.summary.total} figures verified<br>${v.summary.miscited + v.summary.uncited} repaired · ${v.summary.unverified} removed</div></div></section>
<div class="tiles">${tiles.join('')}</div>
<section class="card"><h2>Verified memo</h2><div class="memo">${memoHtml(v.clean)}</div>${attribLine}
${v.summary.verified !== v.summary.total ? `<details><summary>Raw memo as written, before verification</summary><div class="memo small">${memoHtml(r.memo)}</div></details>` : ''}</section>
<section class="card"><h2>Red flags <span class="muted small" style="font-weight:400">deterministic rules</span></h2><ul class="flags">${red.map(flagLi).join('') || '<li class="muted">No rule triggered.</li>'}</ul>
${ctx.length ? `<h2 style="margin-top:16px">Context <span class="muted small" style="font-weight:400">not counted as red flags</span></h2><ul class="flags">${ctx.map(flagLi).join('')}</ul>` : ''}
${d.risk.established ? `<div class="attrib">Established-token signals: CoinGecko rank ${esc(d.risk.established.market_cap_rank ?? 'n/a')}, ${esc(fmtCount(d.risk.established.holders))} holders, main pool ${esc(d.risk.established.main_pool_age_days ?? 'n/a')} days old → ${d.risk.established.established ? 'established (market-structure rules calibrated; security rules unchanged)' : 'not established'}.</div>` : ''}</section>
${holdersHtml}
<section class="card"><h2>Cross-check: CoinGecko vs Solana chain</h2><div class="tw"><table><tr><th>Check</th><th>CoinGecko</th><th>Chain</th><th>Status</th><th>Note</th><th>Evidence</th></tr>${xcRows || '<tr><td colspan="6">not available</td></tr>'}</table></div></section>
<section class="card"><h2>Claim-by-claim verification</h2>
<p class="muted small">Every number in the memo was extracted and matched against the evidence ledger, rounding-aware and type-aware ($ vs % vs counts). The score is measured on the raw memo, before repairs.</p>
<div class="tw"><table><tr><th>Claim</th><th>Status</th><th>Cited</th><th>Matched evidence</th></tr>${claimRows || '<tr><td colspan="4">no numeric claims</td></tr>'}</table></div></section>
${r.trace?.length ? `<section class="card"><h2>Agent tool calls</h2><div class="tw"><table><tr><th>Tool</th><th>Args</th><th>Result</th></tr>${r.trace.map((t) => `<tr><td>${esc(t.tool || 'error')}</td><td><code>${esc(JSON.stringify(t.args || {}))}</code></td><td class="small">${esc(JSON.stringify(t.result ?? t.error))}</td></tr>`).join('')}</table></div></section>` : ''}
${r.llmFailures?.length ? `<section class="card"><h2>LLM fallbacks</h2><ul class="small">${r.llmFailures.map((f) => `<li><code>${esc(f.model)}</code>: ${esc(f.error)}</li>`).join('')}</ul></section>` : ''}
${gaps ? `<section class="card"><h2>Gaps</h2><ul class="small">${gaps}</ul></section>` : ''}
<section class="card"><h2>Evidence ledger</h2>
<div class="tw"><table><tr><th>ID</th><th>Source</th><th>What / endpoint</th><th>Fetched (UTC)</th><th>Check it</th></tr>${evRows}</table></div>${attribLine}</section>
<footer>
<div><b>${esc(ATTRIBUTION.text)}</b> <a href="${ATTRIBUTION.url}" target="_blank" rel="noopener">coingecko.com</a> · <b>${esc(ATTRIBUTION.onchainText)}</b> <a href="${ATTRIBUTION.onchainUrl}" target="_blank" rel="noopener">geckoterminal.com</a> · <a href="${ATTRIBUTION.apiUrl}" target="_blank" rel="noopener">${esc(ATTRIBUTION.apiText)}</a></div>
<div>Solana account data via JSON-RPC (getAccountInfo, getTokenLargestAccounts, getMultipleAccounts, getSignaturesForAddress, getTransaction). Explorer links: Solscan.</div>
<div>Generated by Groundtruth. Informational only; not financial advice. Not affiliated with or endorsed by CoinGecko.</div>
</footer></main></body></html>`;
}

/** JSON export (everything needed to re-verify offline). */
export function renderJson(r) {
  const d = r.dossier;
  return {
    schema: 'groundtruth.memo/v1',
    generated_at: r.generatedAt,
    mode: r.mode,
    attribution: { text: ATTRIBUTION.text, url: ATTRIBUTION.url, onchain: ATTRIBUTION.onchainText, onchain_url: ATTRIBUTION.onchainUrl },
    token: { mint: d.mint, symbol: d.symbol, name: d.name },
    risk: d.risk,
    holders: d.facts.holderLabels ? { ...d.facts.holderLabels, _rows: undefined, rows: d.facts.holderLabels._rows } : null,
    memo: { writer: r.writer, raw: r.memo, verified: r.verification.clean },
    verification: { score: r.verification.score, summary: r.verification.summary, mode: r.verification.mode, claims: r.verification.claims.map(({ sentence, ...c }) => c) },
    cross_check: d.crosscheck.checks,
    resolution: d.resolution,
    gaps: { errors: d.errors, skipped: d.skipped },
    agent_trace: r.trace,
    llm_failures: r.llmFailures || [],
    synthetic_evidence: d.ledger.anySynthetic,
    evidence: d.ledger.entries,
  };
}
