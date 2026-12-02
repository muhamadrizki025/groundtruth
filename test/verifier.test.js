import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from '../src/evidence/ledger.js';
import { extractClaims, verifyMemo, matches } from '../src/verify/verifier.js';

function ledger() {
  const L = new Ledger();
  L.add({ source: 'geckoterminal', endpoint: 'GET /x', params: {}, title: 'data', fields: { price_usd: 0.002108, fdv_usd: 2107721.35, liquidity_usd: 324836.7, volume_24h_usd: 235212.15, total_supply: 999846202.57 } }); // E1
  L.add({ source: 'geckoterminal', endpoint: 'GET /y', params: {}, title: 'info', fields: { holders_count: 19901, holders_top10_pct: 32.9547, gt_score: 72.75, name: 'Token 2049' } }); // E2
  L.add({ source: 'geckoterminal', endpoint: 'GET /z', params: {}, title: 'pool', fields: { price_change_24h_pct: -18.37, buys_24h: 718, sells_24h: 756, pool_age_hours: 30.5, pool_age_days: 1.27 } }); // E3
  L.add({ source: 'derived', endpoint: 'derived', params: {}, title: 'ratios', fields: { liquidity_to_fdv_pct: 15.41, volume_to_liquidity: 0.724 } }); // E4
  return L;
}

test('extracts $, K/M/B, %, plain counts and durations', () => {
  const { claims } = extractClaims('Price $0.002108 and FDV $2.11M [E1]. Top 10 hold 32.95% [E2]; 19,901 holders [E2]. Pool is 30.5 hours old [E3].');
  const t = claims.map((c) => [c.text, c.kind, c.cites.join()]);
  assert.deepEqual(t, [
    ['$0.002108', 'usd', 'E1'],
    ['$2.11M', 'usd', 'E1'],
    ['32.95%', 'pct', 'E2'],
    ['19,901', 'number', 'E2'],
    ['30.5 hours', 'duration', 'E3'],
  ]);
  assert.equal(claims[1].value, 2.11e6);
});

test('exempts time windows, ranks, ranges, years, addresses and dates', () => {
  const { claims } = extractClaims('In the 24h window and the 7-day chart, top 10 and holders ranked 11-20, as of 2026-12-02, mint JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN, in 2025, a Token-2022 mint, Uniswap v4.');
  assert.equal(claims.length, 0, JSON.stringify(claims.map((c) => c.text)));
});

test('rounding-aware tolerance', () => {
  const c = (text) => extractClaims(text).claims[0];
  assert.ok(matches(c('$2.11M'), 'fdv_usd', 2107721.35));
  assert.ok(matches(c('$2.1M'), 'fdv_usd', 2107721.35));
  assert.ok(!matches(c('$2.2M'), 'fdv_usd', 2107721.35));
  assert.ok(matches(c('33%'), 'holders_top10_pct', 32.9547));
  assert.ok(!matches(c('35%'), 'holders_top10_pct', 32.9547));
  assert.ok(!matches(c('33%'), 'fdv_usd', 33), 'percent must match a _pct field');
  assert.ok(matches(c('about 2.2M'), 'fdv_usd', 2107721.35), 'about = 5% slack');
  assert.ok(matches(c('over $2M'), 'fdv_usd', 2107721.35));
  assert.ok(!matches(c('under $2M'), 'fdv_usd', 2107721.35));
  assert.ok(!matches(c('4 checks'), 'checks', 5), 'integers are exact to +-0.5');
  assert.ok(matches(c('1.3 days'), 'pool_age_days', 1.27));
  assert.ok(matches(c('30 hours'), 'pool_age_hours', 30.4));
});

test('direction words must agree with the sign of a change field', () => {
  const c = (text) => extractClaims(text).claims[0];
  assert.ok(matches(c('fell 18.4%'), 'price_change_24h_pct', -18.37));
  assert.ok(!matches(c('rose 18.4%'), 'price_change_24h_pct', -18.37));
  assert.ok(matches(c('-18.4%'), 'price_change_24h_pct', -18.37));
});

test('verified / miscited / uncited / unverified, score and repaired memo', () => {
  const L = ledger();
  const memo = 'FDV $2.11M [E1]. Liquidity $3.2M [E1]. 718 buys vs 756 sells [E1]. Top 10 hold 33% of supply.';
  const v = verifyMemo(memo, L);
  const st = Object.fromEntries(v.claims.map((c) => [c.text, c.status]));
  assert.equal(st['$2.11M'], 'verified');
  assert.equal(st['$3.2M'], 'unverified');
  assert.equal(st['718'], 'miscited');
  assert.equal(st['756'], 'miscited');
  assert.equal(st['33%'], 'uncited');
  assert.equal(v.summary.total, 5);
  assert.equal(v.score, 1 / 5);
  assert.match(v.clean, /Liquidity \[unverified figure removed\] \[E1\]/);
  assert.match(v.clean, /718 buys vs 756 sells \[E3\]\./, 'group rewritten in place when all its claims point to one entry');
  assert.match(v.clean, /33% \[E2\] of supply/);
  const f = verifyMemo(memo, L, { mode: 'flag' });
  assert.match(f.clean, /\$3\.2M \[UNVERIFIED\]/);
});

test('bare numbers outside the cited entry need matching context', () => {
  const L = ledger();
  // 0.724 exists (volume_to_liquidity) but the clause talks about holders -> must not be "repaired"
  const v = verifyMemo('There are 72.75 new wallets.', L);
  assert.equal(v.claims[0].status, 'unverified');
  const v2 = verifyMemo('GT Score is 72.75.', L);
  assert.equal(v2.claims[0].status, 'uncited');
  assert.equal(v2.claims[0].match.field, 'gt_score');
});

test('numbers inside ledger string values (names) are not claims', () => {
  const L = ledger();
  const v = verifyMemo('Token 2049 has 19,901 holders [E2].', L);
  assert.equal(v.summary.total, 1);
  assert.equal(v.score, 1);
});

test('memo without numbers scores 1', () => {
  assert.equal(verifyMemo('Mint authority revoked [E1].', ledger()).score, 1);
});
