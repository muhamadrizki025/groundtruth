// @ts-check
// Central configuration. Reads process.env (and a local .env file if present, without overriding real env).
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal .env loader (no dependency). Real environment variables always win. */
export function loadDotEnv(path = resolve(ROOT, '.env')) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

const truthy = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());

/**
 * @typedef {object} Config
 * @property {'pro'|'demo'|'keyless'} cgPlan
 * @property {string} cgBaseUrl
 * @property {string|null} cgKeyHeader
 * @property {string} cgKey  never logged, never written to ledger/fixtures
 * @property {number} cgMaxRpm
 * @property {number} cgBudgetMs  max wall time per CoinGecko call incl. retries (0 = unbounded)
 * @property {number} rpcBudgetMs  max wall time per Solana RPC call during /dd evidence collection
 * @property {number} pdaBudgetMs  max wall time for naming PDA holders from recent transactions
 * @property {number} llmBudgetMs  max wall time for the LLM memo before falling back to the deterministic writer
 * @property {'off'|'on'|'auto'} llmThinking  reasoning/thinking mode for the LLM (auto = off for DeepSeek models)
 * @property {boolean} analyst  Analyst/Pro-only endpoints enabled
 * @property {string} solanaRpcUrl
 * @property {string} llmBaseUrl
 * @property {string} llmApiKey
 * @property {string} llmModel  first model of llmModels
 * @property {string[]} llmModels  LLM_MODEL may be a comma-separated fallback list
 * @property {number} llmMaxSteps
 * @property {boolean} fixtures
 * @property {string} fixtureVariant
 * @property {boolean} record
 * @property {string} cacheDir
 * @property {string} dataDir
 * @property {string} telegramToken
 * @property {string[]} telegramAllowed
 * @property {number} watchIntervalMin
 * @property {number} watchLiqDropPct
 * @property {number} watchTop10JumpPp
 * @property {string} scoutChatId
 * @property {number} scoutIntervalMin
 */

/** @returns {Config} */
export function getConfig(env = process.env) {
  // COINGECKO_API_KEY is accepted as an alias for the Pro/Analyst key (common naming; also used when an
  // egress proxy injects the real key and the env var only holds a placeholder).
  const pro = env.CG_PRO_API_KEY || env.COINGECKO_API_KEY || '';
  const demo = env.CG_DEMO_API_KEY || '';
  let plan = (env.CG_PLAN || 'auto').toLowerCase();
  if (plan === 'auto') plan = pro ? 'pro' : demo ? 'demo' : 'keyless';
  if (plan === 'pro' && !pro) throw new Error('CG_PLAN=pro but CG_PRO_API_KEY is empty');
  if (plan === 'demo' && !demo) throw new Error('CG_PLAN=demo but CG_DEMO_API_KEY is empty');
  const cgPlan = /** @type {'pro'|'demo'|'keyless'} */ (plan);
  const analystEnv = (env.CG_ANALYST_FEATURES || 'auto').toLowerCase();
  const fixtures = truthy(env.FIXTURES);
  const analyst = analystEnv === 'auto' ? (cgPlan === 'pro' || fixtures) : truthy(analystEnv);
  return {
    cgPlan,
    cgBaseUrl: cgPlan === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3',
    cgKeyHeader: cgPlan === 'pro' ? 'x-cg-pro-api-key' : cgPlan === 'demo' ? 'x-cg-demo-api-key' : null,
    cgKey: cgPlan === 'pro' ? pro : cgPlan === 'demo' ? demo : '',
    // Analyst plan allows 500 calls/min; stay a little under it
    cgMaxRpm: Number(env.CG_MAX_RPM || (cgPlan === 'pro' ? 400 : 30)),
    cgBudgetMs: Number(env.CG_BUDGET_MS ?? 15_000),
    rpcBudgetMs: Number(env.RPC_BUDGET_MS ?? 8_000),
    pdaBudgetMs: Number(env.PDA_BUDGET_MS ?? 6_000),
    llmBudgetMs: Number(env.LLM_BUDGET_MS ?? 40_000),
    llmThinking: /** @type {'off'|'on'|'auto'} */ (['off', 'on'].includes(String(env.LLM_THINKING).toLowerCase()) ? String(env.LLM_THINKING).toLowerCase() : 'auto'),
    analyst,
    solanaRpcUrl: env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
    llmBaseUrl: (env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    llmApiKey: env.LLM_API_KEY || env.OPENROUTER_API_KEY || '',
    llmModel: (env.LLM_MODEL || 'openai/gpt-4o-mini').split(',')[0].trim(),
    llmModels: (env.LLM_MODEL || 'openai/gpt-4o-mini').split(',').map((x) => x.trim()).filter(Boolean),
    llmMaxSteps: Number(env.LLM_MAX_TOOL_STEPS || 6),
    fixtures,
    fixtureVariant: env.FIXTURE_VARIANT || '',
    record: truthy(env.RECORD),
    cacheDir: env.CACHE_DIR || resolve(ROOT, '.cache'),
    dataDir: env.DATA_DIR || resolve(ROOT, 'data'),
    telegramToken: env.TELEGRAM_BOT_TOKEN || '',
    telegramAllowed: (env.TELEGRAM_ALLOWED_CHAT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    watchIntervalMin: Number(env.WATCH_INTERVAL_MIN || 15),
    watchLiqDropPct: Number(env.WATCH_LIQ_DROP_PCT || 30),
    watchTop10JumpPp: Number(env.WATCH_TOP10_JUMP_PP || 10),
    scoutChatId: env.SCOUT_CHAT_ID || '',
    scoutIntervalMin: Number(env.SCOUT_INTERVAL_MIN || 1440),
  };
}

/** A safe, printable description of the config (no secrets). */
export function describeConfig(c) {
  return {
    coingecko: `${c.cgPlan} (${c.cgBaseUrl})${c.analyst ? ' + analyst endpoints' : ''}`,
    solanaRpc: c.solanaRpcUrl.replace(/([?&](api[-_]?key|key|token)=)[^&]+/i, '$1***').replace(/\/v2\/[A-Za-z0-9_-]{12,}/, '/v2/***'),
    llm: c.llmApiKey ? `${c.llmModels.join(' → ')} @ ${c.llmBaseUrl}` : 'none (deterministic memo writer)',
    mode: c.fixtures ? `FIXTURES (offline replay${c.fixtureVariant ? ', variant=' + c.fixtureVariant : ''})` : 'live',
  };
}
