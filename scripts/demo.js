#!/usr/bin/env node
// One-command offline demo for judges: `npm run demo`.
// No API keys, no network: every CoinGecko / Solana RPC / LLM response is replayed from fixtures/.
//   * fixtures/recorded/  real responses captured live on 2 Dec 2026 (incl. two REAL free-model LLM runs)
//   * fixtures/{cg,rpc,llm,variants}/  SYNTHETIC hand-built demo tokens (clearly labelled everywhere)
// Writes every report to out/demo/ and an index page that links them.
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { getConfig, ROOT } from '../src/config.js';
import { makeClients, runDueDiligence, nowFor } from '../src/pipeline.js';
import { auditWallet } from '../src/wallet/wallet.js';
import { runScout } from '../src/scout/scout.js';
import { takeSnapshot, diffSnapshots } from '../src/watch/watch.js';
import { ATTRIBUTION } from '../src/evidence/links.js';

const OUT = join(ROOT, 'out', 'demo');
mkdirSync(OUT, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'gt-demo-'));
// Offline by construction: an env with no keys, and a fetch that refuses to touch the network.
const cfg = getConfig({ FIXTURES: '1', CACHE_DIR: join(scratch, 'cache'), DATA_DIR: join(scratch, 'data') });
const offline = /** @type {any} */ (async (url) => {
  throw new Error(`demo is offline; refused network call to ${String(url).slice(0, 40)}`);
});
const clients = (llmMode = 'none', c = cfg) => makeClients(c, { llmMode, fetchImpl: offline });

const C = { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', bold: '\x1b[1m', dim: '\x1b[2m', off: '\x1b[0m' };
const LCOL = { HIGH: C.red, ELEVATED: C.yellow, MODERATE: C.yellow, LOW: C.green };
const say = (s = '') => console.log(s);
const rule = (t) => say(`\n${C.bold}${C.blue}━━ ${t} ${'━'.repeat(Math.max(0, 66 - t.length))}${C.off}`);
const cards = [];

async function dd(title, input, llmMode, blurb) {
  rule(title);
  say(`${C.dim}${blurb}${C.off}`);
  const r = await runDueDiligence(input, { cfg, clients: clients(llmMode), outDir: OUT });
  const v = r.verification;
  const lvl = r.dossier.risk.level;
  say(`${C.bold}${r.dossier.symbol}${C.off}  risk ${LCOL[lvl]}${C.bold}${lvl}${C.off}  ·  grounding ${C.bold}${Math.round(v.score * 100)}%${C.off} (${v.summary.verified}/${v.summary.total} verified, ${v.summary.miscited + v.summary.uncited} repaired, ${v.summary.unverified} removed)  ·  writer: ${r.writer}`);
  for (const f of r.dossier.risk.flags.filter((x) => x.severity !== 'info').slice(0, 4)) say(`  ${f.severity === 'critical' || f.severity === 'high' ? C.red : C.yellow}${f.severity.toUpperCase().padEnd(8)}${C.off} ${f.text.replace(/\s*\[E\d+(?:,\s*E\d+)*\]/g, '')}`);
  for (const c of v.claims.filter((x) => x.status !== 'verified').slice(0, 3)) say(`  ${C.dim}verifier:${C.off} ${c.status === 'unverified' ? C.red : C.yellow}${c.status}${C.off} "${c.text}" ${C.dim}${c.reason}${C.off}`);
  const dis = r.dossier.crosscheck.checks.filter((c) => c.status === 'disagree');
  for (const c of dis) say(`  ${C.red}CoinGecko vs chain:${C.off} ${c.check}: "${c.coingecko}" vs "${c.chain}"`);
  say(`  ${C.dim}report → ${r.files.html.replace(ROOT + '/', '')}${C.off}`);
  cards.push({ title, sub: blurb, file: basename(r.files.html), level: lvl, score: Math.round(v.score * 100), writer: r.writer, synthetic: r.dossier.ledger.anySynthetic });
}

const t0 = Date.now();
say(`${C.bold}Groundtruth offline demo${C.off} ${C.dim}(no keys, no network: replaying fixtures)${C.off}`);

await dd('1 · Blue chip, real LLM memo', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'fixture', 'JUP. A real free-model run (OpenRouter) recorded live and replayed; the verifier re-checks every number.');
await dd('2 · Ticker lookup, no LLM', 'BONK', 'none', 'BONK resolved by ticker. Exchange wallets labeled on-chain, so top-10 concentration is not a false alarm.');
await dd('3 · 1-hour-old pump token, real LLM memo', 'BZ3tMRgBkNaTCD52qLLAd8WFtMUnm7eR3vn5PXJWpump', 'fixture', 'POINTLESS. The developer wallet CoinGecko indexed is read live on-chain: it had already sold.');
await dd('4 · Verifier vs a lying memo (SYNTHETIC)', 'SYNDEMoRiskyMint111111111111111111111111pump', 'fixture', 'Invented token + scripted memo with planted errors: watch the verifier remove and repair them.');

rule('5 · Wallet audit');
say(`${C.dim}Every SPL / Token-2022 token in a trader's wallet, read from Solana, priced by CoinGecko, riskiest first.${C.off}`);
{
  const c = clients();
  const w = await auditWallet('bpwtHB1aYvGDuU5rVR3SKBuPBpH12PpQ1rinMj2Yefe', { cg: c.cg, rpc: c.rpc, now: nowFor(cfg), outDir: OUT });
  say(w.verification.clean.split('\n').slice(1).join('\n'));
  say(`  ${C.dim}grounding ${Math.round(w.verification.score * 100)}% · report → ${w.files.html.replace(ROOT + '/', '')}${C.off}`);
  cards.push({ title: '5 · Wallet audit', sub: `${w.holdings.length} tokens held; ${w.rows.length} positions deep-checked and ranked by risk.`, file: basename(w.files.html), level: w.rows[0]?.level || 'LOW', score: Math.round(w.verification.score * 100), writer: 'deterministic', synthetic: w.synthetic });
}

rule('6 · Scout: newest Solana pools');
{
  const c = clients();
  const s = await runScout({ cg: c.cg, rpc: c.rpc, now: nowFor(cfg) });
  say(s.verification.clean.split('\n').slice(0, 9).join('\n'));
  say(`  ${C.dim}grounding ${Math.round(s.verification.score * 100)}% · ${s.passed.length} passed / ${s.dropped.length} dropped, each with its reasons${C.off}`);
  writeFileSync(join(OUT, 'scout.txt'), s.verification.clean + `\n\n${ATTRIBUTION.plain}\n`);
}

rule('7 · Watchlist alerts (SYNTHETIC)');
{
  const mint = 'SYNDEMoCaLmMint1111111111111111111111111pump';
  const before = await takeSnapshot(mint, clients());
  const after = await takeSnapshot(mint, clients('none', { ...cfg, fixtureVariant: 'after' }));
  const d = diffSnapshots(before.snap, after, { liqDropPct: 30, top10JumpPp: 10 });
  say(`${C.red}${C.bold}${d.alerts.length} alerts${C.off}\n${d.text}`);
}

// index page
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const LC = { HIGH: '#b42318', ELEVATED: '#b54708', MODERATE: '#a15c07', LOW: '#067647' };
writeFileSync(join(OUT, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Groundtruth demo</title>
<style>body{margin:0;font:15px/1.55 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f9fafb;color:#101828}main{max-width:960px;margin:0 auto;padding:32px 20px}
h1{margin:0;font-size:28px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;margin-top:20px}
a.c{display:block;background:#fff;border:1px solid #eaecf0;border-radius:16px;padding:16px;text-decoration:none;color:inherit}a.c:hover{border-color:#84caff}
.t{font-weight:700}.s{font-size:13px;color:#667085;margin:6px 0 10px}.b{font-weight:700;font-size:12px;border:1px solid;border-radius:999px;padding:2px 10px}.syn{font-size:11px;color:#93370d;background:#fffaeb;border:1px solid #fedf89;border-radius:999px;padding:1px 8px;margin-left:6px}
footer{margin-top:28px;font-size:12.5px;color:#667085}</style></head><body><main>
<h1>Groundtruth demo</h1><p style="color:#667085">Solana token due diligence where every number is checked against its source. Offline replay of real CoinGecko API + Solana RPC responses recorded on 2 Dec 2026, plus clearly labelled synthetic demo tokens.</p>
<div class="g">${cards.map((c) => `<a class="c" href="${esc(c.file)}"><div class="t">${esc(c.title)}${c.synthetic ? '<span class="syn">synthetic</span>' : ''}</div><div class="s">${esc(c.sub)}</div><span class="b" style="color:${LC[c.level] || '#475467'}">${esc(c.level)}</span> <span style="font-size:13px;color:#667085">grounding ${c.score}% · ${esc(c.writer)}</span></a>`).join('')}</div>
<footer>Data provided by <a href="${ATTRIBUTION.url}">CoinGecko</a> · On-chain data provided by <a href="${ATTRIBUTION.onchainUrl}">GeckoTerminal</a> · Solana RPC. Not financial advice.</footer></main></body></html>`);

rule('Done');
say(`Open ${C.bold}out/demo/index.html${C.off} for all reports. ${C.dim}(${((Date.now() - t0) / 1000).toFixed(1)}s, 0 network calls)${C.off}`);
say(`${C.dim}${ATTRIBUTION.plain}${C.off}`);
