# Groundtruth

**A Solana token due-diligence agent that cannot make up numbers.**

Paste a mint, ticker, GeckoTerminal link or a wallet address. Groundtruth pulls security, liquidity, holder and trading data from the CoinGecko API, reads the mint, the largest holders and their balances straight from Solana, and writes a short risk memo. A deterministic **verifier** then checks every number in that memo against an **evidence ledger** (E1, E2, …). Figures it can't match are removed, wrong citations are fixed, and the memo gets a **grounding score**. When CoinGecko's index and the chain disagree (a mint authority that came back, a developer wallet that already sold), Groundtruth says so out loud.

> Built for Superteam × CoinGecko **Long Tail: AI Agents** (Dec 2026). The whole project was built from 1 Dec 2026 onward; no earlier code is reused.

**Who it's for:** Solana memecoin traders and Telegram community admins who answer "is this token safe?" fifty times a day and can't afford a confident hallucination.

![Offline demo in the terminal](docs/screenshot-cli.png)

| Evidence report (real 1-hour-old pump token) | Who holds the supply (JUP) | Wallet audit |
|---|---|---|
| ![Evidence report](docs/screenshot-report.png) | ![Holder labels](docs/screenshot-holders.png) | ![Wallet audit](docs/screenshot-wallet.png) |

---

## Try it in 30 seconds (no keys, offline)

Requires **Node ≥ 22**. No `npm install` needed (zero dependencies).

```bash
git clone <repo> groundtruth && cd groundtruth
npm test        # 52 tests, fully offline
npm run demo    # 7 scenes from recorded real data, 0 network calls, no keys
open out/demo/index.html
```

`npm run demo` replays real CoinGecko API + Solana RPC responses recorded on 2 Dec 2026, including **two real LLM runs** (a free OpenRouter model), plus clearly labelled synthetic demo tokens:

1. **JUP**, memo written by a real LLM: MODERATE. The verifier removed one figure the model invented ("over 7 days").
2. **BONK** by ticker: LOW. Raw top-10 is 40.6%, but 20.8% of supply sits in exchange wallets; unlabeled top-10 is 23%.
3. **POINTLESS**, a 1-hour-old pump.fun token, real LLM memo: CoinGecko's top-holder index said the developer wallet held 5.26%; the chain said 0.78%. Flagged HIGH: the dev had already sold.
4. **Verifier vs a lying memo** (SYNTHETIC token, hand-written memo with planted errors): one fake number removed, three citations repaired.
5. **Wallet audit** of an active trader's wallet: 11 tokens read from Solana, priced by CoinGecko, riskiest first.
6. **Scout** over the newest Solana pools (CoinGecko megafilter), with a reason for every pass and drop.
7. **Watch alerts** (SYNTHETIC): mint authority re-enabled, liquidity pulled, holders concentrating.

## What it does

| Command | What happens |
|---|---|
| `dd <mint\|ticker\|url>` | Builds the evidence dossier (CoinGecko + Solana RPC, in parallel), labels the large holders, writes the memo (LLM with tool calling, or the deterministic writer), verifies it, and exports **JSON + a self-contained HTML evidence report**. |
| `dd <wallet>` / `wallet <address>` | **Wallet audit.** Reads every SPL and Token-2022 token the wallet holds (`getTokenAccountsByOwner`), prices them with CoinGecko's on-chain price endpoint, runs the full dossier on the largest positions and ranks them by risk. Every position links to its own evidence report. |
| `scout` | Screens the newest Solana pools (CoinGecko **megafilter**, falling back to `new_pools`) against explicit rules, deep-checks survivors on-chain, and writes a brief with a reason for every pass and drop. |
| `watch add <mint>` / `watch check` | Snapshots a token and alerts when the **mint authority is re-enabled**, a **freeze authority** appears, **liquidity drops** ≥30%, or **top-10 concentration jumps** ≥10 pp. |
| `bot` | Telegram bot: `/dd`, `/wallet`, `/scout`, `/watch`, `/unwatch`, `/watchlist`, background watchlist checks, optional scheduled scout brief. `bot-setup` registers the command menu and description. |

### Why it's not a "24/7 market agent" reskin
It doesn't summarise news or a portfolio. It's a **verification pipeline**: an evidence ledger, a claim-level numeric verifier, on-chain holder labelling, and a cross-check of CoinGecko's index against the chain. The LLM is optional. It decides which extra data to fetch and how to phrase the memo, but it can't get a number past the verifier.

---

## Live setup

```bash
cp .env.example .env
# CG_PRO_API_KEY=...            (or CG_DEMO_API_KEY=... for the Demo plan)
# SOLANA_RPC_URL=https://...    (any RPC; the public endpoint rate-limits getTokenLargestAccounts)
# LLM_API_KEY=...               (optional: OpenRouter or any OpenAI-compatible endpoint)
# LLM_MODEL=model-a,model-b     (optional fallback list, tried in order on 429/5xx/empty answers)
# TELEGRAM_BOT_TOKEN=...        (optional)
node bin/groundtruth.js config                  # shows what will be used (never prints secrets)
node bin/groundtruth.js dd <mint> --out out
node bin/groundtruth.js wallet <address> --max 8
node bin/groundtruth.js scout --max-age 12 --min-liq 20000
node bin/groundtruth.js bot-setup && node bin/groundtruth.js bot
node scripts/bot-selfcheck.js                   # live: real Telegram getMe + every command against live data
```

Flags: `--llm auto|none|fixture`, `--flag` (mark unverified figures instead of removing them), `--json`, `--quiet`.
`RECORD=1` saves live responses (CoinGecko, Solana, and the LLM conversation) into `fixtures/recorded/` for offline replay. API keys go in request headers, so they never appear in a URL, a fixture, the ledger or a report.

**Free LLMs work.** Tested on 2 Dec 2026 with OpenRouter free models that support tool calling: `nvidia/nemotron-3.5-super-vl:free` wrote both recorded memos; `baidu/ernie-5.5-flash-preview:free`, `scaledown/toolcall:free`, `nvidia/nemotron-3.5-lightning:free` and `recursive/flint-v1.0:free` also returned tool calls; `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free` (429 upstream) and `nvidia/nemotron-3-ultra-550b-a55b:free` (503 overloaded) did not. The client backs off, moves down the `LLM_MODEL` list, asks reasoning models for a low reasoning budget, and treats an empty answer as a failure. If every model fails, the deterministic writer takes over and the report lists the failures.

If the machine routes HTTPS through a proxy (`HTTPS_PROXY`), the CLI re-launches itself with `NODE_USE_ENV_PROXY=1` so Node's `fetch` uses it.

---

## How CoinGecko API is used

CoinGecko data is the core of every memo. Every call becomes a ledger entry: endpoint template, params (never the key), timestamp, the fields extracted, and links to GeckoTerminal / CoinGecko / Solscan.

| Endpoint | Used for | Plan |
|---|---|---|
| `GET /onchain/networks/solana/tokens/{address}/info` | GT Score, holder count and distribution, **mint/freeze authority status**, honeypot flag, **developer address + developer holding %**, socials | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools` | price, FDV, market cap, **total liquidity**, 24h volume, supply, decimals | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}/pools` | every pool: liquidity, volume, buys/sells, age, DEX, community suspicious reports. **Pool addresses also label pool vaults among the holders.** | Demo+ |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | 72 hourly candles → change, drawdown, range | Demo+ |
| `GET /onchain/networks/solana/pools/{pool}/trades` | last 300 trades → buy/sell split, net flow, distinct wallets, top wallet's share | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | the 20 largest wallets, which Groundtruth then labels on-chain and re-reads live | Analyst |
| `GET /onchain/networks/solana/tokens/{address}/holders_chart` | holder-count trend | Analyst |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | **wallet audit**: prices every token in the wallet (batches of 30) | Demo+ |
| `GET /onchain/pools/megafilter` | scout: server-side filters (age, liquidity, tx count) | Analyst |
| `GET /onchain/networks/solana/trending_pools` | bot self-check picks a fresh trending token | Demo+ |
| `GET /onchain/search/pools` | ticker → mint, and **impersonation detection** (several mints sharing one ticker) | Demo+ |
| `GET /coins/solana/contract/{address}` | listing: rank, aggregated price, **categories** (used to recognise issuer-controlled assets such as stablecoins and tokenized stocks, and as an "established token" signal) | Demo+ |
| `GET /coins/categories` | sector context | Demo+ |
| `GET /insights?coin_id=` | CoinGecko AI coin insights, quoted in the memo | Analyst |
| `/onchain/networks/solana/pools/{pool}`, `/onchain/networks/solana/tokens/{address}/trades` | agent tools the LLM can call to dig deeper | Demo+ / Analyst |

Client (`src/sources/coingecko.js`): Pro/Analyst or Demo key from env; retries 429/5xx with backoff and `Retry-After`; client-side rate limit; memory + disk cache; Analyst-only endpoints switch off cleanly on a Demo key ("skipped (plan)").

**Attribution** follows the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide): "Data provided by CoinGecko" and "On-chain data provided by GeckoTerminal", linked with `?utm_source=groundtruth&utm_medium=referral`, placed directly under the data (memo, holder table, evidence ledger, wallet table) and in the footer, in the CLI and in every Telegram message. Text attribution only (no modified logos). The project does not claim any partnership or endorsement.

## How Solana is used

Groundtruth reads the chain directly and treats it as the source of truth:
- **Mint account** (`getAccountInfo`, jsonParsed): mint and freeze authority, supply, decimals, token program, and **Token-2022 extensions**. Flagged: `permanentDelegate`, `transferFeeConfig` (fee %), `transferHook`, `defaultAccountState=frozen`, `nonTransferable`, `pausableConfig`, `mintCloseAuthority`.
- **Who holds the supply** (`getMultipleAccounts` on the 20 largest holders + `getTokenLargestAccounts` owners). Each holder is labeled from on-chain facts:
  - its account is owned by a known program: DEX pool state (Raydium, Orca, Meteora, PumpSwap, pump.fun, Phoenix, OpenBook, Lifinity…), a lock/vesting/staking escrow (Jupiter Lock, Jupiter Locked Voter, Streamflow, Bonfida Vesting), or a Squads multisig. Every program id was checked to be an executable account on mainnet;
  - it is one of the token's pools (pool addresses from CoinGecko);
  - it is **off the ed25519 curve**, i.e. a PDA with no private key that only a program can move (curve check implemented in `src/util/curve.js`, no dependencies). For large PDAs, recent transactions (`getSignaturesForAddress` + `getTransaction`) are sampled to name the program;
  - it is a publicly attributed exchange or custodian wallet (a short list, each entry with its source URL).
  Anything else is an **unlabeled** keypair wallet. Risk rules use the unlabeled share; the raw share is still shown.
- **Live balances** (`getTokenAccountsByOwner`): the developer wallet CoinGecko names and the largest unlabeled wallets are re-read on-chain, so a dump since CoinGecko last indexed holders is caught.
- **Wallet audit** (`getTokenAccountsByOwner` over both token programs): every token a wallet holds, then a dossier per position.
- **Cross-check**: authorities, supply, decimals, top-10 share, developer holding and key holder balances are compared between CoinGecko and the chain. A live authority the index reports as revoked, a minted supply, or a developer wallet that sold is flagged HIGH.
- **Watch** re-reads the mint account on every check, so a re-enabled mint authority alerts before any indexer notices.

All Solana reads go through `SOLANA_RPC_URL` (any provider), with retry/backoff on 429.

---

## Risk calibration (blue chips are not falsely alarmed)

Raw "top-10 holders" is the number every explorer shows, and it makes blue chips look dangerous, because exchanges, vesting locks, team multisigs and pool vaults sit at the top. Groundtruth labels them first:

| Token (live, 2 Dec 2026) | Raw top 10 | Labeled | Top 10 **unlabeled** | Level |
|---|---|---|---|---|
| JUP | 64.6% | 59.9% program-controlled PDAs, 5.3% Jupiter lock/staked, 0.9% Binance | 5.0% | MODERATE (one medium: 59.9% in unidentified program custody, check the unlock schedule) |
| BONK | 40.6% | 20.8% exchanges (Robinhood custody, Binance) | 23.0% | LOW |
| POINTLESS (1 h old) | 34.2% (index) | 11.9% PumpSwap pool | 12.8% | ELEVATED: dev wallet 5.26% in the index, 0.78% on-chain now; thin liquidity; 84% drawdown |

Other calibrations, all documented in `src/analysis/risk.js`:
- **Established-token signals** (CoinGecko rank ≤ 500, ≥ 50,000 holders, main pool ≥ 180 days) turn market-structure noise into context: on-chain liquidity vs FDV (most volume is on CEXs), one big wallet in a 300-trade sample of a deep pool, a single stray community report. **Security rules are never softened.**
- **Issuer-controlled assets** (USDC, USDT, PYUSD, and anything CoinGecko lists under Stablecoins / Tokenized Stocks / RWA categories) keep their authority flags as context, not red flags, with the note that the issuer can still mint, freeze or claw back.

## Risk rules
- **Critical:** mint authority live, honeypot.
- **High:** freeze authority live, risky Token-2022 extension, liquidity < $10K, unlabeled top-10 > 50%, one unlabeled wallet > 20%, dev holding > 20%, CoinGecko/chain disagreement (incl. a developer wallet that sold since indexing).
- **Medium:** liquidity < $50K, liquidity < 2% of FDV, volume > 50× liquidity, unlabeled top-10 > 30%, one unlabeled wallet > 10%, ≥ 40% of supply in unidentified program custody, dev > 10%, < 100 holders, pool < 24h old, sells > 2× buys, drawdown > 50%, one wallet > 40% of recent volume, no trade for 24h, GT Score < 30, community reports, ambiguous ticker.

Level: any critical, or two or more highs → HIGH; one high or two or more mediums → ELEVATED; one medium → MODERATE; otherwise LOW. These are documented heuristics, not advice.

## The verifier (how "grounded" is enforced)

`src/verify/verifier.js`. Deterministic, with no LLM involved.
1. Addresses, URLs, dates and ledger strings such as token names are masked out.
2. Every numeric claim is extracted: `$1.2M`, `-4.6%`, `14.5 pp`, `825,209`, `5.4 hours`, `304x`, `about`/`over` qualifiers. Time windows (`24h`), ranks (`top 10`), ranges and years are not claims.
3. Each claim is bound to the `[E#]` in its sentence and must match a field of a **compatible type** (`$` → `*_usd`, `%` → `*_pct`, durations → `*_hours`/`*_days`), within the precision written, with direction words agreeing with the sign.
4. Status: **verified**, **miscited** (citation fixed), **uncited** (citation added), or **unverified** (removed, or flagged with `--flag`).
5. Grounding score = verified ÷ all claims, measured on the raw memo before repairs.

Derived numbers (ratios, gaps, labeled/unlabeled shares) are computed deterministically as their own ledger entries; the LLM is told to cite them rather than do arithmetic. The verifier checks numbers, not wording: a qualitative sentence can still be wrong, which is why every report keeps the raw memo, the claim table and the evidence.

## Real model runs (recorded, replayable)

| Token | Model | Grounding | What the verifier did |
|---|---|---|---|
| JUP | `nvidia/nemotron-3.5-super-vl:free` | 92% (24/26) | removed "over 7 days" (no such window in the ledger); added a citation to an uncited 59.9% |
| POINTLESS | `nvidia/nemotron-3.5-super-vl:free` | 90% (9/10) | added the citation for an uncited 84.4% drawdown |

Replay them with `FIXTURES=1 node bin/groundtruth.js dd <mint> --llm fixture` (or `npm run demo`). The files are `fixtures/recorded/llm/*.json`: every model step, the model name, token usage, and the fallbacks that failed.

---

## Fixtures: real vs synthetic

- `fixtures/recorded/` holds **real** CoinGecko API, Solana RPC and LLM responses captured with `RECORD=1` on 2 Dec 2026 (JUP, BONK, the POINTLESS pump token, the wallet audit and its positions, one megafilter scout run). Each file carries `"_recorded": true` and its capture time; offline replay measures ages as of that time.
- `fixtures/cg`, `fixtures/rpc`, `fixtures/llm` and `fixtures/variants` are **synthetic**: hand-built from documented response shapes by `scripts/make-synthetic-fixtures.js`, with obviously fake `SYNDEMo…` mints and `"_synthetic": true`. Every report built from them shows a **SYNTHETIC FIXTURE DATA** banner. The scripted memo with planted errors is hand-written, not model output.
- A test fails if any fixture lacks its marker or contains anything key-like.

## Layout

```
bin/groundtruth.js          CLI (dd, wallet, scout, watch, bot, bot-setup, config)
scripts/demo.js             npm run demo: offline 7-scene demo + out/demo/index.html
scripts/bot-selfcheck.js    live Telegram + data self-check
src/config.js               env + .env, plan selection
src/sources/                CoinGecko client, Solana RPC + parsers, fixture record/replay
src/collect/                input resolution, parallel collection, fixed-order ledger, derived metrics
src/labels/known.js         known programs, AMM authorities, attributed exchange wallets, issuer stablecoins
src/analysis/holders.js     holder labelling, raw vs unlabeled concentration
src/analysis/crosscheck.js  CoinGecko vs chain (authorities, supply, holders, developer wallet)
src/analysis/risk.js        risk rules + calibration
src/agent/                  tool-calling loop, OpenAI-compatible client with model fallback, deterministic writer
src/verify/verifier.js      claim extraction + verification + repair
src/wallet/wallet.js        wallet audit + wallet report
src/report/html.js          HTML evidence report + JSON export
src/scout/, src/watch/, src/bot/   scout, watchlist, Telegram bot
src/util/curve.js           base58 + ed25519 on-curve check (PDA detection)
test/                       52 node:test tests (offline)
```

## Speed (first answer in seconds, not minutes)

`/dd` used to take 85-115 s live. Measured with `groundtruth dd <mint> --timings` (stage and per-call timings):
the Solana public RPC rate-limits `getTokenLargestAccounts` and `getTransaction` (429 with long Retry-After), and
the free DeepSeek model spent ~1,000 reasoning tokens per step over two steps. Now:

* every evidence call starts as soon as its own inputs exist (CoinGecko never waits for a slow Solana read);
* Solana reads have time budgets (`RPC_BUDGET_MS`, `PDA_BUDGET_MS`); a source that cannot answer in time is listed
  under gaps as *unavailable this run*, never estimated; immutable reads (transactions) and short-lived account
  reads are cached in-process;
* the LLM runs with thinking off for DeepSeek (`LLM_THINKING`), inside `LLM_BUDGET_MS`; if another tool round
  would not fit, the next step asks for the answer; over budget, the deterministic writer is used and labelled;
* Telegram: an instant ack is edited into the **risk card** (deterministic rules, no AI, verified like the memo) as
  soon as the evidence is in, then the verified memo, then the HTML evidence report.

The verifier and grounding rules are unchanged.

## Limitations / honest notes
- CoinGecko's holder data is marked Beta and is an index snapshot; Groundtruth re-reads key wallets live, but only the developer wallet and the 3 largest unlabeled wallets.
- Holder labels cover programs and a short attributed exchange list. A PDA whose program can't be named from its recent transactions stays "program-controlled"; an exchange not on the list stays "unlabeled" (conservative).
- The trade sample is the latest 300 trades in the main pool, not a full history.
- The verifier checks numbers, not prose.
- The Telegram bot needs a long-running process (`groundtruth bot`); it was verified live with `scripts/bot-selfcheck.js` (real Telegram API for the bot profile, captured replies).
- Not financial advice.

## License
MIT
