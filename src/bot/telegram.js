// @ts-check
// Telegram bot over the plain Bot API (long polling, no dependency).
// Commands: /dd <mint|ticker|url>, /scout, /watch <mint>, /unwatch <mint>, /watchlist, /help
// Background: watchlist re-check every WATCH_INTERVAL_MIN, optional scout brief every SCOUT_INTERVAL_MIN.
import { readFileSync } from 'node:fs';
import { fetchJson } from '../util/http.js';
import { ATTRIBUTION } from '../evidence/links.js';
import { runDueDiligence, nowFor } from '../pipeline.js';
import { runScout } from '../scout/scout.js';
import { WatchStore, takeSnapshot, checkWatchlist } from '../watch/watch.js';
import { normaliseInput } from '../collect/dossier.js';
import { isSolanaAddress } from '../sources/solana.js';
import { auditWallet, classifyInput } from '../wallet/wallet.js';
import { riskCard } from '../report/card.js';
import { Timings } from '../util/timings.js';

const s1 = (ms) => (ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(1)}s`);
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const HELP = `<b>Groundtruth</b>: Solana token due diligence where every number is checked against its source.

/dd &lt;mint, ticker or GeckoTerminal link&gt; - verified risk memo + evidence report
/dd &lt;wallet address&gt; or /wallet &lt;address&gt; - audit every token a wallet holds, riskiest first
/scout - screen the newest Solana pools against safety rules
/watch &lt;mint&gt; - alert me if mint authority comes back, liquidity is pulled or holders concentrate
/unwatch &lt;mint&gt; · /watchlist`;

export const BOT_COMMANDS = [
  { command: 'dd', description: 'Due diligence: /dd <mint, ticker, GeckoTerminal link or wallet>' },
  { command: 'wallet', description: 'Audit every token a wallet holds, riskiest first' },
  { command: 'scout', description: 'Screen the newest Solana pools against safety rules' },
  { command: 'watch', description: 'Alert me on risk changes: /watch <mint>' },
  { command: 'unwatch', description: 'Stop watching a token: /unwatch <mint>' },
  { command: 'watchlist', description: 'Tokens you are watching' },
  { command: 'help', description: 'How Groundtruth works' },
];
export const BOT_SHORT = 'Solana token due diligence where every number is checked against CoinGecko and on-chain data.';
export const BOT_DESCRIPTION = `Groundtruth checks a Solana token before you buy.

/dd <mint, ticker or GeckoTerminal link>: a risk memo where every number cites its source (CoinGecko API or a direct Solana read), a grounding score and an evidence report. Authorities, Token-2022 traps, liquidity, who holds the supply, and whether the dev wallet already sold.

/wallet audits a whole wallet. /scout screens new pools. /watch alerts on risk changes.

Data provided by CoinGecko. Not financial advice.`; // Telegram limit: 512 chars

export class TelegramBot {
  /** @param {{cfg:import('../config.js').Config, clients:any, log?:(s:string)=>void, fetchImpl?:typeof fetch}} o */
  constructor({ cfg, clients, log = console.error, fetchImpl = fetch }) {
    if (!cfg.telegramToken) throw new Error('TELEGRAM_BOT_TOKEN is not set');
    this.cfg = cfg;
    this.clients = clients;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.api = `https://api.telegram.org/bot${cfg.telegramToken}`; // never logged
    this.offset = 0;
    this.store = new WatchStore(cfg.dataDir);
    this.busy = new Set();
    this.running = false;
  }
  async call(method, body) {
    const r = await fetchJson(`${this.api}/${method}`, { init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs: 65_000, retries: 3, fetchImpl: this.fetchImpl });
    return r?.result;
  }
  async send(chat, html) {
    const chunks = [];
    let s = html;
    while (s.length > 3900) {
      const cut = s.lastIndexOf('\n', 3900);
      chunks.push(s.slice(0, cut > 0 ? cut : 3900));
      s = s.slice(cut > 0 ? cut : 3900);
    }
    chunks.push(s);
    for (const c of chunks) await this.call('sendMessage', { chat_id: chat, text: c, parse_mode: 'HTML', disable_web_page_preview: true });
  }
  async sendDocument(chat, path, caption) {
    const fd = new FormData();
    fd.append('chat_id', String(chat));
    fd.append('caption', caption);
    fd.append('parse_mode', 'HTML');
    fd.append('document', new Blob([readFileSync(path)], { type: 'text/html' }), path.split('/').pop());
    await fetchJson(`${this.api}/sendDocument`, { init: { method: 'POST', body: fd }, retries: 2, timeoutMs: 60_000, fetchImpl: this.fetchImpl });
  }
  allowed(chat) {
    return !this.cfg.telegramAllowed.length || this.cfg.telegramAllowed.includes(String(chat));
  }

  async handle(msg) {
    const chat = msg.chat?.id;
    const text = String(msg.text || '').trim();
    if (!chat || !text.startsWith('/')) return;
    if (!this.allowed(chat)) return this.send(chat, 'This bot is private.');
    const [cmdRaw, ...rest] = text.split(/\s+/);
    const cmd = cmdRaw.split('@')[0].toLowerCase();
    const arg = rest.join(' ').trim();
    const key = `${chat}:${cmd}`;
    if (this.busy.has(key)) return this.send(chat, 'Still working on your last request…');
    this.busy.add(key);
    try {
      if (cmd === '/start' || cmd === '/help') return await this.send(chat, HELP + '\n\n' + ATTRIBUTION.telegramHtml);
      if (cmd === '/dd') return await this.dd(chat, arg);
      if (cmd === '/wallet') return await this.wallet(chat, arg);
      if (cmd === '/scout') return await this.scout(chat);
      if (cmd === '/watch') return await this.watch(chat, arg);
      if (cmd === '/unwatch') return await this.send(chat, this.store.remove(arg, chat) ? `Stopped watching <code>${esc(arg)}</code>.` : 'Not on your watchlist.');
      if (cmd === '/watchlist') {
        const l = this.store.list(chat);
        return await this.send(chat, l.length ? '<b>Watching</b>\n' + l.map((x) => `• ${esc(x.last?.symbol || '?')} <code>${esc(x.mint)}</code>`).join('\n') : 'Your watchlist is empty. /watch &lt;mint&gt;');
      }
      return await this.send(chat, HELP);
    } catch (e) {
      this.log(`bot ${cmd}: ${e?.message || e}`);
      await this.send(chat, `Sorry, that failed: ${esc(String(e?.message || e).slice(0, 200))}`);
    } finally {
      this.busy.delete(key);
    }
  }

  async dd(chat, arg) {
    if (!arg) return this.send(chat, 'Usage: /dd &lt;mint address, ticker or GeckoTerminal link&gt;');
    if (isSolanaAddress(arg) && (await classifyInput(arg, this.clients.rpc).catch(() => 'mint')) === 'wallet') return this.wallet(chat, arg);
    // 1) instant ack, 2) deterministic risk card as soon as the evidence is in (edited into the ack),
    // 3) the verified memo, 4) the HTML evidence report last.
    const t = new Timings();
    const hasLlm = !!this.clients.llm;
    const ack = await this.call('sendMessage', { chat_id: chat, text: `Collecting evidence for <code>${esc(arg)}</code>… risk card in a few seconds, ${hasLlm ? 'AI memo' : 'full memo'} after.`, parse_mode: 'HTML', disable_web_page_preview: true }).catch(() => null);
    const onEvidence = async (d) => {
      const { verification: cv } = riskCard(d);
      const html = `⚡ <b>Risk card</b> · deterministic rules, no AI · ${cv.summary.verified}/${cv.summary.total} figures verified${d.ledger.anySynthetic ? '\n⚠️ <b>SYNTHETIC demo data</b>' : ''}\n<pre>${esc(cv.clean)}</pre>\n<i>${hasLlm ? 'AI-written memo' : 'Full memo'} with grounding score follows…</i>\n${ATTRIBUTION.telegramHtml}`;
      const edited = ack?.message_id ? await this.call('editMessageText', { chat_id: chat, message_id: ack.message_id, text: html, parse_mode: 'HTML', disable_web_page_preview: true }).then(() => true, () => false) : false;
      if (!edited) await this.send(chat, html);
      t.mark('first_reply');
    };
    const r = await runDueDiligence(arg, { cfg: this.cfg, clients: this.clients, log: this.log, outDir: `${this.cfg.dataDir}/reports`, timings: t, onEvidence });
    const v = r.verification;
    const writer = r.writer === 'deterministic' ? `deterministic writer${hasLlm ? ' (LLM unavailable this run)' : ''}` : `AI memo · ${r.writer}`;
    const head = `<b>Grounding ${Math.round(v.score * 100)}%</b> (${v.summary.verified}/${v.summary.total} figures verified${v.summary.unverified ? `, ${v.summary.unverified} removed` : ''}${v.summary.miscited + v.summary.uncited ? `, ${v.summary.miscited + v.summary.uncited} citations repaired` : ''}) · ${esc(writer)}${r.dossier.ledger.anySynthetic ? '\n⚠️ <b>SYNTHETIC demo data</b>' : ''}`;
    await this.send(chat, `${head}\n\n<pre>${esc(v.clean)}</pre>\n${ATTRIBUTION.telegramHtml}`);
    t.mark('memo_sent');
    if (r.files.html) await this.sendDocument(chat, r.files.html, `Evidence report: every [E#] links to its source. ${ATTRIBUTION.telegramHtml}`);
    t.mark('report_sent');
    const m = t.marks;
    this.lastTimings = t.toJSON();
    this.log(`dd ${r.dossier.symbol || r.dossier.mint}: first reply ${s1(m.first_reply)}, memo ${s1(m.memo_sent)}, report ${s1(m.report_sent)} (evidence ${s1(t.stages[0]?.ms)}, LLM ${s1(t.stages[1]?.ms)}, grounding ${Math.round(v.score * 100)}%)`);
  }

  async wallet(chat, arg) {
    if (!isSolanaAddress(arg)) return this.send(chat, 'Usage: /wallet &lt;Solana wallet address&gt;');
    await this.send(chat, `Reading every token held by <code>${esc(arg)}</code> from Solana and checking the largest positions…`);
    const w = await auditWallet(arg, { cg: this.clients.cg, rpc: this.clients.rpc, log: this.log, now: nowFor(this.cfg), outDir: `${this.cfg.dataDir}/reports` });
    const v = w.verification;
    await this.send(chat, `<b>Wallet audit</b> · grounding ${Math.round(v.score * 100)}% (${v.summary.verified}/${v.summary.total} figures verified)${w.synthetic ? '\n⚠️ <b>SYNTHETIC demo data</b>' : ''}\n\n<pre>${esc(v.clean)}</pre>\n${ATTRIBUTION.telegramHtml}`);
    if (w.files?.html) await this.sendDocument(chat, w.files.html, `Wallet report with links to every position's evidence. ${ATTRIBUTION.telegramHtml}`);
  }

  async scout(chat) {
    await this.send(chat, 'Screening the newest Solana pools…');
    const s = await runScout({ cg: this.clients.cg, rpc: this.clients.rpc, log: this.log, now: nowFor(this.cfg) });
    await this.send(chat, `<pre>${esc(s.verification.clean)}</pre>\n<i>Grounding ${Math.round(s.verification.score * 100)}%</i>\n${ATTRIBUTION.telegramHtml}`);
  }

  async watch(chat, arg) {
    const n = normaliseInput(arg);
    if (n.kind !== 'address' || !isSolanaAddress(n.value)) return this.send(chat, 'Usage: /watch &lt;mint address&gt;');
    const cur = await takeSnapshot(n.value, this.clients);
    this.store.add(n.value, chat, cur.snap);
    const s = cur.snap;
    await this.send(chat, `Watching <b>${esc(s.symbol || '?')}</b> <code>${esc(n.value)}</code> every ${this.cfg.watchIntervalMin} min.\nBaseline: mint authority ${s.mintAuthority ? 'LIVE' : 'revoked'}, freeze ${s.freezeAuthority ? 'LIVE' : 'revoked'}, liquidity $${s.liquidityUsd?.toLocaleString('en-US') ?? 'n/a'}, top-10 ${s.top10Pct ?? 'n/a'}%.\nAlerts: authority re-enabled, liquidity -${this.cfg.watchLiqDropPct}%, top-10 +${this.cfg.watchTop10JumpPp} pp.\n${ATTRIBUTION.telegramHtml}`);
  }

  async watchTick() {
    const alerts = await checkWatchlist(this.store, { ...this.clients, thresholds: { liqDropPct: this.cfg.watchLiqDropPct, top10JumpPp: this.cfg.watchTop10JumpPp }, log: this.log });
    for (const a of alerts) for (const chat of a.chats) await this.send(chat, `🚨 <b>${esc(a.symbol || '?')}</b> risk change\n<code>${esc(a.mint)}</code>\n<pre>${esc(a.text)}</pre>\n${ATTRIBUTION.telegramHtml}`).catch((e) => this.log(`alert send: ${e.message}`));
  }

  /** Bot profile shown in Telegram: command menu, description, short description. Idempotent. */
  async setupProfile() {
    await this.call('setMyCommands', { commands: BOT_COMMANDS });
    await this.call('setMyDescription', { description: BOT_DESCRIPTION });
    await this.call('setMyShortDescription', { short_description: BOT_SHORT });
    return this.call('getMe', {});
  }

  async start() {
    this.running = true;
    await this.setupProfile().catch((e) => this.log(`profile setup skipped: ${String(e?.message || e).replace(this.cfg.telegramToken, '***')}`));
    const me = await this.call('getMe', {});
    this.log(`telegram bot @${me?.username} running (long polling)`);
    const watchTimer = setInterval(() => this.watchTick().catch((e) => this.log(`watch tick: ${e.message}`)), this.cfg.watchIntervalMin * 60_000);
    const scoutTimer = this.cfg.scoutChatId ? setInterval(() => this.scout(this.cfg.scoutChatId).catch((e) => this.log(`scheduled scout: ${e.message}`)), this.cfg.scoutIntervalMin * 60_000) : null;
    while (this.running) {
      try {
        const ups = (await this.call('getUpdates', { offset: this.offset, timeout: 50, allowed_updates: ['message'] })) || [];
        for (const u of ups) {
          this.offset = u.update_id + 1;
          if (u.message) this.handle(u.message); // not awaited: one slow /dd must not block others
        }
      } catch (e) {
        this.log(`getUpdates: ${String(e?.message || e).replace(this.cfg.telegramToken, '***')}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    clearInterval(watchTimer);
    if (scoutTimer) clearInterval(scoutTimer);
  }
}
