// @ts-check
// OpenAI-compatible chat-completions client (OpenRouter by default) with tool calling.
// LLM_MODEL may list several models separated by commas: on 429 / 5xx / provider errors the client
// backs off and moves to the next model (useful with free-tier models that are often rate-limited).
//
// Offline replay (`--llm fixture` with FIXTURES=1) reads fixtures/{recorded,}/llm/<mint>.json:
//   * fixtures/recorded/llm/*.json  -> a REAL model run captured with RECORD=1 (replayed step by step)
//   * fixtures/llm/*.json           -> SYNTHETIC hand-written scripts that demo the verifier (never shown as model output)
import { fetchJson, HttpError } from '../util/http.js';
import { loadFixture, recordFixture } from '../sources/fixtures.js';

export class LlmClient {
  /** @param {import('../config.js').Config} cfg @param {{fetchImpl?:typeof fetch, script?:string, log?:(s:string)=>void}} [deps] */
  constructor(cfg, deps = {}) {
    this.cfg = cfg;
    this.fetchImpl = deps.fetchImpl || fetch;
    this.log = deps.log || (() => {});
    this.scriptKey = deps.script || null;
    this.scriptStep = 0;
    this.models = cfg.llmModels?.length ? cfg.llmModels : [cfg.llmModel];
    this.active = 0;
    this.usedModel = null;
    /** @type {{model:string, content:string|null, tool_calls:any[]}[]} */
    this.steps = [];
    /** @type {{model:string, error:string}[]} */
    this.failures = [];
    this.usage = { prompt_tokens: 0, completion_tokens: 0 };
    this.fixture = null;
    if (this.scriptKey) {
      this.fixture = loadFixture('llm', this.scriptKey);
      this.synthetic = this.fixture.synthetic;
    } else this.synthetic = false;
  }
  get available() {
    return !!this.scriptKey || !!this.cfg.llmApiKey;
  }
  get label() {
    if (this.fixture) {
      if (this.fixture.synthetic) return `scripted fixture (${this.scriptKey}, synthetic)`;
      return `${this.fixture.response.model} (real run recorded ${this.fixture.at}, replayed offline)`;
    }
    return this.usedModel || this.models[this.active];
  }
  /**
   * @param {any[]} messages
   * @param {{tools?:any[], toolChoice?:'auto'|'none', temperature?:number, budgetMs?:number}} [opts]
   * @returns {Promise<{content:string|null, tool_calls:any[]}>}
   */
  async chat(messages, opts = {}) {
    if (this.fixture) {
      const steps = this.fixture.response.steps;
      const step = steps[Math.min(this.scriptStep++, steps.length - 1)];
      return { content: step.content ?? null, tool_calls: step.tool_calls || [] };
    }
    const deadline = opts.budgetMs ? Date.now() + opts.budgetMs : Infinity;
    for (let i = this.active; i < this.models.length; i++) {
      const model = this.models[i];
      const thinkingOff = this.thinkingOff(model);
      const body = {
        model,
        messages,
        temperature: opts.temperature ?? 0.1,
        // a memo is ~400 tokens; a large cap only matters when the model reasons first
        max_tokens: Number(process.env.LLM_MAX_TOKENS || (thinkingOff ? 2000 : 6000)),
        ...thinkingParams(this.cfg.llmBaseUrl, thinkingOff && !this.noThinkingParam),
        ...(opts.tools?.length ? { tools: opts.tools, tool_choice: opts.toolChoice || 'auto' } : {}),
      };
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('LLM time budget exhausted');
      try {
        const res = await fetchJson(`${this.cfg.llmBaseUrl}/chat/completions`, {
          init: {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.llmApiKey}`, 'x-title': 'Groundtruth', 'http-referer': 'https://github.com/' },
            body: JSON.stringify(body),
          },
          retries: Number(process.env.LLM_RETRIES || 2),
          baseDelayMs: 2000,
          timeoutMs: 120_000,
          budgetMs: Number.isFinite(left) ? left : undefined,
          fetchImpl: this.fetchImpl,
          onRetry: (r) => this.log(`llm ${model}: ${r.status}, retry ${r.attempt} in ${Math.round(r.delayMs / 1000)}s`),
        });
        if (res?.error) throw new Error(`provider error: ${JSON.stringify(res.error).slice(0, 200)}`);
        const msg = res?.choices?.[0]?.message;
        if (!msg) throw new Error('no choices in response');
        const empty = !(typeof msg.content === 'string' && stripThinking(msg.content)) && !(msg.tool_calls || []).length;
        if (empty) throw new Error(`empty answer (finish_reason=${res.choices[0].finish_reason}, completion_tokens=${res?.usage?.completion_tokens ?? '?'})`);
        if (res?.usage) {
          this.usage.prompt_tokens += res.usage.prompt_tokens || 0;
          this.usage.completion_tokens += res.usage.completion_tokens || 0;
        }
        this.active = i;
        this.usedModel = model;
        const out = { content: stripThinking(msg.content ?? null), tool_calls: msg.tool_calls || [] };
        this.steps.push({ model, ...out });
        return out;
      } catch (e) {
        const error = String(/** @type {any} */ (e)?.message || e).slice(0, 240);
        this.failures.push({ model, error });
        // provider rejected the thinking switch: retry this model once without it
        if (e instanceof HttpError && e.status === 400 && thinkingOff && !this.noThinkingParam && /think|reason|param|unknown|unrecognized/i.test(error)) {
          this.noThinkingParam = true;
          i--;
          continue;
        }
        if (/** @type {any} */ (e)?.budget) throw new Error(`LLM time budget exhausted (${error})`);
        this.log(`llm ${model} failed: ${error}${i + 1 < this.models.length ? ` -> trying ${this.models[i + 1]}` : ''}`);
      }
    }
    throw new Error(`all LLM models failed: ${this.failures.map((f) => `${f.model}: ${f.error}`).join(' | ')}`);
  }
  /** Thinking off: explicit LLM_THINKING=off, or auto for DeepSeek models (thinking roughly triples latency on the memo). */
  thinkingOff(model) {
    if (this.cfg.llmThinking === 'off') return true;
    if (this.cfg.llmThinking === 'on') return false;
    return /deepseek/i.test(model) && !/openrouter\.ai/.test(this.cfg.llmBaseUrl);
  }
  /** RECORD=1: save this real run so it can be replayed offline (`--llm fixture`). Never includes the key. */
  saveRecording(mint) {
    if (!this.cfg.record || this.fixture || !this.steps.length || !this.usedModel) return null;
    recordFixture('llm', mint, { base_url: this.cfg.llmBaseUrl, models: this.models }, { model: this.usedModel, steps: this.steps, usage: this.usage, failures: this.failures });
    return mint;
  }
}

/** Provider-specific request fields for the reasoning / thinking switch. */
export function thinkingParams(baseUrl, off) {
  if (/openrouter\.ai/.test(baseUrl)) return off ? { reasoning: { enabled: false } } : { reasoning: { effort: 'low', exclude: true } };
  return off ? { thinking: { type: 'disabled' } } : {};
}

/** Some reasoning models inline their chain of thought; keep only the answer. */
export function stripThinking(s) {
  if (typeof s !== 'string') return s;
  return s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}
