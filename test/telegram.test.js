// Telegram bot command handling with a mocked Bot API (no network, FIXTURES data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig } from '../src/config.js';
import { makeClients } from '../src/pipeline.js';
import { TelegramBot } from '../src/bot/telegram.js';

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'gt-bot-'));
  const cfg = getConfig({ FIXTURES: '1', TELEGRAM_BOT_TOKEN: '123:TEST', DATA_DIR: dataDir, CACHE_DIR: join(dataDir, 'c') });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const method = String(url).split('/').pop();
    calls.push({ method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
    return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, result: method === 'getMe' ? { username: 'test' } : true }), headers: { get: () => null } };
  };
  const clients = makeClients(cfg, { llmMode: 'none', fetchImpl: /** @type {any} */ (async () => { throw new Error('no network'); }) });
  const bot = new TelegramBot({ cfg, clients, log: () => {}, fetchImpl: /** @type {any} */ (fetchImpl) });
  return { bot, calls };
}

test('/dd sends a verified memo with attribution and the HTML evidence report', async () => {
  const { bot, calls } = setup();
  await bot.handle({ chat: { id: 42 }, text: '/dd JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' });
  const texts = calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text).join('\n');
  assert.match(texts, /Grounding 100%/);
  assert.match(texts, /Data provided by <a href="https:\/\/www\.coingecko\.com/);
  assert.ok(calls.some((c) => c.method === 'sendDocument'));
  assert.ok(!JSON.stringify(calls).includes('123:TEST'), 'token must never appear in payloads');
});

test('/watch stores a baseline; /watchlist lists it; /unwatch removes it', async () => {
  const { bot, calls } = setup();
  await bot.handle({ chat: { id: 7 }, text: '/watch SYNDEMoCaLmMint1111111111111111111111111pump' });
  assert.equal(bot.store.list('7').length, 1);
  await bot.handle({ chat: { id: 7 }, text: '/watchlist' });
  assert.match(calls.at(-1).body.text, /SYNCALM/);
  await bot.handle({ chat: { id: 7 }, text: '/unwatch SYNDEMoCaLmMint1111111111111111111111111pump' });
  assert.equal(bot.store.list('7').length, 0);
});

test('watch tick pushes alerts when the snapshot changes', async () => {
  const { bot, calls } = setup();
  await bot.handle({ chat: { id: 9 }, text: '/watch SYNDEMoCaLmMint1111111111111111111111111pump' });
  bot.clients = makeClients({ ...bot.cfg, fixtureVariant: 'after' }, { llmMode: 'none' });
  await bot.watchTick();
  const alert = calls.filter((c) => c.method === 'sendMessage').at(-1).body.text;
  assert.match(alert, /Mint authority is now LIVE/);
  assert.match(alert, /Liquidity fell/);
});

test('allow-list blocks other chats', async () => {
  const { bot, calls } = setup();
  bot.cfg = { ...bot.cfg, telegramAllowed: ['1'] };
  await bot.handle({ chat: { id: 2 }, text: '/dd BONK' });
  assert.match(calls.at(-1).body.text, /private/);
});

test('bot profile: command menu, description within Telegram limits', async () => {
  const { BOT_COMMANDS, BOT_DESCRIPTION, BOT_SHORT } = await import('../src/bot/telegram.js');
  assert.ok(BOT_DESCRIPTION.length <= 512, `description ${BOT_DESCRIPTION.length} > 512`);
  assert.ok(BOT_SHORT.length <= 120);
  for (const c of BOT_COMMANDS) assert.match(c.command, /^[a-z0-9_]{1,32}$/);
  const { bot, calls } = setup();
  await bot.setupProfile();
  assert.deepEqual(calls.map((c) => c.method).slice(0, 3), ['setMyCommands', 'setMyDescription', 'setMyShortDescription']);
});
