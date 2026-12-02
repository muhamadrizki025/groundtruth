// Holder labelling + risk calibration. Offline: pure functions + recorded real responses (2 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOnCurve, base58Decode } from '../src/util/curve.js';
import { classifyAddress, analyseHolders, accountMap, programsInTx, pdaProbeCandidates } from '../src/analysis/holders.js';
import { holderPct } from '../src/collect/extract.js';
import { getConfig } from '../src/config.js';
import { makeClients, runDueDiligence } from '../src/pipeline.js';

const SYS = '11111111111111111111111111111111';
const PDA = 'EXJHiMkj6NRFDfhWBMKccHNwdSpCT7tdvQeRf87yHm6T'; // off-curve (verified against Solscan's isOnCurve for similar PDAs)
const WALLET = 'bLz3cvWMGW4p3cMwKwyNcsTsyFKxDeSSx9gs129sJW1';

test('base58 decode + ed25519 curve check: PDAs are off-curve, keypair wallets on-curve', () => {
  assert.equal(base58Decode('11111111111111111111111111111111').length, 32);
  assert.equal(isOnCurve('5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1'), false); // Raydium AMM v4 authority (PDA)
  assert.equal(isOnCurve('GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL'), false); // Raydium CPMM authority (PDA)
  assert.equal(isOnCurve('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'), true); // Binance wallet (Solscan: isOnCurve True)
  assert.equal(isOnCurve('51yZyDSnec4xnUv7XLRVYcDyV4x3wUtzrDcRaYbmQU5j'), true); // Solscan: isOnCurve True
  assert.equal(isOnCurve('not-base58-0OIl'), null);
});

test('classifyAddress: every label source, first match wins', () => {
  const sys = { exists: true, owner: SYS, executable: false };
  assert.equal(classifyAddress('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', sys).category, 'exchange');
  assert.equal(classifyAddress('5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', undefined).category, 'pool');
  assert.equal(classifyAddress(WALLET, sys, { poolAddresses: new Map([[WALLET, 'pumpswap']]) }).label, 'Pool (pumpswap)');
  assert.equal(classifyAddress(WALLET, { exists: true, owner: 'LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn', executable: false }).category, 'lock');
  assert.equal(classifyAddress(WALLET, { exists: true, owner: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf', executable: false }).category, 'multisig');
  assert.equal(classifyAddress(WALLET, { exists: true, owner: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', executable: false }).category, 'pool');
  assert.equal(classifyAddress(WALLET, { exists: true, owner: 'Unknown1111111111111111111111111111111111111', executable: false }).category, 'program');
  assert.equal(classifyAddress(PDA, sys).category, 'program');
  assert.equal(classifyAddress(PDA, sys, { pdaPrograms: new Map([[PDA, ['ComputeBudget111111111111111111111111111111', 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf']]]) }).category, 'multisig');
  assert.equal(classifyAddress(WALLET, sys).category, 'unlabeled');
  assert.equal(classifyAddress(WALLET, undefined).category, 'unlabeled');
});

test('analyseHolders: raw vs unlabeled concentration', () => {
  const holders = [
    { rank: 1, address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', pct: 30 },
    { rank: 2, address: PDA, pct: 20 },
    { rank: 3, address: WALLET, pct: 12 },
    { rank: 4, address: '51yZyDSnec4xnUv7XLRVYcDyV4x3wUtzrDcRaYbmQU5j', pct: 5 },
  ];
  const accounts = accountMap(holders.map((h) => h.address), { value: holders.map(() => ({ owner: SYS, executable: false, data: ['', 'base64'] })) });
  const a = analyseHolders({ holders, accounts, source: 'coingecko-top-holders' });
  assert.equal(a.raw_top10_pct, 67);
  assert.equal(a.exchange_pct, 35);
  assert.equal(a.program_controlled_pct, 20);
  assert.equal(a.unlabeled_top10_pct, 12);
  assert.equal(a.unlabeled_top1_pct, 12);
  assert.equal(a.unlabeled_top1_address, WALLET);
  assert.equal(a.raw_top10_labeled_pct, 55);
  assert.deepEqual(pdaProbeCandidates(holders, accounts), [PDA]);
});

test('holderPct: CoinGecko percentage, else amount / supply (fresh tokens)', () => {
  assert.equal(holderPct({ percentage: '24.776', amount: '1' }, 1e9), 24.776);
  assert.equal(holderPct({ percentage: null, amount: '253899048.75527' }, 1e9).toFixed(2), '25.39');
  assert.equal(holderPct({ percentage: null, amount: '5' }, null), null);
});

test('programsInTx reads top-level and inner instructions incl. lookup-table keys', () => {
  const tx = { transaction: { message: { accountKeys: ['A', 'P1', 'P2'], instructions: [{ programIdIndex: 1 }] } }, meta: { loadedAddresses: { writable: [], readonly: ['P3'] }, innerInstructions: [{ instructions: [{ programIdIndex: 3 }, { programIdIndex: 2 }] }] } };
  assert.deepEqual(programsInTx(tx).sort(), ['P1', 'P2', 'P3']);
  assert.deepEqual(programsInTx(null), []);
});

const cfg = getConfig({ FIXTURES: '1', CACHE_DIR: '/tmp/gt-test-cache' });
const noNet = /** @type {any} */ (async () => {
  throw new Error('network used in fixtures mode');
});
const run = (q) => runDueDiligence(q, { cfg, clients: makeClients(cfg, { llmMode: 'none', fetchImpl: noNet }) });

test('calibration on recorded blue chips: JUP and BONK are LOW/MODERATE, never falsely concentrated', async () => {
  for (const q of ['JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'BONK']) {
    const r = await run(q);
    const d = r.dossier;
    assert.ok(['LOW', 'MODERATE'].includes(d.risk.level), `${q}: ${d.risk.level} ${JSON.stringify(d.risk.flags.map((f) => f.code))}`);
    assert.equal(d.risk.established.established, true, q);
    assert.ok(d.ev.holderLabels, `${q}: holder labels entry`);
    const codes = d.risk.flags.filter((f) => f.severity !== 'info').map((f) => f.code);
    assert.ok(!codes.includes('CONC_HIGH') && !codes.includes('CONC_ELEVATED'), `${q}: ${codes}`);
    assert.ok(d.facts.holderLabels.unlabeled_top10_pct < d.facts.holderLabels.raw_top10_pct);
    assert.equal(r.verification.score, 1, JSON.stringify(r.verification.claims.filter((c) => c.status !== 'verified')));
    assert.equal(d.errors.length, 0, JSON.stringify(d.errors));
  }
});

test('calibration on a recorded 1-hour-old pump token: dev dump caught live, not established', async () => {
  const r = await run('BZ3tMRgBkNaTCD52qLLAd8WFtMUnm7eR3vn5PXJWpump');
  const d = r.dossier;
  assert.equal(d.risk.established.established, false);
  assert.ok(d.ev.liveBalances, 'live balance entry');
  const c = d.crosscheck.checks.find((x) => x.check === 'Developer wallet balance');
  assert.ok(c && c.status === 'disagree' && c.severity === 'high', JSON.stringify(d.crosscheck.checks));
  assert.ok(['ELEVATED', 'HIGH'].includes(d.risk.level));
  assert.equal(r.verification.score, 1, JSON.stringify(r.verification.claims.filter((x) => x.status !== 'verified')));
});

test('crossCheck: developer holding misreported, and a holder that dumped since indexing', async () => {
  const { crossCheck } = await import('../src/analysis/crosscheck.js');
  const dev = 'bLz3cvWMGW4p3cMwKwyNcsTsyFKxDeSSx9gs129sJW1';
  const x = crossCheck({
    cgInfo: { developer_address: dev, developer_holding_pct: 0 },
    holders: [{ rank: 1, address: dev, pct: 25.5 }],
    liveBalances: [{ w: dev, ui: 1, pct: 0.8, idx: 25.5, dev: true }, { w: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', ui: 1, pct: 10, idx: 11, dev: false }],
    ids: { info: 'E1', topHolders: 'E7', liveBalances: 'E11', holderLabels: 'E12' },
  });
  const dh = x.checks.find((c) => c.check === 'Developer holding');
  assert.equal(dh.status, 'disagree');
  assert.equal(dh.severity, 'high');
  const bal = x.checks.find((c) => c.check === 'Developer wallet balance');
  assert.equal(bal.severity, 'high');
  assert.match(bal.note, /sold or moved about 24.7 pp/);
  assert.equal(x.checks.filter((c) => /Top holder/.test(c.check)).length, 0, 'a 1 pp move on a non-dev wallet is below the 5 pp threshold');
});

test('a REAL recorded LLM run replays offline and re-verifies', async () => {
  const r = await runDueDiligence('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', { cfg, clients: makeClients(cfg, { llmMode: 'fixture', fetchImpl: noNet }) });
  assert.match(r.writer, /real run recorded .*replayed offline/);
  assert.doesNotMatch(r.writer, /synthetic/);
  assert.ok(r.verification.summary.total >= 8);
  assert.ok(r.verification.score >= 0.9, String(r.verification.score));
  assert.match(r.memo, /JUP: risk/);
});
