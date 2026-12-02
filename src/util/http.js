// @ts-check
// fetch wrapper: timeout, retry with exponential backoff + jitter on 429/5xx/network errors,
// honours Retry-After, and a simple per-host requests-per-minute throttle.

export class HttpError extends Error {
  /** @param {string} message @param {number} status @param {any} body */
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** A call ran out of its time budget: the caller should record the source as unavailable this run. */
export class BudgetError extends HttpError {
  /** @param {string} message */
  constructor(message) {
    super(`time budget exceeded: ${message}`, 0, null);
    this.budget = true;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Sliding-window throttle: at most `rpm` starts per 60s. */
export class Throttle {
  /** @param {number} rpm */
  constructor(rpm) {
    this.rpm = Math.max(1, rpm);
    /** @type {number[]} */
    this.starts = [];
  }
  /** @param {number} [deadline] absolute ms timestamp; throws BudgetError instead of waiting past it */
  async wait(deadline = Infinity) {
    for (;;) {
      const now = Date.now();
      this.starts = this.starts.filter((t) => now - t < 60_000);
      if (this.starts.length < this.rpm) {
        this.starts.push(now);
        return;
      }
      const ms = 60_000 - (now - this.starts[0]) + 5;
      if (now + ms > deadline) throw new BudgetError('rate-limit slot not available within the time budget');
      await sleep(ms);
    }
  }
}

/**
 * @param {string} url
 * @param {object} [opts]
 * @param {RequestInit} [opts.init]
 * @param {number} [opts.retries]
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.baseDelayMs]
 * @param {number} [opts.budgetMs]  total wall-clock budget for all attempts (throttle waits, retries, backoff)
 * @param {boolean} [opts.throttleInBudget]  default true; false = our own client-side throttle wait does not count
 *   against the budget (the budget starts once a request slot is free), so a low self-imposed rpm never turns into a gap
 * @param {Throttle} [opts.throttle]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {(info:{attempt:number,status:number|string,delayMs:number})=>void} [opts.onRetry]
 */
export async function fetchJson(url, opts = {}) {
  const { init = {}, retries = 4, timeoutMs = 20_000, baseDelayMs = 800, throttle, fetchImpl = fetch, onRetry, budgetMs, throttleInBudget = true } = opts;
  let deadline = budgetMs ? Date.now() + budgetMs : Infinity;
  let attempt = 0;
  for (;;) {
    if (throttle && !throttleInBudget && attempt === 0) {
      await throttle.wait();
      if (budgetMs) deadline = Date.now() + budgetMs;
    } else if (throttle) await throttle.wait(deadline);
    const left = deadline - Date.now();
    if (left <= 0) throw new BudgetError(`${budgetMs}ms elapsed`);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.min(timeoutMs, left));
    let status = 0;
    let retryAfterMs = 0;
    try {
      const res = await fetchImpl(url, { ...init, signal: ctl.signal });
      status = res.status;
      const text = await res.text();
      let body;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      if (res.ok) return body;
      const ra = res.headers?.get?.('retry-after');
      if (ra) retryAfterMs = /^\d+$/.test(ra) ? Number(ra) * 1000 : Math.max(0, Date.parse(ra) - Date.now());
      const retryable = status === 429 || status >= 500;
      if (!retryable || attempt >= retries) {
        const msg = typeof body === 'object' && body ? body.error?.message || body.status?.error_message || body.error || JSON.stringify(body).slice(0, 200) : String(body).slice(0, 200);
        throw new HttpError(`HTTP ${status}: ${msg}`, status, body);
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (Date.now() >= deadline) throw new BudgetError(`${budgetMs}ms elapsed (${e?.name === 'AbortError' ? 'request still pending' : e?.message || e})`);
      if (attempt >= retries) throw new HttpError(`network error: ${e?.message || e}`, 0, null);
      status = status || 'network';
    } finally {
      clearTimeout(timer);
    }
    const backoff = Math.min(30_000, baseDelayMs * 2 ** attempt) * (0.75 + Math.random() * 0.5);
    const delayMs = Math.max(backoff, Math.min(retryAfterMs, 60_000));
    // a retry that cannot start before the deadline is pointless: give up now with the last status
    if (Date.now() + delayMs >= deadline) throw new BudgetError(`next retry would pass the ${budgetMs}ms budget (last status ${status})`);
    onRetry?.({ attempt: attempt + 1, status, delayMs });
    await sleep(delayMs);
    attempt++;
  }
}
