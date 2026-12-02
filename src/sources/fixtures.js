// @ts-check
// Offline replay. FIXTURES=1 makes every CoinGecko / Solana RPC / LLM call read a file instead of the network.
//
// Two kinds of fixture files exist and are never mixed up:
//   * "_synthetic": true  -> HAND-BUILT from the documented response shapes (docs.coingecko.com, Solana JSON-RPC docs).
//                            Values are invented for demo/testing. Every evidence entry built from them is
//                            flagged synthetic and every report shows a SYNTHETIC banner.
//   * "_recorded": true   -> captured from the live API with RECORD=1 (API key stripped). Real data at that timestamp.
// A fixture without either marker is rejected.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.js';

export const FIXTURE_DIR = join(ROOT, 'fixtures');

export class FixtureMissingError extends Error {}

/** @param {string} s */
export const fixtureKey = (s) => s.replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 180);

/**
 * @param {'cg'|'rpc'|'llm'} kind
 * @param {string} key
 * @param {string} [variant]
 * @returns {{response:any, synthetic:boolean, file:string, at:string}}
 */
export function loadFixture(kind, key, variant = '') {
  const candidates = [];
  if (variant) candidates.push(join(FIXTURE_DIR, 'variants', variant, kind, key + '.json'));
  candidates.push(join(FIXTURE_DIR, 'recorded', kind, key + '.json'));
  candidates.push(join(FIXTURE_DIR, kind, key + '.json'));
  for (const f of candidates) {
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    if (j._synthetic !== true && j._recorded !== true) throw new Error(`fixture ${f} has neither _synthetic nor _recorded marker; refusing to use it`);
    if (j.status && j.status >= 400) {
      const err = /** @type {any} */ (new Error(j.error || `HTTP ${j.status}`));
      err.status = j.status;
      err.body = j.response;
      throw err;
    }
    return { response: j.response, synthetic: j._synthetic === true, file: f, at: j._recorded_at || fixtureNow() };
  }
  throw new FixtureMissingError(`no fixture for ${kind}/${key}`);
}

/** RECORD=1: save a live response for later offline replay. Never receives the API key. */
export function recordFixture(kind, key, request, response, status = 200) {
  const dir = join(FIXTURE_DIR, 'recorded', kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, key + '.json'), JSON.stringify({ _recorded: true, _recorded_at: new Date().toISOString(), ...(status !== 200 ? { status } : {}), request, response }, null, 1));
}

/** The moment offline replay pretends it is (so ages like "pool is 5 hours old" stay reproducible). */
export function fixtureNow() {
  const f = join(FIXTURE_DIR, 'manifest.json');
  if (existsSync(f)) {
    const m = JSON.parse(readFileSync(f, 'utf8'));
    if (m.now) return m.now;
  }
  return '2026-12-02T04:30:00.000Z';
}
