import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchJson, HttpError } from '../src/util/http.js';
import { ResponseCache } from '../src/util/cache.js';
import { CoinGecko, PlanRestrictedError, keySuffix } from '../src/sources/coingecko.js';
import { getConfig } from '../src/config.js';

const res = (status, body, headers = {}) => ({ status, ok: status < 300, text: async () => JSON.stringify(body), headers: { get: (k) => headers[k.toLowerCase()] ?? null } });

test('retries 429 then succeeds (honours Retry-After)', async () => {
  let n = 0;
  const f = async () => (++n < 3 ? res(429, { error: 'rate' }, { 'retry-after': '0' }) : res(200, { ok: 1 }));
  const out = await fetchJson('https://x', { fetchImpl: /** @type {any} */ (f), baseDelayMs: 1 });
  assert.deepEqual(out, { ok: 1 });
  assert.equal(n, 3);
});

test('does not retry 400 and surfaces CoinGecko error message', async () => {
  let n = 0;
  const f = async () => (n++, res(400, { status: { error_code: 10014, error_message: 'bad param' } }));
  await assert.rejects(fetchJson('https://x', { fetchImpl: /** @type {any} */ (f), baseDelayMs: 1 }), (e) => e instanceof HttpError && e.status === 400 && /bad param/.test(e.message));
  assert.equal(n, 1);
});

test('gives up after retries on persistent 429', async () => {
  const f = async () => res(429, {});
  await assert.rejects(fetchJson('https://x', { fetchImpl: /** @type {any} */ (f), retries: 2, baseDelayMs: 1 }), (e) => e.status === 429);
});

test('cache de-duplicates concurrent calls and serves hits', async () => {
  const c = new ResponseCache(null);
  let n = 0;
  const fn = async () => (n++, 42);
  const [a, b] = await Promise.all([c.wrap('k', 1000, fn), c.wrap('k', 1000, fn)]);
  assert.equal(a.value, 42);
  assert.equal(b.value, 42);
  assert.equal((await c.wrap('k', 1000, fn)).cached, true);
  assert.equal(n, 1);
});

test('CoinGecko client: pro vs demo vs keyless base URL + header; key never in URL', async () => {
  const seen = [];
  const f = async (url, init) => (seen.push({ url, headers: init.headers }), res(200, { data: {} }));
  for (const [env, base, header] of [
    [{ CG_PRO_API_KEY: 'pro-secret' }, 'https://pro-api.coingecko.com/api/v3', 'x-cg-pro-api-key'],
    [{ CG_DEMO_API_KEY: 'demo-secret' }, 'https://api.coingecko.com/api/v3', 'x-cg-demo-api-key'],
    [{}, 'https://api.coingecko.com/api/v3', null],
  ]) {
    const cfg = { ...getConfig({ ...env, CACHE_DIR: '/tmp/gt-test-cache-' + Math.random() }), cgMaxRpm: 1000 };
    const cg = new CoinGecko(cfg, { fetchImpl: /** @type {any} */ (f) });
    const r = await cg.tokenInfo('MINT');
    const last = seen[seen.length - 1];
    assert.ok(last.url.startsWith(base + '/onchain/networks/solana/tokens/MINT/info'));
    assert.ok(!last.url.includes('secret'));
    assert.ok(!r.meta.url.includes('secret'));
    if (header) assert.ok(last.headers[header].endsWith('-secret'));
    else assert.ok(!Object.keys(last.headers).some((h) => h.startsWith('x-cg')));
  }
});

test('Analyst-only endpoints are gated without a Pro key', async () => {
  const cfg = getConfig({ CG_DEMO_API_KEY: 'd' });
  assert.equal(cfg.analyst, false);
  const cg = new CoinGecko(cfg, { fetchImpl: /** @type {any} */ (async () => res(200, {})) });
  await assert.rejects(cg.topHolders('MINT'), PlanRestrictedError);
  await assert.rejects(cg.megafilter({}), PlanRestrictedError);
});

test('COINGECKO_API_KEY alias selects the Pro plan', () => {
  const cfg = getConfig({ COINGECKO_API_KEY: 'x' });
  assert.equal(cfg.cgPlan, 'pro');
  assert.equal(cfg.analyst, true);
});

test('fixture key suffix distinguishes params', () => {
  assert.equal(keySuffix({ coin_id: 'bonk', per_page: 5 }), '__coin_id-bonk');
  assert.equal(keySuffix({ aggregate: 1 }), '');
});
