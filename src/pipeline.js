// @ts-check
// Glue: build clients from config, run due diligence end to end, export JSON + HTML.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeConfig } from './config.js';
import { CoinGecko } from './sources/coingecko.js';
import { SolanaRpc } from './sources/solana.js';
import { fixtureNow } from './sources/fixtures.js';
import { LlmClient } from './agent/llm.js';
import { buildDossier } from './collect/dossier.js';
import { writeMemo } from './agent/agent.js';
import { renderHtml, renderJson } from './report/html.js';
import { noTimings } from './util/timings.js';

/** @param {import('./config.js').Config} cfg */
export function makeClients(cfg, { log = () => {}, llmMode = 'auto', fetchImpl } = {}) {
  const cg = new CoinGecko(cfg, { log, fetchImpl });
  const rpc = new SolanaRpc(cfg, { log, fetchImpl });
  let llm = null;
  if (llmMode === 'fixture') llm = 'fixture';
  else if (llmMode !== 'none' && cfg.llmApiKey) llm = new LlmClient(cfg, { log, fetchImpl });
  return { cg, rpc, llm };
}

export const nowFor = (cfg) => (cfg.fixtures ? Date.parse(fixtureNow()) : Date.now());

/**
 * @param {string} input
 * @param {{cfg:import('./config.js').Config, clients:ReturnType<typeof makeClients>, log?:(s:string)=>void, outDir?:string|null, verifyMode?:'strip'|'flag', timings?:any, onEvidence?:(d:import('./collect/dossier.js').Dossier)=>any}} o
 *   onEvidence: called (and awaited, errors ignored) once the evidence dossier is complete, before the memo is written
 */
export async function runDueDiligence(input, { cfg, clients, log = () => {}, outDir = null, verifyMode = 'strip', timings = noTimings, onEvidence }) {
  let now = nowFor(cfg);
  const dossier = await timings.span('evidence (CoinGecko + RPC)', () => buildDossier(input, { cg: clients.cg, rpc: clients.rpc, log, now, replay: cfg.fixtures, timings, budgets: { rpcMs: cfg.rpcBudgetMs, pdaMs: cfg.pdaBudgetMs } }));
  if (cfg.fixtures) now = Date.parse(dossier.builtAt);
  // early answer runs alongside the memo so a slow Telegram send never delays the LLM
  const early = onEvidence ? Promise.resolve().then(() => onEvidence(dossier)).catch((e) => log(`onEvidence: ${e?.message || e}`)) : null;
  let llm = clients.llm;
  if (llm === 'fixture') {
    try {
      llm = new LlmClient(cfg, { log, script: dossier.mint });
    } catch {
      log(`no recorded or scripted LLM run for ${dossier.mint}; using the deterministic writer`);
      llm = null;
    }
  }
  const m = await timings.span('memo (LLM + verify)', () => writeMemo(dossier, { cg: clients.cg, llm: /** @type {any} */ (llm), maxSteps: cfg.llmMaxSteps, log, verifyMode, timings, budgetMs: cfg.fixtures ? 0 : cfg.llmBudgetMs }));
  if (llm && typeof llm === 'object' && m.writer !== 'deterministic') llm.saveRecording?.(dossier.mint);
  if (early) await early;
  const llmFailures = llm && typeof llm === 'object' ? llm.failures || [] : [];
  const mode = describeConfig(cfg).mode;
  const result = { dossier, ...m, llmFailures, generatedAt: new Date(now).toISOString(), mode, cgCalls: clients.cg.calls };
  const files = {};
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const base = `${(dossier.symbol || 'token').replace(/[^A-Za-z0-9_-]/g, '')}-${dossier.mint.slice(0, 8)}`;
    files.json = join(outDir, `${base}.json`);
    files.html = join(outDir, `${base}.html`);
    writeFileSync(files.json, JSON.stringify(renderJson(result), null, 1));
    writeFileSync(files.html, renderHtml(result));
  }
  return { ...result, files };
}
