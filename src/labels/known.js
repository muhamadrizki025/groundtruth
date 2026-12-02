// @ts-check
// Known Solana programs and entity wallets used to label large holders.
// Programs: every id below was checked on mainnet to be an executable account (getMultipleAccounts,
// 2 Dec 2026). Names are the protocols' published program ids.
// Exchange wallets: only addresses with a public attribution are listed, each with its source URL.
// An address that is on no list is NOT assumed to be anything: it stays "unlabeled".

/** @typedef {'pool'|'lock'|'multisig'|'exchange'|'program'|'burn'} LabelCategory */

/** Programs whose accounts hold tokens on behalf of others. category = what holding through them means. */
export const KNOWN_PROGRAMS = {
  // DEX / AMM / launchpad (liquidity, not a holder)
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': { name: 'Raydium AMM v4', category: 'pool' },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { name: 'Raydium CPMM', category: 'pool' },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { name: 'Raydium CLMM', category: 'pool' },
  LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj: { name: 'Raydium LaunchLab', category: 'pool' },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { name: 'Orca Whirlpools', category: 'pool' },
  '9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP': { name: 'Orca Token Swap v2', category: 'pool' },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { name: 'Meteora DLMM', category: 'pool' },
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: { name: 'Meteora Dynamic AMM', category: 'pool' },
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: { name: 'Meteora DAMM v2', category: 'pool' },
  dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN: { name: 'Meteora Dynamic Bonding Curve', category: 'pool' },
  '24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi': { name: 'Meteora Vault', category: 'pool' },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { name: 'PumpSwap AMM', category: 'pool' },
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': { name: 'pump.fun bonding curve', category: 'pool' },
  PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY: { name: 'Phoenix', category: 'pool' },
  srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX: { name: 'OpenBook v1', category: 'pool' },
  opnb2LAfJYbRMAHHvqjCwQxanZn7ReEHp1k81EohpZb: { name: 'OpenBook v2', category: 'pool' },
  '2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c': { name: 'Lifinity v2', category: 'pool' },
  MERLuDFBMmsHnsBPZw2sDQZHvXFMwp8EdjudcU2HKky: { name: 'Mercurial', category: 'pool' },
  SoLFiHG9TfgtdUXUjWAxi3LtvYuFyDLVhBWxdMZxyCe: { name: 'SolFi', category: 'pool' },
  obriQD1zbpyLz95G5n7nJe6a4DPjpFwa5XYPoNm113y: { name: 'Obric v2', category: 'pool' },
  HyaB3W9q6XdA5xwpU4XnSZV94htfmbmqJXZcEbRaJutt: { name: 'Invariant', category: 'pool' },
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { name: 'Jupiter Aggregator v6', category: 'program' },
  // Locks / vesting / staking (supply that cannot move freely)
  LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn: { name: 'Jupiter Lock (vesting)', category: 'lock' },
  voTpe3tHQ7AjQHMapgSue2HJFAh2cGsdokqN3XqmVSj: { name: 'Jupiter Locked Voter (staked JUP)', category: 'lock' },
  strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m: { name: 'Streamflow (vesting)', category: 'lock' },
  CChTq6PthWU82YZkbveA3WDf7s97BWhBK4Vx9bmsT743: { name: 'Bonfida Token Vesting', category: 'lock' },
  // Multisigs (team / treasury custody)
  SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu: { name: 'Squads v3 multisig', category: 'multisig' },
  SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf: { name: 'Squads v4 multisig', category: 'multisig' },
};

/** Authority PDAs that own AMM vault token accounts. */
export const KNOWN_AUTHORITIES = {
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1': { name: 'Raydium AMM v4 authority', category: 'pool' },
  GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL: { name: 'Raydium CPMM authority', category: 'pool' },
};

/** Exchange / custodian wallets with a public attribution. */
export const KNOWN_WALLETS = {
  '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM': { name: 'Binance (hot wallet)', category: 'exchange', source: 'https://solscan.io/account/9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' },
  '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9': { name: 'Binance 2', category: 'exchange', source: 'https://gist.github.com/andrewn6/d3718022044435bff899823d6413dfa7' },
  '51yZyDSnec4xnUv7XLRVYcDyV4x3wUtzrDcRaYbmQU5j': { name: 'Robinhood (custody)', category: 'exchange', source: 'https://arkm.com/explorer/address/51yZyDSnec4xnUv7XLRVYcDyV4x3wUtzrDcRaYbmQU5j' },
  '4xLpwxgYuPwPvtQjE94RLS4WZ4aD8NJYYKr2AJk99Qdg': { name: 'Robinhood (hot wallet)', category: 'exchange', source: 'https://vybe.fyi/wallets/whales' },
  '7mhcgF1DVsj5iv4CxZDgp51H6MBBwqamsH1KnqXhSRc5': { name: 'Upbit (hot wallet)', category: 'exchange', source: 'https://vybe.fyi/wallets/whales' },
  '1nc1nerator11111111111111111111111111111111': { name: 'Solana incinerator (burn)', category: 'burn', source: 'https://solana.com' },
};

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';

/**
 * Issuer-controlled tokens whose live mint/freeze authority (and, for PYUSD, Token-2022 controls) is
 * expected: regulated stablecoins. Authority flags are kept but shown as context, not red flags.
 * Mint ids are the issuers' published Solana mints (checked against CoinGecko's on-chain token data).
 */
export const KNOWN_ISSUER_TOKENS = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { name: 'USDC (Circle)' },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { name: 'USDT (Tether)' },
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': { name: 'PYUSD (Paxos / PayPal)' },
};
