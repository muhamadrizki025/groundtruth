// Latency work: time budgets, concurrency, caching, early risk card, LLM step budget, thinking switch.
// No network: mocked fetch or FIXTURES data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchJson, Throttle, BudgetError } from '../src/util/http.js';
import { getConfig } from '../src/config.js';
import { makeClients, runDueDiligence } from '../src/pipeline.js';
import { buildDossier } from '../src/collect/dossier.js';
import { SolanaRpc } from '../src/sources/solana.js';
import { writeMemo } from '../src/agent/agent.js';
import { LlmClient, thinkingParams } from '../src/agent/llm.js';
import { riskCard } from '../src/report/card.js';
import { Timings } from '../src/util/timings.js';
import { TelegramBot } from '../src/bot/telegram.js';

const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const fcfg = getConfig({ FIXTURES: '1', CACHE_DIR: '/tmp/gt-test-cache' });
const noNet = /** @type {any} */ (async () => {
  throw new Error('network used in fixtures mode');
});
const res = (status, body, headers = {}) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), headers: { get: (k) => headers[k.toLowerCase()] ?? null } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('fetchJson: a 429 with a long Retry-After gives up at once instead of waiting past the budget', async () => {
  let n = 0;
  const t0 = Date.now();
  await assert.rejects(fetchJson('http://x', { budgetMs: 2000, fetchImpl: /** @type {any} */ (async () => (n++, res(429, { error: 'slow down' }, { 'retry-after': '30' }))) }), (e) => e instanceof BudgetError && /429/.test(e.message));
  assert.equal(n, 1);
  assert.ok(Date.now() - t0 < 500);
});

test('fetchJson: a hanging request is aborted at the budget', async () => {
  const t0 = Date.now();
  const hang = /** @type {any} */ ((_u, init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
  await assert.rejects(fetchJson('http://x', { budgetMs: 300, fetchImpl: hang }), BudgetError);
  assert.ok(Date.now() - t0 < 1500);
});

test('Throttle.wait respects a deadline instead of sleeping for a minute', async () => {
  const th = new Throttle(1);
  await th.wait();
  await assert.rejects(th.wait(Date.now() + 200), BudgetError);
});

test('fetchJson: with throttleInBudget=false the client-side throttle wait does not consume the budget', async () => {
  const th = new Throttle(1);
  th.starts = [Date.now() - 59_700]; // slot frees in ~300ms
  const r = await fetchJson('http://x', { budgetMs: 200, throttle: th, throttleInBudget: false, fetchImpl: /** @type {any} */ (async () => res(200, { ok: 1 })) });
  assert.deepEqual(r, { ok: 1 });
});

test('SolanaRpc: repeat reads within the TTL are served from the in-process cache', async () => {
  let n = 0;
  const cfg = getConfig({ SOLANA_RPC_URL: 'http://rpc.test' });
  const rpc = new SolanaRpc(cfg, { fetchImpl: /** @type {any} */ (async () => (n++, res(200, { jsonrpc: '2.0', result: { value: null } }))) });
  await rpc.getMint(JUP);
  const b = await rpc.getMint(JUP);
  assert.equal(n, 1);
  assert.equal(b.meta.cached, true);
  assert.ok(Date.parse(b.meta.at) <= Date.now());
});

test('buildDossier: CoinGecko evidence does not wait for a slow Solana largest-accounts read', async () => {
  const c = makeClients(fcfg, { llmMode: 'none', fetchImpl: noNet });
  const orig = c.rpc.getLargestAccounts.bind(c.rpc);
  c.rpc.getLargestAccounts = async (...a) => (await sleep(800), orig(...a));
  const t = new Timings();
  const d = await buildDossier(JUP, { cg: c.cg, rpc: c.rpc, timings: t, replay: true });
  assert.ok(t.marks.dossier_core < 600, `core evidence at ${t.marks.dossier_core}ms`);
  assert.ok(t.now() >= 800);
  assert.ok(d.ev.rpcLargest, 'slow read still lands when it finishes inside the budget');
});

test('buildDossier: PDA program naming is cut off at its budget and reported as a gap', async () => {
  const c = makeClients(fcfg, { llmMode: 'none', fetchImpl: noNet });
  c.rpc.getSignatures = () => new Promise(() => {}); // never answers
  const t0 = Date.now();
  const d = await buildDossier(JUP, { cg: c.cg, rpc: c.rpc, replay: true, budgets: { rpcMs: 8000, pdaMs: 300 } });
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(d.errors.some((e) => /PDA program naming/.test(e.step) && /budget/.test(e.message)));
  assert.ok(d.facts.holderLabels, 'holders are still labeled (PDAs as program-controlled)');
});

test('risk card: deterministic, cites evidence, fully verified', async () => {
  const c = makeClients(fcfg, { llmMode: 'none', fetchImpl: noNet });
  const d = await buildDossier(JUP, { cg: c.cg, rpc: c.rpc, replay: true });
  const { text, verification } = riskCard(d);
  assert.match(text, /^JUP \(Jupiter\): risk (LOW|MODERATE|ELEVATED|HIGH)/);
  assert.match(text, /mint authority revoked/);
  assert.match(text, /\[E\d+\]/);
  assert.equal(verification.score, 1);
  assert.ok(verification.summary.total >= 5);
});

test('runDueDiligence calls onEvidence with the finished dossier before the memo', async () => {
  const c = makeClients(fcfg, { llmMode: 'none', fetchImpl: noNet });
  let seen = null;
  const r = await runDueDiligence(JUP, { cfg: fcfg, clients: c, onEvidence: (d) => (seen = d.ledger.size) });
  assert.ok(seen && seen >= 10);
  assert.ok(r.verification.score === 1);
});

test('writeMemo: when another tool round would not fit the budget, the next step asks for the answer', async () => {
  const c = makeClients(fcfg, { llmMode: 'none', fetchImpl: noNet });
  const d = await buildDossier(JUP, { cg: c.cg, rpc: c.rpc, replay: true });
  const choices = [];
  const llm = {
    available: true,
    label: 'fake',
    async chat(_m, o) {
      choices.push(o.toolChoice);
      await sleep(150);
      if (o.toolChoice === 'auto') return { content: null, tool_calls: [{ id: 't1', function: { name: 'get_top_holders', arguments: '{}' } }] };
      return { content: `JUP: risk ${d.risk.level}\nfine.`, tool_calls: [] };
    },
  };
  const m = await writeMemo(d, { cg: c.cg, llm: /** @type {any} */ (llm), maxSteps: 6, budgetMs: 250 });
  assert.deepEqual(choices, ['auto', 'none']);
  assert.equal(m.writer, 'fake');
});

test('writeMemo: LLM over budget falls back to the deterministic writer (still verified)', async () => {
  const c = makeClients(fcfg, { llmMode: 'none', fetchImpl: noNet });
  const d = await buildDossier(JUP, { cg: c.cg, rpc: c.rpc, replay: true });
  const cfg = getConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: 'http://llm.test', LLM_MODEL: 'deepseek/x' });
  const hang = /** @type {any} */ ((_u, init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
  const llm = new LlmClient(cfg, { fetchImpl: hang });
  const t0 = Date.now();
  const m = await writeMemo(d, { cg: c.cg, llm, budgetMs: 300 });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(m.writer, 'deterministic');
  assert.equal(m.verification.score, 1);
});

test('thinking switch: off for DeepSeek by default, provider-specific field, retried without it on 400', async () => {
  assert.deepEqual(thinkingParams('https://api.tokenrouter.com/v1', true), { thinking: { type: 'disabled' } });
  assert.deepEqual(thinkingParams('https://openrouter.ai/api/v1', false), { reasoning: { effort: 'low', exclude: true } });
  const bodies = [];
  const cfg = getConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: 'http://llm.test', LLM_MODEL: 'deepseek/x' });
  const fetchImpl = /** @type {any} */ (async (_u, init) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    if (b.thinking) return res(400, { error: { message: 'unknown parameter: thinking' } });
    return res(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  });
  const llm = new LlmClient(cfg, { fetchImpl });
  const out = await llm.chat([{ role: 'user', content: 'x' }]);
  assert.equal(out.content, 'ok');
  assert.ok(bodies[0].thinking && !bodies[1].thinking);
  assert.ok(bodies[0].max_tokens <= 2000);
  assert.equal(new LlmClient(getConfig({ LLM_API_KEY: 'k', LLM_MODEL: 'deepseek/x', LLM_THINKING: 'on' })).thinkingOff('deepseek/x'), false);
});

test('Telegram /dd: ack, then the risk card edited in, then the memo, then the HTML report', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'gt-bot-'));
  const cfg = getConfig({ FIXTURES: '1', TELEGRAM_BOT_TOKEN: '123:TEST', DATA_DIR: dataDir, CACHE_DIR: join(dataDir, 'c') });
  const calls = [];
  const fetchImpl = /** @type {any} */ (async (url, init) => {
    const method = String(url).split('/').pop();
    calls.push({ method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    return res(200, { ok: true, result: method === 'sendMessage' ? { message_id: 100 + calls.length } : true });
  });
  const bot = new TelegramBot({ cfg, clients: makeClients(cfg, { llmMode: 'none', fetchImpl: noNet }), log: () => {}, fetchImpl });
  await bot.handle({ chat: { id: 5 }, text: `/dd ${JUP}` });
  assert.deepEqual(calls.map((c) => c.method), ['sendMessage', 'editMessageText', 'sendMessage', 'sendDocument']);
  assert.match(calls[0].body.text, /Collecting evidence/);
  assert.equal(calls[1].body.message_id, 101);
  assert.match(calls[1].body.text, /Risk card<\/b> · deterministic rules, no AI · (\d+)\/\1 figures verified/);
  assert.match(calls[1].body.text, /JUP \(Jupiter\): risk/);
  assert.match(calls[2].body.text, /Grounding 100%[\s\S]*deterministic writer/);
  assert.ok(bot.lastTimings.marks.first_reply <= bot.lastTimings.marks.memo_sent);
});
