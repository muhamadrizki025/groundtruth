// @ts-check
// Stage + per-call wall-clock timings for one run (used by `dd --timings`, the bot log and tests).
// Times are monotonic milliseconds since the run started.

export class Timings {
  /** @param {() => number} [clock] */
  constructor(clock = () => performance.now()) {
    this.clock = clock;
    this.t0 = clock();
    /** @type {{name:string, start:number, ms:number}[]} */
    this.stages = [];
    /** @type {{step:string, start:number, ms:number, ok:boolean}[]} */
    this.calls = [];
    /** @type {Record<string, number>} */
    this.marks = {};
  }
  now() {
    return Math.round(this.clock() - this.t0);
  }
  /** Record a named milestone (first time only), e.g. 'first_reply'. */
  mark(name) {
    if (this.marks[name] === undefined) this.marks[name] = this.now();
    return this.marks[name];
  }
  /** @template T @param {string} name @param {() => Promise<T>} fn @returns {Promise<T>} */
  async span(name, fn) {
    const start = this.now();
    try {
      return await fn();
    } finally {
      this.stages.push({ name, start, ms: this.now() - start });
    }
  }
  /** @template T @param {string} step @param {() => Promise<T>} fn @returns {Promise<T>} */
  async call(step, fn) {
    const start = this.now();
    let ok = false;
    try {
      const r = await fn();
      ok = true;
      return r;
    } finally {
      this.calls.push({ step, start, ms: this.now() - start, ok });
    }
  }
  toJSON() {
    return { total_ms: this.now(), stages: this.stages, marks: this.marks, calls: [...this.calls].sort((a, b) => b.ms - a.ms) };
  }
  /** Human-readable table (stages in order, then the slowest calls). */
  format(topCalls = 12) {
    const j = this.toJSON();
    const s = (ms) => `${(ms / 1000).toFixed(2)}s`.padStart(7);
    const lines = [`timings: total ${s(j.total_ms).trim()}`];
    for (const st of j.stages) lines.push(`  stage ${st.name.padEnd(28)} ${s(st.ms)}  (from ${s(st.start).trim()})`);
    for (const [k, v] of Object.entries(j.marks)) lines.push(`  mark  ${k.padEnd(28)} at ${s(v).trim()}`);
    for (const c of j.calls.slice(0, topCalls)) lines.push(`  call  ${c.step.slice(0, 44).padEnd(44)} ${s(c.ms)}  @${s(c.start).trim()}${c.ok ? '' : ' (failed)'}`);
    return lines.join('\n');
  }
}

/** A Timings that records nothing (default when the caller does not ask for timings). */
export const noTimings = {
  mark: () => 0,
  now: () => 0,
  /** @template T @param {string} _n @param {() => Promise<T>} fn */ span: (_n, fn) => fn(),
  /** @template T @param {string} _n @param {() => Promise<T>} fn */ call: (_n, fn) => fn(),
};
