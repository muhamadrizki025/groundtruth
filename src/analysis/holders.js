// @ts-check
// Who are the large holders? Labels every large holder from on-chain facts, then measures
// concentration twice: over ALL large holders (the raw number every explorer shows) and over the
// UNLABELED ones only (wallets nobody can account for). Blue chips look "concentrated" on the raw
// number because exchanges, vesting locks, team multisigs and pool vaults sit at the top of the list;
// the unlabeled number is what a trader actually needs.
//
// Label sources, in order (first match wins):
//   1. curated exchange/burn wallets with a public attribution (src/labels/known.js)
//   2. known AMM authority PDAs (Raydium)
//   3. the address is one of the token's pools (CoinGecko /tokens/{mint}/pools)
//   4. the address is an account owned by a known program (DEX pool state, lock/vesting escrow, Squads multisig)
//   5. the address is an executable program, or an account owned by some other non-system program
//   6. the address is OFF the ed25519 curve, i.e. a PDA: no private key, only a program can move it.
//      Recent transactions are sampled to name the program when possible (e.g. a Squads vault).
//   7. otherwise: an ordinary keypair wallet -> UNLABELED.
import { KNOWN_PROGRAMS, KNOWN_AUTHORITIES, KNOWN_WALLETS, SYSTEM_PROGRAM } from '../labels/known.js';
import { isOnCurve } from '../util/curve.js';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from '../sources/solana.js';

/** @typedef {'pool'|'lock'|'multisig'|'exchange'|'program'|'burn'|'unlabeled'} Category */
export const CATEGORY_TEXT = {
  pool: 'DEX pool / launchpad vault',
  lock: 'lock / vesting / staking escrow',
  multisig: 'multisig (team or treasury custody)',
  exchange: 'exchange / custodian',
  program: 'program-controlled (PDA or program account)',
  burn: 'burn address',
  unlabeled: 'unlabeled wallet',
};

/**
 * Parse a getMultipleAccounts result into a Map address -> {exists, owner, executable, space}.
 * @param {string[]} addresses @param {any} result
 */
export function accountMap(addresses, result) {
  const m = new Map();
  (result?.value || []).forEach((v, i) => {
    const a = addresses[i];
    if (!a) return;
    m.set(a, v ? { exists: true, owner: v.owner || null, executable: !!v.executable, space: v.space ?? (Array.isArray(v.data) ? null : v.data?.space ?? null) } : { exists: false, owner: null, executable: false, space: null });
  });
  return m;
}

/**
 * Programs invoked by a transaction (getTransaction, encoding json), for naming the program behind a PDA.
 * @returns {string[]}
 */
export function programsInTx(tx) {
  const msg = tx?.transaction?.message;
  if (!msg) return [];
  const keys = [...(msg.accountKeys || []).map((k) => (typeof k === 'string' ? k : k?.pubkey)), ...(tx?.meta?.loadedAddresses?.writable || []), ...(tx?.meta?.loadedAddresses?.readonly || [])];
  const ids = new Set();
  for (const ix of msg.instructions || []) if (keys[ix.programIdIndex]) ids.add(keys[ix.programIdIndex]);
  for (const inner of tx?.meta?.innerInstructions || []) for (const ix of inner.instructions || []) if (keys[ix.programIdIndex]) ids.add(keys[ix.programIdIndex]);
  return [...ids];
}

/**
 * Classify one holder address.
 * @param {string} address
 * @param {{exists:boolean, owner:string|null, executable:boolean}|undefined} acct
 * @param {{poolAddresses?:Map<string,string>|Set<string>, pdaPrograms?:Map<string,string[]>}} ctx
 * @returns {{category:Category, label:string, basis:string, source?:string}}
 */
export function classifyAddress(address, acct, ctx = {}) {
  const w = KNOWN_WALLETS[address];
  if (w) return { category: /** @type {Category} */ (w.category), label: w.name, basis: 'curated public attribution', source: w.source };
  const a = KNOWN_AUTHORITIES[address];
  if (a) return { category: /** @type {Category} */ (a.category), label: a.name, basis: 'known AMM authority PDA' };
  const pools = ctx.poolAddresses;
  if (pools && pools.has(address)) {
    const dex = pools instanceof Map ? pools.get(address) : null;
    return { category: 'pool', label: `Pool${dex ? ` (${dex})` : ''}`, basis: 'address is one of the token\'s pools on CoinGecko' };
  }
  if (KNOWN_PROGRAMS[address]) return { category: /** @type {Category} */ (KNOWN_PROGRAMS[address].category === 'pool' ? 'pool' : 'program'), label: KNOWN_PROGRAMS[address].name, basis: 'address is a known program' };
  if (acct?.exists && acct.owner && KNOWN_PROGRAMS[acct.owner]) {
    const p = KNOWN_PROGRAMS[acct.owner];
    return { category: /** @type {Category} */ (p.category), label: `${p.name} account`, basis: `account is owned by program ${p.name}` };
  }
  if (acct?.exists && acct.executable) return { category: 'program', label: 'Program', basis: 'address is an executable program' };
  if (acct?.exists && acct.owner && acct.owner !== SYSTEM_PROGRAM && acct.owner !== TOKEN_PROGRAM && acct.owner !== TOKEN_2022_PROGRAM) {
    return { category: 'program', label: `Account of program ${short(acct.owner)}`, basis: `account data is owned by program ${acct.owner}` };
  }
  if (isOnCurve(address) === false) {
    const progs = (ctx.pdaPrograms?.get(address) || []).filter((p) => KNOWN_PROGRAMS[p]);
    const pick = progs.find((p) => KNOWN_PROGRAMS[p].category === 'multisig') || progs.find((p) => KNOWN_PROGRAMS[p].category === 'lock') || progs.find((p) => KNOWN_PROGRAMS[p].category === 'pool');
    if (pick) {
      const p = KNOWN_PROGRAMS[pick];
      return { category: /** @type {Category} */ (p.category), label: `${p.name} PDA`, basis: `off-curve address (PDA); its recent transactions invoke ${p.name}` };
    }
    return { category: 'program', label: 'PDA (program-controlled)', basis: 'off-curve address: no private key exists, only a program can move these tokens' };
  }
  return { category: 'unlabeled', label: 'Wallet', basis: 'ordinary keypair wallet, no public label' };
}

/**
 * @param {{holders:{rank:number,address:string,pct:number|null,cgLabel?:string|null}[], accounts:Map<string,any>, poolAddresses?:Map<string,string>|Set<string>, pdaPrograms?:Map<string,string[]>, source:'coingecko-top-holders'|'rpc-largest-owners'}} x
 */
export function analyseHolders({ holders, accounts, poolAddresses, pdaPrograms, source }) {
  const rows = holders.map((h) => ({ ...h, ...classifyAddress(h.address, accounts.get(h.address), { poolAddresses, pdaPrograms }) }));
  const sum = (arr) => arr.reduce((s, r) => s + (r.pct || 0), 0);
  const byCat = {};
  for (const c of Object.keys(CATEGORY_TEXT)) byCat[c] = r4(sum(rows.filter((r) => r.category === c)));
  const unl = rows.filter((r) => r.category === 'unlabeled').sort((a, b) => (b.pct || 0) - (a.pct || 0));
  const top10 = rows.slice(0, 10);
  return {
    source,
    sample_size: rows.length,
    raw_top10_pct: r4(sum(top10)),
    raw_top10_labeled_pct: r4(sum(top10.filter((r) => r.category !== 'unlabeled'))),
    unlabeled_top10_pct: r4(sum(unl.slice(0, 10))),
    unlabeled_top1_pct: unl.length ? r4(unl[0].pct || 0) : 0,
    unlabeled_top1_address: unl[0]?.address ?? null,
    unlabeled_in_sample: unl.length,
    labeled_in_sample: rows.length - unl.length,
    exchange_pct: byCat.exchange,
    lock_pct: byCat.lock,
    multisig_pct: byCat.multisig,
    pool_pct: byCat.pool,
    program_controlled_pct: byCat.program,
    burn_pct: byCat.burn,
    unlabeled_pct: byCat.unlabeled,
    _rows: rows,
  };
}

/** Holder addresses worth naming the program for: unidentified PDAs holding a meaningful share. */
export function pdaProbeCandidates(holders, accounts, { minPct = 3, max = 3 } = {}) {
  return holders
    .filter((h) => (h.pct || 0) >= minPct)
    .filter((h) => {
      const c = classifyAddress(h.address, accounts.get(h.address));
      return c.category === 'program' && c.label.startsWith('PDA');
    })
    .slice(0, max)
    .map((h) => h.address);
}

const r4 = (x) => Number((x || 0).toFixed(4));
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
