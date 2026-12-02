// Wallet audit: SPL + Token-2022 holdings read from Solana, priced by CoinGecko, ranked by risk.
// Offline: recorded real responses (wallet bpwtHB1a…, an active BONK/JUP trader, 2 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig } from '../src/config.js';
import { makeClients, nowFor } from '../src/pipeline.js';
import { auditWallet, classifyInput, holdingsFromAccounts } from '../src/wallet/wallet.js';
import { TelegramBot } from '../src/bot/telegram.js';

const WALLET = 'bpwtHB1aYvGDuU5rVR3SKBuPBpH12PpQ1rinMj2Yefe';
const cfg = getConfig({ FIXTURES: '1', CACHE_DIR: '/tmp/gt-test-cache' });
const noNet = /** @type {any} */ (async () => {
  throw new Error('network used in fixtures mode');
});
const clients = () => makeClients(cfg, { llmMode: 'none', fetchImpl: noNet });

test('holdingsFromAccounts aggregates by mint and drops zero balances', () => {
  const acct = (mint, ui) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmountString: String(ui), decimals: 6 } } } } } });
  const h = holdingsFromAccounts([{ program: 'spl-token', value: [acct('A', 1), acct('A', 2), acct('B', 0)] }, { program: 'token-2022', value: [acct('C', 5)] }]);
  assert.deepEqual(h.map((x) => [x.mint, x.amount, x.accounts, x.program]), [['A', 3, 2, 'spl-token'], ['C', 5, 1, 'token-2022']]);
});

test('classifyInput tells a mint from a wallet using the account read from Solana', async () => {
  const c = clients();
  assert.equal(await classifyInput('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', c.rpc), 'mint');
  assert.equal(await classifyInput(WALLET, c.rpc), 'wallet');
  assert.equal(await classifyInput('not an address', c.rpc), 'other');
});

test('auditWallet: positions ranked riskiest first, issuer-controlled tokenized stock not a red flag, memo 100% grounded', async () => {
  const c = clients();
  const out = mkdtempSync(join(tmpdir(), 'gt-wallet-'));
  const w = await auditWallet(WALLET, { cg: c.cg, rpc: c.rpc, now: nowFor(cfg), outDir: out });
  assert.equal(w.holdings.length, 11);
  assert.ok(w.rows.length >= 3);
  const order = { HIGH: 0, ELEVATED: 1, MODERATE: 2, LOW: 3, UNKNOWN: 4 };
  for (let i = 1; i < w.rows.length; i++) assert.ok(order[w.rows[i - 1].level] <= order[w.rows[i].level]);
  const ttwo = w.rows.find((r) => r.d?.symbol === 'TTWO');
  assert.ok(ttwo, 'tokenized stock checked');
  assert.ok(!ttwo.red.some((f) => /AUTHORITY|T22_/.test(f.code)), 'authorities on a CoinGecko "Tokenized Stocks" asset are context, not red flags');
  assert.match(ttwo.d.risk.issuer_controlled, /Tokenized/);
  assert.equal(w.verification.score, 1, JSON.stringify(w.verification.claims.filter((x) => x.status !== 'verified')));
  assert.ok(existsSync(w.files.html));
  const html = readFileSync(w.files.html, 'utf8');
  assert.match(html, /Data provided by <a href="https:\/\/www\.coingecko\.com/);
  assert.match(html, /full report/);
});

test('Telegram /dd with a wallet address routes to the wallet audit', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'gt-bot-'));
  const bcfg = getConfig({ FIXTURES: '1', TELEGRAM_BOT_TOKEN: '123:TEST', DATA_DIR: dataDir, CACHE_DIR: join(dataDir, 'c') });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ method: String(url).split('/').pop(), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
    return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, result: true }), headers: { get: () => null } };
  };
  const bot = new TelegramBot({ cfg: bcfg, clients: makeClients(bcfg, { llmMode: 'none', fetchImpl: noNet }), log: () => {}, fetchImpl: /** @type {any} */ (fetchImpl) });
  await bot.handle({ chat: { id: 5 }, text: `/dd ${WALLET}` });
  const texts = calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text).join('\n');
  assert.match(texts, /Wallet audit/);
  assert.match(texts, /Positions, riskiest first/);
  assert.ok(calls.some((c) => c.method === 'sendDocument'));
});
