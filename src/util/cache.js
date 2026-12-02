// @ts-check
// Two-level response cache: in-memory Map + JSON files on disk, with per-entry TTL.
// Concurrent identical requests are de-duplicated (one network call, many awaiters).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export class ResponseCache {
  /** @param {string|null} dir  null = memory only */
  constructor(dir) {
    this.dir = dir;
    /** @type {Map<string,{exp:number,value:any,at:number}>} */
    this.mem = new Map();
    /** @type {Map<string,Promise<any>>} */
    this.inflight = new Map();
    if (dir) mkdirSync(dir, { recursive: true });
  }
  key(s) {
    return createHash('sha256').update(s).digest('hex').slice(0, 32);
  }
  /** @returns {{value:any,at:number}|null} */
  get(k) {
    const now = Date.now();
    const m = this.mem.get(k);
    if (m && m.exp > now) return { value: m.value, at: m.at };
    if (this.dir) {
      const f = join(this.dir, k + '.json');
      if (existsSync(f)) {
        try {
          const e = JSON.parse(readFileSync(f, 'utf8'));
          if (e.exp > now) {
            this.mem.set(k, e);
            return { value: e.value, at: e.at };
          }
        } catch {
          /* ignore corrupt cache file */
        }
      }
    }
    return null;
  }
  set(k, value, ttlMs) {
    const e = { exp: Date.now() + ttlMs, value, at: Date.now() };
    this.mem.set(k, e);
    if (this.dir) {
      try {
        writeFileSync(join(this.dir, k + '.json'), JSON.stringify(e));
      } catch {
        /* disk full etc: memory cache still works */
      }
    }
  }
  /**
   * @template T
   * @param {string} rawKey @param {number} ttlMs @param {()=>Promise<T>} fn
   * @returns {Promise<{value:T,cached:boolean,at:number}>}
   */
  async wrap(rawKey, ttlMs, fn) {
    const k = this.key(rawKey);
    const hit = ttlMs > 0 ? this.get(k) : null;
    if (hit) return { value: hit.value, cached: true, at: hit.at };
    if (this.inflight.has(k)) return { value: await this.inflight.get(k), cached: true, at: Date.now() };
    const p = fn();
    this.inflight.set(k, p);
    try {
      const value = await p;
      if (ttlMs > 0) this.set(k, value, ttlMs);
      return { value, cached: false, at: Date.now() };
    } finally {
      this.inflight.delete(k);
    }
  }
}
