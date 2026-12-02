import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as X from '../src/collect/extract.js';
import { parseMintAccount, parseLargestAccounts } from '../src/sources/solana.js';
import { crossCheck, cgAuthorityPresent } from '../src/analysis/crosscheck.js';

const fx = (p) => JSON.parse(readFileSync(new URL(`../fixtures/${p}.json`, import.meta.url))).response;
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

test('token info (recorded real response)', () => {
  const f = X.extractTokenInfo(fx(`recorded/cg/onchain_networks_solana_tokens_${JUP}_info`));
  assert.equal(f.symbol, 'JUP');
  assert.equal(f.mint_authority, 'no');
  assert.equal(typeof f.gt_score, 'number');
  assert.equal(typeof f.holders_top10_pct, 'number');
  assert.ok(f.holders_count > 100000);
});

test('token data + pools + ohlcv + trades (recorded real responses)', () => {
  const d = X.extractTokenData(fx(`recorded/cg/onchain_networks_solana_tokens_${JUP}`));
  assert.ok(d.price_usd > 0 && d.fdv_usd > 0 && d.liquidity_usd > 0);
  assert.ok(d.top_pools.length >= 1);
  const pools = fx(`recorded/cg/onchain_networks_solana_tokens_${JUP}_pools`).data.map((p) => X.extractPool(p, JUP));
  assert.ok(pools.length > 1);
  assert.ok(pools.every((p) => p.token_is_base || p.quote_token === JUP));
  const top = pools.sort((a, b) => b.liquidity_usd - a.liquidity_usd)[0];
  const o = X.extractOhlcv(fx(`recorded/cg/onchain_networks_solana_pools_${top.pool_address}_ohlcv_hour`));
  assert.equal(o.candles, 72);
  assert.ok(o.high_window_usd >= o.low_window_usd);
  const t = X.extractTrades(fx(`recorded/cg/onchain_networks_solana_pools_${top.pool_address}_trades`));
  assert.equal(t.buys + t.sells, t.trades_sampled);
});

test('top holders + holders chart (recorded, Analyst endpoints)', () => {
  const h = X.extractTopHolders(fx(`recorded/cg/onchain_networks_solana_tokens_${JUP}_top_holders`));
  assert.ok(h.top1_pct > 0 && h.top10_pct >= h.top1_pct);
  const c = X.extractHoldersChart(fx(`recorded/cg/onchain_networks_solana_tokens_${JUP}_holders_chart`));
  assert.ok(c.points >= 2);
});

test('ohlcv derived metrics on a known series', () => {
  const rows = [[3600 * 3, 2, 2, 1, 1, 10], [3600 * 2, 4, 4, 2, 2, 10], [3600, 1, 4, 1, 4, 10]]; // newest first, like the API
  const o = X.extractOhlcv({ data: { attributes: { ohlcv_list: rows } } });
  assert.equal(o.candles, 3);
  assert.equal(o.max_drawdown_window_pct, 75); // peak 4 -> low 1
  assert.equal(o.change_window_pct, 0); // open 1 -> close 1
  assert.equal(o.volume_window_usd, 30);
});

test('mint account parser: classic SPL (recorded) and Token-2022 with risky extensions (synthetic)', () => {
  const jup = parseMintAccount(fx(`recorded/rpc/getAccountInfo_${JUP}`).result);
  assert.equal(jup.program, 'spl-token');
  assert.equal(jup.mintAuthority, null);
  assert.equal(jup.decimals, 6);
  const risky = parseMintAccount(fx('rpc/getAccountInfo_SYNDEMoRiskyMint111111111111111111111111pump').result);
  assert.equal(risky.program, 'spl-token-2022');
  assert.ok(risky.mintAuthority);
  assert.equal(risky.transferFeeBps, 500);
  assert.deepEqual(risky.riskyExtensions.map((x) => x.name).sort(), ['permanentDelegate', 'transferFeeConfig']);
  assert.equal(parseMintAccount({ value: null }).exists, false);
});

test('largest accounts concentration', () => {
  const r = parseLargestAccounts({ value: [{ address: 'a', uiAmountString: '50' }, { address: 'b', uiAmountString: '25' }] }, 100);
  assert.equal(r.top1Pct, 50);
  assert.equal(r.top10Pct, 75);
});

test('cross-check flags CoinGecko vs chain disagreement', () => {
  assert.equal(cgAuthorityPresent('no'), false);
  assert.equal(cgAuthorityPresent('yes'), true);
  assert.equal(cgAuthorityPresent(null), null);
  const { checks } = crossCheck({
    cgInfo: { mint_authority: 'no', freeze_authority: 'no' },
    cgData: { total_supply: 1000, decimals: 6 },
    rpcMint: { isMint: true, mintAuthority: 'AUTH', freezeAuthority: null, supply: 1100, decimals: 6, riskyExtensions: [], extensions: [], program: 'spl-token' },
    ids: { info: 'E1', data: 'E2', rpcMint: 'E3' },
  });
  const by = Object.fromEntries(checks.map((c) => [c.check, c]));
  assert.equal(by['Mint authority'].status, 'disagree');
  assert.equal(by['Mint authority'].severity, 'critical');
  assert.equal(by['Freeze authority'].status, 'agree');
  assert.equal(by['Total supply'].status, 'disagree'); // chain HIGHER -> minted
  const burned = crossCheck({ cgData: { total_supply: 1000 }, rpcMint: { isMint: true, supply: 990, mintAuthority: null, freezeAuthority: null, riskyExtensions: [], extensions: [] }, ids: {} });
  assert.equal(burned.checks.find((c) => c.check === 'Total supply').status, 'info'); // lower = burned, benign
});
