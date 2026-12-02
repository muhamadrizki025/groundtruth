// @ts-check
// Agent loop. The deterministic collector has already filled the ledger with the core dossier;
// the LLM may call tools to dig deeper (each call adds ledger entries), then writes a memo in which
// every figure carries [E#]. The verifier then checks every number. If the LLM is unavailable or fails,
// the deterministic memo writer is used instead.
import { links } from '../evidence/links.js';
import { PlanRestrictedError } from '../sources/coingecko.js';
import * as X from '../collect/extract.js';
import { writeFallbackMemo } from './fallback.js';
import { verifyMemo } from '../verify/verifier.js';
import { noTimings } from '../util/timings.js';

export const TOOLS = [
  fn('get_pool_ohlcv', 'OHLCV candles for a Solana pool (USD). Use for price action over other windows.', { pool_address: s('pool address'), timeframe: { type: 'string', enum: ['day', 'hour', 'minute'] }, aggregate: { type: 'integer', description: 'day:1; hour:1,4,12; minute:1,5,15' }, limit: { type: 'integer', description: 'candles, max 1000' } }, ['pool_address', 'timeframe']),
  fn('get_pool_trades', 'Latest trades in a pool (up to 300), optionally only trades above a USD size. Use to spot whales/dumps.', { pool_address: s('pool address'), min_usd: { type: 'number' } }, ['pool_address']),
  fn('get_pool', 'Current stats for one pool (liquidity, volume, price change, buys/sells, age, community reports).', { pool_address: s('pool address') }, ['pool_address']),
  fn('get_token_trades', 'Latest trades for the token across ALL pools (Analyst plan).', { min_usd: { type: 'number' } }, []),
  fn('get_top_holders', 'Top wallet holders of the token with % of supply (Analyst plan).', { count: { type: 'integer', description: '10-50' } }, []),
  fn('get_onchain_price', 'Current on-chain USD price, 24h change, volume and reserve for one or more Solana token addresses (compare with peers).', { addresses: { type: 'array', items: { type: 'string' } } }, ['addresses']),
  fn('get_coin_insights', 'CoinGecko AI coin insights (recent news-style notes) for the token, if listed (Analyst plan).', {}, []),
];

function fn(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}
function s(description) {
  return { type: 'string', description };
}

const SYSTEM = `You are Groundtruth, a Solana token due-diligence analyst. You write for a memecoin trader or a Telegram community admin deciding in two minutes whether a token is safe to touch.
HARD RULES
1. Every number you write MUST come from an evidence entry and be followed by its id in square brackets, e.g. "liquidity $1.2M [E2]". Copy numbers as they appear in the evidence, rounded at most to 3 significant digits. Use K/M/B suffixes and % exactly like that.
2. Do not compute new numbers yourself (no sums, ratios or differences). If you need a ratio, use one from a "Derived" entry.
3. If a fact is missing, say it is unavailable. Never guess. No price predictions, no financial advice, no "partnership" claims.
4. A deterministic verifier will delete any number it cannot match to the cited entry. Unsupported numbers cost you credibility.
5. If CoinGecko and the chain disagree, the chain (solana-rpc entries) is current; say so explicitly.
MEMO FORMAT (plain text, max ~220 words):
Line 1: "<SYMBOL>: risk <LEVEL>" using the level given.
Line 2: one-sentence verdict.
Then 4-8 bullets: the facts that matter most for safety (authorities, liquidity depth, holder concentration, trading pattern, cross-check disagreements), each with [E#].
Last line: "Check next:" one concrete thing a human should verify.
You may call tools first (at most a few) when something important is unclear, e.g. large trades, other pools, longer price history.`;

/** Compact evidence view for the prompt. */
export function evidenceDigest(ledger) {
  return ledger.entries.map((e) => {
    const f = {};
    for (const [k, v] of Object.entries(e.fields)) {
      if (v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
      f[k] = Array.isArray(v) ? v.slice(0, 6) : v;
    }
    return { id: e.id, source: e.source, title: e.title, fields: f };
  });
}

/**
 * Execute one tool call; records ledger entries; returns a JSON-able result for the model.
 * @param {import('../collect/dossier.js').Dossier} d
 */
export async function runTool(d, name, args, { cg }) {
  const L = d.ledger;
  const meta = (m) => ({ endpoint: m.endpoint, params: m.params, at: m.at, synthetic: m.synthetic, cached: m.cached });
  try {
    switch (name) {
      case 'get_pool_ohlcv': {
        const tf = ['day', 'hour', 'minute'].includes(args.timeframe) ? args.timeframe : 'hour';
        const agg = Number(args.aggregate || 1);
        const r = await cg.poolOhlcv(args.pool_address, tf, agg, Math.min(Number(args.limit || 100), 1000));
        const f = X.extractOhlcv(r.data, tf, agg);
        const e = L.add({ source: 'geckoterminal', ...meta(r.meta), title: `OHLCV ${agg}${tf} for pool ${short(args.pool_address)}`, fields: { pool_address: args.pool_address, ...f }, links: [links.gtPool(args.pool_address)] });
        return { evidence_id: e.id, fields: e.fields };
      }
      case 'get_pool_trades': {
        const r = await cg.poolTrades(args.pool_address, Number(args.min_usd || 0));
        const f = X.extractTrades(r.data);
        const e = L.add({ source: 'geckoterminal', ...meta(r.meta), title: `Trades${args.min_usd ? ` above $${args.min_usd}` : ''} in pool ${short(args.pool_address)}`, fields: { pool_address: args.pool_address, ...f }, links: [links.gtPool(args.pool_address)] });
        return { evidence_id: e.id, fields: e.fields };
      }
      case 'get_pool': {
        const r = await cg.pool(args.pool_address);
        const f = X.extractPool(r.data?.data, d.mint);
        const e = L.add({ source: 'geckoterminal', ...meta(r.meta), title: `Pool ${f.pool_name || short(args.pool_address)}`, fields: f, links: [links.gtPool(args.pool_address)] });
        return { evidence_id: e.id, fields: e.fields };
      }
      case 'get_token_trades': {
        const r = await cg.tokenTrades(d.mint, Number(args.min_usd || 0));
        const f = X.extractTrades(r.data);
        const e = L.add({ source: 'geckoterminal', ...meta(r.meta), title: `Token trades across all pools${args.min_usd ? ` above $${args.min_usd}` : ''}`, fields: f, links: [links.gtToken(d.mint)] });
        return { evidence_id: e.id, fields: e.fields };
      }
      case 'get_top_holders': {
        const r = await cg.topHolders(d.mint, Math.max(10, Math.min(Number(args.count || 20), 50)));
        const f = X.extractTopHolders(r.data);
        const { _holders, ...fields } = f;
        const e = L.add({ source: 'geckoterminal', ...meta(r.meta), title: 'Top holders', fields, links: [links.solscanHolders(d.mint)] });
        return { evidence_id: e.id, fields: e.fields, holders: _holders };
      }
      case 'get_onchain_price': {
        const addrs = [].concat(args.addresses || []).slice(0, 10);
        const r = await cg.onchainPrice(addrs);
        const a = r.data?.data?.attributes || {};
        const out = [];
        for (const addr of addrs) {
          const e = L.add({
            source: 'geckoterminal', ...meta(r.meta), title: `On-chain price ${short(addr)}`,
            fields: { address: addr, price_usd: num(a.token_prices?.[addr]), market_cap_usd: num(a.market_cap_usd?.[addr]), volume_24h_usd: num(a.h24_volume_usd?.[addr]), price_change_24h_pct: num(a.h24_price_change_percentage?.[addr]), liquidity_usd: num(a.total_reserve_in_usd?.[addr]) },
            links: [links.gtToken(addr)],
          });
          out.push({ evidence_id: e.id, fields: e.fields });
        }
        return out;
      }
      case 'get_coin_insights': {
        const id = d.facts.coin?.coin_id;
        if (!id) return { error: 'token is not listed on CoinGecko; no insights' };
        const r = await cg.insights(id);
        const ins = X.extractInsights(r.data);
        const e = L.add({ source: 'coingecko', ...meta(r.meta), title: 'CoinGecko AI coin insights', fields: { insights_count: ins.length, titles: ins.map((i) => i.title) }, links: [links.cgCoin(id)] });
        return { evidence_id: e.id, insights: ins };
      }
      default:
        return { error: `unknown tool ${name}` };
    }
  } catch (e) {
    return { error: e instanceof PlanRestrictedError ? 'not available on the current CoinGecko plan' : String(e?.message || e).slice(0, 200) };
  }
}

const num = (v) => (v === undefined || v === null ? null : Number(v));
const short = (a) => (a ? `${String(a).slice(0, 4)}…${String(a).slice(-4)}` : '?');

/**
 * Write and verify the memo for a dossier.
 * @param {import('../collect/dossier.js').Dossier} d
 * @param {{cg:any, llm?:import('./llm.js').LlmClient|null, maxSteps?:number, log?:(s:string)=>void, verifyMode?:'strip'|'flag'}} deps
 */
export async function writeMemo(d, { cg, llm, maxSteps = 6, log = () => {}, verifyMode = 'strip', timings = noTimings, budgetMs = 0 }) {
  const trace = [];
  const deadline = budgetMs ? Date.now() + budgetMs : Infinity;
  let lastStepMs = 0;
  let forceFinal = false;
  let memo = null;
  let writer = 'deterministic';
  if (llm?.available) {
    try {
      const messages = [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: JSON.stringify({
            task: `Due-diligence memo for Solana token ${d.symbol || ''} mint ${d.mint}`,
            risk_level: d.risk.level,
            risk_flags: d.risk.flags.map((f) => ({ severity: f.severity, text: f.text })),
            cross_check: d.crosscheck.checks.map((c) => ({ check: c.check, status: c.status, coingecko: c.coingecko, chain: c.chain, note: c.note, evidence: c.evidence })),
            main_pool: d.facts.top?.pool_address || null,
            gaps: [...d.errors.map((e) => e.step), ...d.skipped.map((s) => s.step)],
            evidence: evidenceDigest(d.ledger),
          }),
        },
      ];
      for (let step = 0; step <= maxSteps; step++) {
        // time budget: when another tool round plus a final answer would not fit, ask for the answer now
        const left = deadline - Date.now();
        const last = step === maxSteps || forceFinal || (Number.isFinite(left) && lastStepMs > 0 && left < lastStepMs * 2);
        const t0 = Date.now();
        const res = await timings.call(`llm step ${step + 1}`, () => llm.chat(messages, { tools: TOOLS, toolChoice: last ? 'none' : 'auto', budgetMs: Number.isFinite(left) ? left : undefined }));
        lastStepMs = Date.now() - t0;
        if (res.tool_calls?.length && !last) {
          messages.push({ role: 'assistant', content: res.content || '', tool_calls: res.tool_calls });
          for (const tc of res.tool_calls) {
            let args = {};
            try {
              args = JSON.parse(tc.function?.arguments || '{}');
            } catch {
              /* bad json from model */
            }
            log(`agent tool: ${tc.function?.name} ${JSON.stringify(args)}`);
            const out = await timings.call(`tool ${tc.function?.name}`, () => runTool(d, tc.function?.name, args, { cg }));
            trace.push({ tool: tc.function?.name, args, result: summarize(out) });
            messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out).slice(0, 6000) });
          }
          if (step + 1 >= maxSteps) forceFinal = true;
          continue;
        }
        if (res.content && res.content.trim()) {
          memo = res.content.trim();
          writer = llm.label;
          break;
        }
      }
    } catch (e) {
      log(`LLM failed, falling back to deterministic memo: ${e?.message || e}`);
      trace.push({ error: String(e?.message || e) });
    }
  }
  if (!memo) memo = writeFallbackMemo(d);
  const verification = verifyMemo(memo, d.ledger, { mode: verifyMode });
  return { memo, writer, trace, verification };
}

function summarize(out) {
  if (Array.isArray(out)) return out.map((o) => o.evidence_id);
  return out?.evidence_id || out?.error || 'ok';
}
