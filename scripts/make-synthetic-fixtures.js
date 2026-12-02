#!/usr/bin/env node
// Generates the SYNTHETIC fixtures used for offline demos and tests.
// Shapes follow docs.coingecko.com (onchain token info/data, pools, OHLCV, trades, top holders,
// holders chart) and the Solana JSON-RPC jsonParsed formats. ALL VALUES ARE INVENTED.
// Every file carries "_synthetic": true and every report built from them shows a SYNTHETIC banner.
// The mints are deliberately unreal ("SYNDEMo...") so they can never be mistaken for real tokens.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const NOW = Date.parse(JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8')).now);
const iso = (hoursAgo) => new Date(NOW - hoursAgo * 3600_000).toISOString().replace('.000Z', 'Z');
const SOL = 'So11111111111111111111111111111111111111112';
const note = 'SYNTHETIC: hand-built from documented response shapes; values are invented for the offline demo.';

function put(kind, key, response, extra = {}, variant = '') {
  const dir = variant ? join(ROOT, 'variants', variant, kind) : join(ROOT, kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, key + '.json'), JSON.stringify({ _synthetic: true, _note: note, ...extra, response }, null, 1));
}

function tokenInfo(mint, o) {
  return {
    data: {
      id: `solana_${mint}`, type: 'token',
      attributes: {
        address: mint, name: o.name, symbol: o.symbol, decimals: 6, image_url: null, image: {}, banner_image_url: null,
        coingecko_coin_id: null, websites: o.websites || [], discord_url: null, farcaster_url: null, zora_url: null,
        telegram_handle: o.telegram || null, twitter_handle: o.twitter || null, description: 'Synthetic demo token. Not real.',
        gt_score: o.gt, gt_score_details: { pool: o.gt, transaction: o.gt, creation: 50, info: o.twitter ? 100 : 0, holders: o.gt },
        gt_verified: false, categories: [], gt_category_ids: [],
        holders: { count: o.holders, distribution_percentage: { top_10: String(o.top10), '11_20': '8.1', '21_40': '6.3', rest: String((100 - o.top10 - 14.4).toFixed(1)) }, last_updated: iso(1) },
        mint_authority: o.cgMint, freeze_authority: o.cgFreeze, is_honeypot: 'unknown', is_nsfw: false,
        developer_address: 'SYNDEMoDev1111111111111111111111111111111111', developer_holding_percentage: String(o.dev),
      },
    },
  };
}
function tokenData(mint, pool, o) {
  return {
    data: {
      id: `solana_${mint}`, type: 'token',
      attributes: { address: mint, name: o.name, symbol: o.symbol, decimals: 6, total_supply: String(o.supply * 1e6), normalized_total_supply: String(o.supply), price_usd: String(o.price), fdv_usd: String(o.price * o.supply), total_reserve_in_usd: String(o.liq), volume_usd: { h24: String(o.vol) }, market_cap_usd: null, last_trade_timestamp: String(Math.floor(NOW / 1000) - 120) },
      relationships: { top_pools: { data: [{ id: `solana_${pool}`, type: 'pool' }] } },
    },
  };
}
function poolObj(mint, pool, o) {
  return {
    id: `solana_${pool}`, type: 'pool',
    attributes: {
      base_token_price_usd: String(o.price), quote_token_price_usd: '140.0', address: pool, name: `${o.symbol} / SOL`, pool_created_at: iso(o.ageH),
      fdv_usd: String(o.price * o.supply), market_cap_usd: null,
      price_change_percentage: { m5: '0.4', m15: '-1.2', m30: '-2.0', h1: String(o.ch1), h6: String(o.ch6), h24: String(o.ch24) },
      transactions: { m5: { buys: 2, sells: 3, buyers: 2, sellers: 3 }, m15: { buys: 6, sells: 9, buyers: 5, sellers: 8 }, m30: { buys: 12, sells: 20, buyers: 10, sellers: 15 }, h1: { buys: o.b1, sells: o.s1, buyers: o.b1 - 3, sellers: o.s1 - 4 }, h6: { buys: o.b24 / 2, sells: o.s24 / 2, buyers: 40, sellers: 60 }, h24: { buys: o.b24, sells: o.s24, buyers: Math.round(o.b24 * 0.6), sellers: Math.round(o.s24 * 0.5) } },
      volume_usd: { m5: '120.5', m15: '640.2', m30: '1400.9', h1: String(o.vol / 20), h6: String(o.vol / 3), h24: String(o.vol) },
      reserve_in_usd: String(o.liq), sentiment_vote_positive_percentage: 0, sentiment_vote_negative_percentage: 0, community_sus_report: o.sus || 0,
    },
    relationships: { base_token: { data: { id: `solana_${mint}`, type: 'token' } }, quote_token: { data: { id: `solana_${SOL}`, type: 'token' } }, dex: { data: { id: 'pumpswap', type: 'dex' } } },
  };
}
function ohlcv(path) {
  // path: array of closes, oldest first, one per hour ending at NOW
  const rows = path.map((c, i) => {
    const t = Math.floor(NOW / 3600_000) * 3600 - (path.length - 1 - i) * 3600;
    const o = i ? path[i - 1] : c;
    return [t, o, Math.max(o, c) * 1.02, Math.min(o, c) * 0.98, c, 1000 + i * 37];
  });
  return { data: { id: 'synthetic', type: 'ohlcv_request_response', attributes: { ohlcv_list: rows.reverse() } }, meta: {} };
}
function trades(list) {
  return { data: list.map((t, i) => ({ id: `solana_synthetic_${i}`, type: 'trade', attributes: { block_number: 300000000 - i, tx_hash: `SYNDEMoTx${String(i).padStart(3, '1')}${'1'.repeat(70)}`.slice(0, 88), tx_from_address: t.w, from_token_amount: '1', to_token_amount: '1', price_from_in_usd: '1', price_to_in_usd: '1', block_timestamp: iso(i * 0.05), kind: t.k, volume_in_usd: String(t.v), is_anomalous: false } })) };
}
function rpcMint(o) {
  return { jsonrpc: '2.0', result: { context: { slot: 300000000 }, value: { data: { parsed: { info: { decimals: 6, freezeAuthority: o.freeze, isInitialized: true, mintAuthority: o.mint, supply: String(Math.round(o.supply * 1e6)), ...(o.extensions ? { extensions: o.extensions } : {}) }, type: 'mint' }, program: o.extensions ? 'spl-token-2022' : 'spl-token', space: 82 }, executable: false, lamports: 1461600, owner: o.extensions ? 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' : 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', rentEpoch: 0, space: 82 } } };
}
function largest(accts) {
  return { jsonrpc: '2.0', result: { context: { slot: 300000000 }, value: accts.map((a) => ({ address: a.a, amount: String(Math.round(a.ui * 1e6)), decimals: 6, uiAmount: a.ui, uiAmountString: String(a.ui) })) } };
}
function owners(list) {
  return { jsonrpc: '2.0', result: { context: { slot: 300000000 }, value: list.map((o) => ({ data: { parsed: { info: { owner: o, isNative: false, state: 'initialized' }, type: 'account' }, program: 'spl-token', space: 165 }, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' })) } };
}
const acct = (p, i) => `SYNDEMo${p}Acct${String(i).padStart(2, 'A').replace(/0/g, 'z')}`.padEnd(43, '1');
const wallet = (p, i) => `SYNDEMo${p}W${'abcdefghij'[i]}`.padEnd(43, '1');

// ---------------------------------------------------------------- risky token
{
  const MINT = 'SYNDEMoRiskyMint111111111111111111111111pump';
  const POOL = 'SYNDEMoPooLRisky11111111111111111111111111';
  const o = { name: 'Synthetic Risky Demo', symbol: 'SYNRISK', price: 0.000412, supply: 1e9, liq: 8900, vol: 154000, gt: 21.4, holders: 412, top10: 71.2, dev: 18.5, cgMint: 'no', cgFreeze: 'no' };
  put('cg', `onchain_networks_solana_tokens_${MINT}_info`, tokenInfo(MINT, o));
  put('cg', `onchain_networks_solana_tokens_${MINT}`, tokenData(MINT, POOL, o));
  put('cg', `onchain_networks_solana_tokens_${MINT}_pools`, { data: [poolObj(MINT, POOL, { ...o, ageH: 7.2, ch1: -6.5, ch6: -31.0, ch24: -38.4, b1: 22, s1: 61, b24: 210, s24: 530, sus: 3 })] });
  const path = [];
  for (let i = 0; i < 8; i++) path.push(0.0004 + i * 0.00011); // pump
  for (let i = 0; i < 16; i++) path.push(Math.max(0.000412, 0.00117 - i * 0.00005)); // dump
  path[path.length - 1] = 0.000412;
  put('cg', `onchain_networks_solana_pools_${POOL}_ohlcv_hour`, ohlcv(path));
  const tl = [];
  for (let i = 0; i < 40; i++) tl.push({ w: i % 3 === 0 ? wallet('Rsk', 0) : wallet('Rsk', 1 + (i % 9)), k: i % 3 === 0 ? 'sell' : i % 4 === 0 ? 'sell' : 'buy', v: i % 3 === 0 ? 900 + i * 10 : 40 + i });
  put('cg', `onchain_networks_solana_pools_${POOL}_trades`, trades(tl));
  put('cg', `onchain_networks_solana_pools_${POOL}_trades__trade_volume_in_usd_greater_than-500`, trades(tl.filter((t) => t.v > 500)));
  put('cg', `onchain_networks_solana_tokens_${MINT}_top_holders`, { data: { id: `solana_${MINT}`, type: 'top_holder', attributes: { last_updated_at: iso(1), holders: [31.5, 12.2, 8.4, 5.1, 4.0, 3.3, 2.6, 1.9, 1.4, 0.8].map((p, i) => ({ rank: i + 1, address: wallet('Rsk', i), label: null, amount: String(p * 1e7), percentage: String(p), value: String(Math.round(p * 1e7 * o.price)), explorer_url: `https://solscan.io/account/${wallet('Rsk', i)}` })) } } });
  put('cg', `onchain_networks_solana_tokens_${MINT}_holders_chart`, { data: { id: 'synthetic', type: 'token_holders_snapshot', attributes: { token_holders_list: [[iso(24 * 6), 120], [iso(24 * 3), 300], [iso(1), 412]] } }, meta: {} });
  put('cg', `coins_solana_contract_${MINT}`, { error: 'coin not found' }, { status: 404 });
  put('rpc', `getAccountInfo_${MINT}`, rpcMint({ supply: 1e9, mint: 'SYNDEMoAuthority1111111111111111111111111111', freeze: 'SYNDEMoAuthority1111111111111111111111111111', extensions: [{ extension: 'transferFeeConfig', state: { newerTransferFee: { epoch: 700, maximumFee: 1e15, transferFeeBasisPoints: 500 }, olderTransferFee: { epoch: 700, maximumFee: 1e15, transferFeeBasisPoints: 500 }, transferFeeConfigAuthority: 'SYNDEMoAuthority1111111111111111111111111111', withdrawWithheldAuthority: 'SYNDEMoAuthority1111111111111111111111111111', withheldAmount: 0 } }, { extension: 'permanentDelegate', state: { delegate: 'SYNDEMoAuthority1111111111111111111111111111' } }] }));
  const la = [{ a: acct('Rsk', 0), ui: 315e6 }, { a: acct('Rsk', 1), ui: 122e6 }, { a: acct('Rsk', 2), ui: 95e6 }, { a: acct('Rsk', 3), ui: 84e6 }, { a: acct('Rsk', 4), ui: 51e6 }, { a: acct('Rsk', 5), ui: 40e6 }, { a: acct('Rsk', 6), ui: 33e6 }, { a: acct('Rsk', 7), ui: 26e6 }, { a: acct('Rsk', 8), ui: 19e6 }, { a: acct('Rsk', 9), ui: 14e6 }];
  put('rpc', `getTokenLargestAccounts_${MINT}`, largest(la));
  put('rpc', `getMultipleAccounts_${la[0].a}`, owners([wallet('Rsk', 0), wallet('Rsk', 1), POOL, wallet('Rsk', 2), wallet('Rsk', 3), wallet('Rsk', 4), wallet('Rsk', 5), wallet('Rsk', 6), wallet('Rsk', 7), wallet('Rsk', 8)]));
}

// ---------------------------------------------------------------- calm token (+ "after" variant for watch alerts)
{
  const MINT = 'SYNDEMoCaLmMint1111111111111111111111111pump';
  const POOL = 'SYNDEMoPooLCaLm111111111111111111111111111';
  const base = { name: 'Synthetic Calm Demo', symbol: 'SYNCALM', price: 0.0213, supply: 1e9, liq: 420000, vol: 615000, gt: 78.5, holders: 5810, top10: 22.4, dev: 1.2, cgMint: 'no', cgFreeze: 'no', twitter: 'synthetic_demo', websites: ['https://example.invalid'] };
  const pool = { ageH: 24 * 41, ch1: 0.8, ch6: 2.4, ch24: 5.1, b1: 64, s1: 58, b24: 1420, s24: 1302 };
  const la = Array.from({ length: 10 }, (_, i) => ({ a: acct('Clm', i), ui: [118e6, 41e6, 22e6, 15e6, 12e6, 10e6, 8e6, 6e6, 5e6, 4e6][i] }));
  const ownerList = [POOL, ...Array.from({ length: 9 }, (_, i) => wallet('Clm', i))];
  const path = Array.from({ length: 72 }, (_, i) => 0.0195 + 0.0018 * Math.sin(i / 9) + i * 0.00002);
  path[71] = 0.0213;
  const tl = Array.from({ length: 60 }, (_, i) => ({ w: wallet('Clm', i % 10), k: i % 2 ? 'buy' : 'sell', v: 120 + (i % 7) * 35 }));
  const write = (o, p, variant, mintAuth, top10, liq) => {
    const oo = { ...o, top10, liq };
    put('cg', `onchain_networks_solana_tokens_${MINT}_info`, tokenInfo(MINT, oo), {}, variant);
    put('cg', `onchain_networks_solana_tokens_${MINT}`, tokenData(MINT, POOL, oo), {}, variant);
    put('rpc', `getAccountInfo_${MINT}`, rpcMint({ supply: 1e9, mint: mintAuth, freeze: null }), {}, variant);
    if (!variant) {
      put('cg', `onchain_networks_solana_tokens_${MINT}_pools`, { data: [poolObj(MINT, POOL, { ...oo, ...p })] });
      put('cg', `onchain_networks_solana_pools_${POOL}_ohlcv_hour`, ohlcv(path));
      put('cg', `onchain_networks_solana_pools_${POOL}_trades`, trades(tl));
      put('cg', `onchain_networks_solana_tokens_${MINT}_top_holders`, { data: { id: `solana_${MINT}`, type: 'top_holder', attributes: { last_updated_at: iso(1), holders: [4.1, 4.0, 2.2, 1.5, 1.2, 1.0, 0.8, 0.6, 0.5, 0.4].map((pc, i) => ({ rank: i + 1, address: wallet('Clm', i), label: null, amount: String(pc * 1e7), percentage: String(pc), value: String(Math.round(pc * 1e7 * o.price)) })) } } });
      put('cg', `onchain_networks_solana_tokens_${MINT}_holders_chart`, { data: { id: 'synthetic', type: 'token_holders_snapshot', attributes: { token_holders_list: [[iso(24 * 7), 5402], [iso(24 * 3), 5655], [iso(1), 5810]] } }, meta: {} });
      put('cg', `coins_solana_contract_${MINT}`, { error: 'coin not found' }, { status: 404 });
      put('rpc', `getTokenLargestAccounts_${MINT}`, largest(la));
      put('rpc', `getMultipleAccounts_${la[0].a}`, owners(ownerList));
    }
  };
  write(base, pool, '', null, 22.4, 420000);
  // AFTER: the same token one watch interval later -> mint authority re-enabled, liquidity pulled, holders concentrated
  write(base, pool, 'after', 'SYNDEMoAuthority1111111111111111111111111111', 36.9, 180600);
}

// ---------------------------------------------------------------- scripted LLM conversation for the risky token
// Hand-written to DEMONSTRATE the verifier: it contains one wrong figure, one missing citation and
// one wrong citation on purpose. It is not output from any model.
put('llm', 'SYNDEMoRiskyMint111111111111111111111111pump', {
  steps: [
    { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_pool_trades', arguments: JSON.stringify({ pool_address: 'SYNDEMoPooLRisky11111111111111111111111111', min_usd: 500 }) } }] },
    {
      content: [
        'SYNRISK: risk HIGH',
        'Avoid: the issuer can still mint, freeze and tax this token, and CoinGecko\'s index has not caught up with the chain.',
        '- Mint and freeze authority are LIVE on-chain [E8], although CoinGecko reports both revoked [E1]: the chain read wins.',
        '- Token-2022 transfer fee of 5% plus a permanent delegate that can move anyone\'s tokens [E8].',
        '- Liquidity is only $89K [E2] against an FDV of $412K [E2].', // WRONG on purpose: evidence says $8.9K
        '- Top 10 wallets hold 71.2% [E1]; the largest single wallet holds 31.5% [E6].',
        '- Price fell 38.4% in 24h with 530 sells vs 210 buys [E3].',
        '- In the big-trade sample, one wallet did most of the selling, 14 large sells in total.', // uncited on purpose
        '- Max drawdown of 66.2% in the last 24 hours [E5].', // miscited on purpose: drawdown is in the OHLCV entry
        'Check next: whether the authority wallet has minted since launch (Solscan, mint account history).',
      ].join('\n'),
    },
  ],
});
console.log('synthetic fixtures written to', ROOT);
