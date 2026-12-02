#!/usr/bin/env node
// @ts-check
// Groundtruth CLI.
//   groundtruth dd <mint|ticker|url> [--out DIR] [--llm auto|none|fixture] [--flag] [--json]
//   groundtruth scout [--out DIR] [--max-age H] [--min-liq USD] [--min-tx N] [--max-top10 PCT]
//   groundtruth wallet <address> [--max N] [--out DIR]   (audit every token a wallet holds)
//   groundtruth watch add <mint> | watch check | watch list
//   groundtruth watch-demo          (offline: shows alerts between two fixture snapshots)
//   groundtruth bot                 (Telegram long polling)
//   groundtruth config              (print effective config, no secrets)
import { spawnSync } from 'node:child_process';

// Node's fetch ignores HTTP(S)_PROXY unless NODE_USE_ENV_PROXY=1 (Node >= 22.21). Re-exec once if needed.
if ((process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY) && !process.env.NODE_USE_ENV_PROXY) {
  const r = spawnSync(process.execPath, ['--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(r.status ?? 1);
}

const { loadDotEnv, getConfig, describeConfig } = await import('../src/config.js');
loadDotEnv();
const { makeClients, runDueDiligence, nowFor } = await import('../src/pipeline.js');
const { runScout } = await import('../src/scout/scout.js');
const { WatchStore, takeSnapshot, diffSnapshots, checkWatchlist } = await import('../src/watch/watch.js');
const { ATTRIBUTION } = await import('../src/evidence/links.js');
const { auditWallet, classifyInput } = await import('../src/wallet/wallet.js');
const { isSolanaAddress } = await import('../src/sources/solana.js');

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--') && !['flag', 'json', 'quiet', 'timings'].includes(k)) {
      flags[k] = next;
      i++;
    } else flags[k] = true;
  } else pos.push(a);
}
const quiet = !!flags.quiet;
const log = (s) => {
  if (!quiet) process.stderr.write(`\x1b[2m· ${s}\x1b[0m\n`);
};
const C = { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', bold: '\x1b[1m', dim: '\x1b[2m', off: '\x1b[0m' };

async function main() {
  const cmd = pos[0];
  const cfg = getConfig();
  if (!cmd || cmd === 'help' || flags.help) return usage();
  if (cmd === 'config') return console.log(JSON.stringify(describeConfig(cfg), null, 2));
  const clients = makeClients(cfg, { log, llmMode: flags.llm || 'auto' });
  log(`mode ${describeConfig(cfg).mode} · CoinGecko ${describeConfig(cfg).coingecko} · LLM ${flags.llm === 'fixture' ? 'scripted fixture' : describeConfig(cfg).llm}`);

  if (cmd === 'wallet' || (cmd === 'dd' && isSolanaAddress(pos[1] || '') && (await classifyInput(pos[1], clients.rpc).catch(() => 'mint')) === 'wallet')) {
    const wallet = pos[1];
    if (!wallet) return usage();
    if (cmd === 'dd') log(`${wallet} is a wallet, not a token mint: auditing every token it holds`);
    const w = await auditWallet(wallet, { cg: clients.cg, rpc: clients.rpc, log, now: nowFor(cfg), maxTokens: Number(flags.max || 8), outDir: flags.out || 'out' });
    if (flags.json) return console.log(JSON.stringify({ files: w.files, score: w.verification.score, at_risk_usd: w.atRiskUsd, total_usd: w.totalUsd }));
    if (w.synthetic) console.log(`${C.yellow}${C.bold}⚠ SYNTHETIC FIXTURE DATA${C.off}`);
    console.log(`\n${w.verification.clean}\n`);
    const v = w.verification;
    console.log(`${C.bold}Grounding ${Math.round(v.score * 100)}%${C.off} · ${v.summary.verified}/${v.summary.total} figures verified · ${w.rows.length} positions deep-checked`);
    console.log(`${C.dim}report: ${w.files?.html} · per-token reports in ${flags.out || 'out'}/${C.off}`);
    console.log(`${C.dim}${ATTRIBUTION.plain}${C.off}`);
    return;
  }
  if (cmd === 'dd') {
    const input = pos.slice(1).join(' ');
    if (!input) return usage();
    const { Timings } = await import('../src/util/timings.js');
    const timings = flags.timings ? new Timings() : undefined;
    const r = await runDueDiligence(input, { cfg, clients, log, outDir: flags.out || 'out', verifyMode: flags.flag ? 'flag' : 'strip', timings });
    if (timings) process.stderr.write(timings.format(40) + '\n');
    if (flags.json) return console.log(JSON.stringify({ files: r.files, score: r.verification.score, summary: r.verification.summary, risk: r.dossier.risk.level }));
    const v = r.verification;
    const col = v.score >= 0.95 ? C.green : v.score >= 0.8 ? C.yellow : C.red;
    if (r.dossier.ledger.anySynthetic) console.log(`${C.yellow}${C.bold}⚠ SYNTHETIC FIXTURE DATA (demo, not real market data)${C.off}`);
    console.log(`\n${v.clean}\n`);
    console.log(`${C.bold}Grounding ${col}${Math.round(v.score * 100)}%${C.off}${C.bold}${C.off} · ${v.summary.verified}/${v.summary.total} figures verified · ${v.summary.miscited + v.summary.uncited} citations repaired · ${v.summary.unverified} removed · writer: ${r.writer}`);
    for (const c of v.claims.filter((c) => c.status !== 'verified')) console.log(`  ${c.status === 'unverified' ? C.red : C.yellow}${c.status.padEnd(10)}${C.off} "${c.text}" ${C.dim}${c.reason}${C.off}`);
    const dis = r.dossier.crosscheck.checks.filter((c) => c.status === 'disagree');
    if (dis.length) console.log(`${C.red}${C.bold}Cross-check disagreements:${C.off} ${dis.map((c) => c.check).join(', ')}`);
    console.log(`${C.dim}${r.dossier.ledger.size} evidence entries · ${r.cgCalls} live CoinGecko calls · report: ${r.files.html} · json: ${r.files.json}${C.off}`);
    console.log(`${C.dim}${ATTRIBUTION.plain}${C.off}`);
    return;
  }
  if (cmd === 'scout') {
    const rules = {};
    if (flags['max-age']) rules.maxAgeHours = Number(flags['max-age']);
    if (flags['min-liq']) rules.minLiquidityUsd = Number(flags['min-liq']);
    if (flags['min-tx']) rules.minTx24h = Number(flags['min-tx']);
    if (flags['max-top10']) rules.maxTop10Pct = Number(flags['max-top10']);
    const s = await runScout({ cg: clients.cg, rpc: clients.rpc, rules, log, now: nowFor(cfg) });
    if (s.ledger.anySynthetic) console.log(`${C.yellow}${C.bold}⚠ SYNTHETIC FIXTURE DATA${C.off}`);
    console.log(`\n${s.verification.clean}\n`);
    console.log(`${C.bold}Grounding ${Math.round(s.verification.score * 100)}%${C.off} (${s.verification.summary.verified}/${s.verification.summary.total}) · source: ${s.source} · ${s.ledger.size} evidence entries`);
    if (flags.out) {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(flags.out, { recursive: true });
      const f = `${flags.out}/scout-${s.at.slice(0, 16).replace(/[:T]/g, '-')}.json`;
      writeFileSync(f, JSON.stringify({ schema: 'groundtruth.scout/v1', at: s.at, source: s.source, rules: s.rules, brief: s.verification.clean, verification: { score: s.verification.score, summary: s.verification.summary }, passed: s.passed.map((x) => ({ token: x.token, pool: x.pool.pool_address, symbol: x.info?.symbol })), dropped: s.dropped.map((x) => ({ token: x.token, pool: x.pool.pool_address, reasons: x.reasons })), attribution: ATTRIBUTION.text, evidence: s.ledger.entries }, null, 1));
      console.log(`${C.dim}saved ${f}${C.off}`);
    }
    console.log(`${C.dim}${ATTRIBUTION.plain}${C.off}`);
    return;
  }
  if (cmd === 'watch') {
    const store = new WatchStore(cfg.dataDir);
    const sub = pos[1];
    if (sub === 'add' && pos[2]) {
      const cur = await takeSnapshot(pos[2], clients);
      store.add(pos[2], 'cli', cur.snap);
      return console.log(`watching ${cur.snap.symbol || '?'} ${pos[2]}`, cur.snap);
    }
    if (sub === 'list') return console.log(store.list());
    if (sub === 'check') {
      const alerts = await checkWatchlist(store, { ...clients, thresholds: { liqDropPct: cfg.watchLiqDropPct, top10JumpPp: cfg.watchTop10JumpPp }, log });
      if (!alerts.length) console.log('no risk changes');
      for (const a of alerts) console.log(`\n${C.red}${C.bold}${a.symbol} ${a.mint}${C.off}\n${a.text}`);
      return;
    }
    return usage();
  }
  if (cmd === 'watch-demo') {
    if (!cfg.fixtures) throw new Error('watch-demo replays two fixture snapshots; run with FIXTURES=1');
    const mint = pos[1] || 'SYNDEMoCaLmMint1111111111111111111111111pump';
    const before = await takeSnapshot(mint, clients);
    console.log(`baseline ${before.snap.symbol}:`, JSON.stringify(before.snap));
    const cfgAfter = { ...cfg, fixtureVariant: 'after' };
    const after = await takeSnapshot(mint, makeClients(cfgAfter, { log }));
    const d = diffSnapshots(before.snap, after, { liqDropPct: cfg.watchLiqDropPct, top10JumpPp: cfg.watchTop10JumpPp });
    console.log(`${C.yellow}${C.bold}⚠ SYNTHETIC FIXTURE DATA${C.off}\n${C.red}${C.bold}${d.alerts.length} alert(s)${C.off}\n${d.text}\n${C.dim}grounding ${Math.round(d.verification.score * 100)}% · ${ATTRIBUTION.plain}${C.off}`);
    return;
  }
  if (cmd === 'bot-setup') {
    const { TelegramBot } = await import('../src/bot/telegram.js');
    const me = await new TelegramBot({ cfg, clients, log: (s) => console.error(s) }).setupProfile();
    return console.log(`bot @${me?.username}: commands, description and short description set`);
  }
  if (cmd === 'bot') {
    const { TelegramBot } = await import('../src/bot/telegram.js');
    return new TelegramBot({ cfg, clients, log: (s) => console.error(s) }).start();
  }
  usage();
}

function usage() {
  console.log(`Groundtruth: Solana token due diligence with verified numbers

  groundtruth dd <mint|ticker|GeckoTerminal url> [--out DIR] [--llm auto|none|fixture] [--flag] [--json]
  groundtruth wallet <address> [--max N]   audit every SPL token a wallet holds, riskiest first
                                (dd <wallet address> does the same)
  groundtruth scout [--out DIR] [--max-age HOURS] [--min-liq USD] [--min-tx N] [--max-top10 PCT]
  groundtruth watch add <mint> | watch check | watch list
  groundtruth watch-demo        offline alert demo (FIXTURES=1)
  groundtruth bot               Telegram bot (TELEGRAM_BOT_TOKEN)
  groundtruth bot-setup         set the bot's command menu and description
  groundtruth config            show effective config (no secrets)

Offline demo: FIXTURES=1 groundtruth dd JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN
${ATTRIBUTION.plain}`);
}

main().catch((e) => {
  console.error(`${C.red}error:${C.off} ${e?.message || e}`);
  process.exit(1);
});
