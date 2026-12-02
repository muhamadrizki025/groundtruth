// End-to-end in FIXTURES mode: no network. Uses recorded real responses (JUP, BONK, a pump token, a scout run)
// and SYNTHETIC fixtures (SYNDEMo* tokens, scripted LLM, watch "after" variant).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getConfig } from '../src/config.js';
import { makeClients, runDueDiligence, nowFor } from '../src/pipeline.js';
import { runScout } from '../src/scout/scout.js';
import { takeSnapshot, diffSnapshots } from '../src/watch/watch.js';
import { renderHtml } from '../src/report/html.js';

const cfg = getConfig({ FIXTURES: '1', CACHE_DIR: '/tmp/gt-test-cache' });
const noNet = /** @type {any} */ (async () => {
  throw new Error('network used in fixtures mode');
});
const clients = (llmMode = 'none', c = cfg) => makeClients(c, { llmMode, fetchImpl: noNet });

test('dd on a real recorded token: 100% grounded deterministic memo, no synthetic data', async () => {
  const r = await runDueDiligence('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', { cfg, clients: clients() });
  assert.equal(r.dossier.symbol, 'JUP');
  assert.equal(r.dossier.ledger.anySynthetic, false);
  assert.equal(r.verification.score, 1);
  assert.ok(r.verification.summary.total >= 25);
  assert.equal(r.dossier.crosscheck.checks.filter((c) => c.status === 'disagree').length, 0);
  assert.ok(r.dossier.ev.topHolders && r.dossier.ev.rpcMint && r.dossier.ev.rpcLargest);
  const html = renderHtml(r);
  assert.match(html, /Data provided by <a href="https:\/\/www\.coingecko\.com/);
  assert.match(html, /On-chain data provided by/);
  assert.match(html, /id="E1"/);
  assert.match(html, /solscan\.io\/token\/JUP/);
  assert.doesNotMatch(html, /SYNTHETIC FIXTURE DATA/);
});

test('ticker resolution from recorded search (BONK)', async () => {
  const r = await runDueDiligence('BONK', { cfg, clients: clients() });
  assert.equal(r.dossier.mint, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
  assert.ok(r.dossier.ev.resolution);
});

test('risky synthetic token: chain overrides CoinGecko, critical flags, synthetic banner', async () => {
  const r = await runDueDiligence('SYNDEMoRiskyMint111111111111111111111111pump', { cfg, clients: clients() });
  assert.equal(r.dossier.risk.level, 'HIGH');
  const codes = r.dossier.risk.flags.map((f) => f.code);
  for (const c of ['MINT_AUTHORITY_LIVE', 'FREEZE_AUTHORITY_LIVE', 'T22_permanentDelegate', 'T22_transferFeeConfig', 'LIQ_VERY_THIN']) assert.ok(codes.includes(c), c);
  assert.equal(r.dossier.crosscheck.checks.find((c) => c.check === 'Mint authority').status, 'disagree');
  assert.equal(r.dossier.ledger.anySynthetic, true);
  assert.match(renderHtml(r), /SYNTHETIC FIXTURE DATA/);
  assert.equal(r.verification.score, 1);
});

test('agent loop with scripted (synthetic) LLM: tool call recorded, planted errors caught', async () => {
  const r = await runDueDiligence('SYNDEMoRiskyMint111111111111111111111111pump', { cfg, clients: clients('fixture') });
  assert.match(r.writer, /scripted fixture/);
  assert.equal(r.trace.length, 1);
  assert.equal(r.trace[0].tool, 'get_pool_trades');
  const s = r.verification.summary;
  assert.equal(s.unverified, 1, 'the planted $89K must be removed');
  assert.equal(s.uncited, 1);
  assert.ok(s.miscited >= 1);
  assert.ok(r.verification.score < 0.8);
  assert.doesNotMatch(r.verification.clean, /\$89K/);
  assert.match(r.verification.clean, /66\.2% in the last 24 hours \[E4\]/);
});

test('scout on a recorded megafilter run: every count in the brief verifies', async () => {
  const c = clients();
  const s = await runScout({ cg: c.cg, rpc: c.rpc, now: nowFor(cfg) });
  assert.equal(s.source, 'megafilter');
  assert.ok(s.pools.length > 0);
  assert.equal(s.verification.score, 1, JSON.stringify(s.verification.claims.filter((x) => x.status !== 'verified')));
  for (const p of s.passed) assert.equal(p.reasons.length, 0);
  assert.ok(s.dropped.every((d) => d.reasons.length > 0));
});

test('watch: mint authority re-enabled + liquidity pulled + concentration jump -> 3 verified alerts', async () => {
  const mint = 'SYNDEMoCaLmMint1111111111111111111111111pump';
  const before = await takeSnapshot(mint, clients());
  const after = await takeSnapshot(mint, clients('none', { ...cfg, fixtureVariant: 'after' }));
  const d = diffSnapshots(before.snap, after, { liqDropPct: 30, top10JumpPp: 10 });
  assert.deepEqual(d.alerts.map((a) => a.code).sort(), ['CONCENTRATION_JUMP', 'LIQUIDITY_DROP', 'MINT_AUTHORITY_ENABLED']);
  assert.equal(d.verification.score, 1);
  const same = diffSnapshots(before.snap, before, {});
  assert.equal(same.alerts.length, 0);
});

test('every fixture is marked synthetic or recorded, and none contains a key', () => {
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const files = walk(new URL('../fixtures', import.meta.url).pathname).filter((f) => f.endsWith('.json') && !f.endsWith('manifest.json'));
  assert.ok(files.length > 50);
  for (const f of files) {
    const raw = readFileSync(f, 'utf8');
    const j = JSON.parse(raw);
    assert.ok(j._synthetic === true || j._recorded === true, f);
    if (f.includes('/recorded/')) assert.ok(!j._synthetic, `recorded file marked synthetic: ${f}`);
    else assert.ok(j._synthetic, `hand-built file must be synthetic: ${f}`);
    assert.doesNotMatch(raw, /x[-_]cg[-_](pro|demo)[-_]api[-_]key|CG-[A-Za-z0-9]{20,}|sk-or-v1-[a-f0-9]{20,}|__SAVED_KEY__|alchemy\.com\/v2\/[A-Za-z0-9]/i, f);
  }
});

test('npm run demo works with no keys and no network', async () => {
  const { spawnSync } = await import('node:child_process');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const r = spawnSync(process.execPath, ['scripts/demo.js'], { cwd: new URL('..', import.meta.url).pathname, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /0 network calls/);
  assert.match(r.stdout, /Wallet audit/);
  assert.match(r.stdout, /real run recorded/);
});
