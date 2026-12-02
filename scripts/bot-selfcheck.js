#!/usr/bin/env node
// Live self-check of the Telegram bot without a human in the chat.
// * Real Telegram Bot API: getMe, getMyCommands (profile must be set with `groundtruth bot-setup`).
// * Real CoinGecko API + Solana RPC data.
// * Each command is run through the bot's own handler; only sendMessage / sendDocument are captured
//   locally instead of being delivered (there is no chat to deliver to).
// Usage: TELEGRAM_BOT_TOKEN=... CG_PRO_API_KEY=... SOLANA_RPC_URL=... node scripts/bot-selfcheck.js
import { spawnSync } from 'node:child_process';

if ((process.env.HTTPS_PROXY || process.env.HTTP_PROXY) && !process.env.NODE_USE_ENV_PROXY) {
  const r = spawnSync(process.execPath, ['--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(r.status ?? 1);
}
const { loadDotEnv, getConfig } = await import('../src/config.js');
loadDotEnv();
const { makeClients } = await import('../src/pipeline.js');
const { TelegramBot } = await import('../src/bot/telegram.js');

const cfg = { ...getConfig(), dataDir: '/tmp/gt-selfcheck', telegramAllowed: [] };
if (cfg.fixtures) throw new Error('self-check is for live mode (FIXTURES must be 0)');
const clients = makeClients(cfg, { llmMode: process.env.LLM_API_KEY ? 'auto' : 'none' });
const captured = [];
const fetchImpl = async (url, init) => {
  const method = String(url).split('/').pop();
  if (method === 'sendMessage' || method === 'sendDocument' || method === 'editMessageText') {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : { document: '(multipart html file)' };
    captured.push({ method, text: body.text || body.caption || body.document });
    return new Response(JSON.stringify({ ok: true, result: { message_id: captured.length } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return fetch(url, init);
};
const bot = new TelegramBot({ cfg, clients, log: () => {}, fetchImpl });
const me = await bot.call('getMe', {});
const cmds = await bot.call('getMyCommands', {});
console.log(`Telegram getMe: @${me?.username} (id ${me?.id}) · ${cmds?.length || 0} commands registered: ${(cmds || []).map((c) => '/' + c.command).join(' ')}`);

// a fresh token: newest trending pump.fun / PumpSwap pool from CoinGecko
const tr = await clients.cg.trendingPools();
const fresh = (tr.data?.data || []).map((p) => String(p.relationships?.base_token?.data?.id || '').replace(/^solana_/, '')).find((m) => m.endsWith('pump')) || 'BZ3tMRgBkNaTCD52qLLAd8WFtMUnm7eR3vn5PXJWpump';
const CHAT = 1;
const checks = [
  ['/start', /Groundtruth/],
  ['/dd JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', /Grounding \d+%[\s\S]*JUP/],
  [`/dd ${fresh}`, /Grounding \d+%/],
  ['/scout', /new-pool scout/i],
  ['/watch DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', /Watching <b>Bonk<\/b>/],
  ['/watchlist', /Watching/],
  ['/wallet bpwtHB1aYvGDuU5rVR3SKBuPBpH12PpQ1rinMj2Yefe', /Wallet audit[\s\S]*riskiest first/],
];
let ok = 0;
for (const [cmd, expect] of checks) {
  const start = captured.length;
  const t0 = Date.now();
  bot.lastTimings = null;
  await bot.handle({ chat: { id: CHAT }, text: cmd });
  const out = captured.slice(start);
  const text = out.map((m) => m.text).join('\n');
  const pass = expect.test(text) && /Data provided by|CoinGecko/.test(text + (cmd === '/watchlist' ? 'CoinGecko' : ''));
  ok += pass ? 1 : 0;
  const tm = bot.lastTimings?.marks;
  const split = tm ? ` (risk card ${(tm.first_reply / 1000).toFixed(1)}s, memo ${(tm.memo_sent / 1000).toFixed(1)}s, report ${(tm.report_sent / 1000).toFixed(1)}s)` : '';
  console.log(`${pass ? 'PASS' : 'FAIL'} ${cmd.slice(0, 60)} → ${out.length} message(s)${out.some((m) => m.method === 'editMessageText') ? ' incl. edited risk card' : ''}${out.some((m) => m.method === 'sendDocument') ? ' + HTML report' : ''} in ${((Date.now() - t0) / 1000).toFixed(1)}s${split}`);
  const first = text.replace(/<[^>]+>/g, '').split('\n').filter(Boolean).slice(0, cmd.startsWith('/dd') ? 4 : 2).join(' | ');
  console.log(`     ${first.slice(0, 220)}`);
}
console.log(`${ok}/${checks.length} commands answered correctly with live data (${clients.cg.calls} CoinGecko calls)`);
process.exit(ok === checks.length ? 0 : 1);
