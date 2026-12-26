# Carapace

[![License: MIT](https://img.shields.io/badge/License-MIT-0D9488.svg)](./LICENSE)
![Scope: v0.2 Solana Guard](https://img.shields.io/badge/Scope-v0.2%20Solana%20Guard-0F172A.svg)
![Custody: Non-Custodial](https://img.shields.io/badge/Custody-Zero%20Custody-047857.svg)
![Safe-Route Fee: 0 bps Hackathon](https://img.shields.io/badge/Safe--Route%20Fee-0%20bps%20Hackathon-0D9488.svg)

**Carapace** is a non-custodial Solana pre-sign security firewall, bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route builder powered by CoinGecko on-chain data that snipes Token-2022 traps, wash liquidity, and xStocks peg dislocations before returning a cited verdict and an unsigned swap transaction.

---

## 3-Stage Pre-Sign Pipeline

Every evaluation in `v0.2` executes the same three-stage, demand-driven pipeline with zero background polling loops and zero database dependencies:

```mermaid
flowchart LR
  Req["Client / Agent Request\n(mint, inputMint, amountAtomic, mode)"] --> Collectors

  subgraph Collectors["Stage 0: Parallel Collectors (4,500 ms timeout · SWR Cache)"]
    direction TB
    C1["CoinGecko / GeckoTerminal\n(Market, Pools, gtVerified, RWA list)"]
    C2["Solana JSON-RPC\n(SPL / Token-2022 + LargestAccounts)"]
    C3["Jupiter Swap V2 /order\n(Read-only Entry + Exit Simulation)"]
    C4["Pyth Hermes v2\n(Conditional xStocks Equity Feed)"]
  end

  Collectors --> Gate["Stage 1: Deterministic Policy Gate (Zero LLM · BigInt Math)\nVerdicts: EXECUTE | CAUTION | WAIT_STALE_NAV | BLOCK_RISK | NO_POOL"]

  Gate -->|"BLOCK_RISK / NO_POOL / WAIT_STALE_NAV / explain=false"| ShortCircuit["Zero-LLM Short-Circuit\n($0.00 cost · model: null · SHA-256 auditHash)"]
  Gate -->|"EXECUTE / CAUTION with explain=true"| Quarantine["Stage 2: Metadata Quarantine (API-04)\nStrip description/websites/socials if gtVerified != true"]

  Quarantine --> Narrator["Bounded Citation Narrator (Gemini 2.5 Flash-Lite)\nNEW-API-03: HTTPS allowlist + zero uncited digits + graceful card drop"]

  ShortCircuit --> RouteGate
  Narrator --> RouteGate

  RouteGate{"Stage 3: Safe-Route Policy Re-Check\nPOST /api/v1/swap/build"}
  RouteGate -->|"BLOCK_RISK / NO_POOL / unacked CAUTION on swap_with_memo"| Blocked["HTTP 422 POLICY_GATE_BLOCKED\n(mode: memo_only still allowed)"]
  RouteGate -->|"EXECUTE or acknowledged CAUTION / WAIT_STALE_NAV"| UnsignedTx["Unsigned v0 Transaction via Jupiter Swap V2 /build\n+ Optional Solana Memo v2 Receipt (Zero Custody, Zero payer)"]
```

---

## Quickstart & Setup

### Prerequisites

- **Node.js `>=24.0.0`** (CI runs Node 24)
- **`pnpm@12.21.0`** (`corepack enable` or `pnpm` 12.21.0)
- **`gitleaks`** (required by `.husky/pre-commit` for staged secret scanning; install via `sudo apt-get install -y gitleaks` on Ubuntu 24.04 or `brew install gitleaks` on macOS)

### Local Installation

```bash
git clone https://github.com/nicky-ru/carapace.git
cd carapace
pnpm install --frozen-lockfile
cp .env.example .env
```

All upstream API keys in `.env.example` are optional in `v0.2`: without paid keys, Carapace automatically falls back to keyless GeckoTerminal (`api.geckoterminal.com/api/v2`), public Solana JSON-RPC, keyless Jupiter Swap V2 (`0.5 RPS`), keyless Pyth Hermes v2 discovery, and SHA-256 verified Recorded Replay fixtures (`mode: "replay"`), with LLM narration short-circuited at `$0.00` unless `GOOGLE_GENERATIVE_AI_API_KEY` is provided and `explain: true` is requested on `EXECUTE`/`CAUTION`.

| Variable | Default (`v0.2`) | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3001` | Stateless Express 5 HTTP port |
| `PUBLIC_BASE_URL` | `http://localhost:3001` | Origin embedded in `/openapi.json`, `/llms.txt`, `/SKILL.md`, and `/.well-known/agent-registration.json` |
| `TRUST_PROXY_HOPS` | `1` | Express `trust proxy` hop count for accurate per-IP rate limiting behind reverse proxies |
| `COINGECKO_MODE` | `auto` | Telemetry cascade (`auto \| analyst \| demo \| replay`) |
| `COINGECKO_PRO_API_KEY` | *(empty)* | Optional CoinGecko Analyst/Pro API key (`x-cg-pro-api-key`) |
| `COINGECKO_DEMO_API_KEY` | *(empty)* | Optional CoinGecko Demo API key (`x-cg-demo-api-key`) |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Solana JSON-RPC endpoint for `getAccountInfo`, `getTokenLargestAccounts`, `getLatestBlockhash` |
| `JUPITER_API_KEY` | *(empty)* | Optional Jupiter Portal key (`x-api-key`) raising `/swap/v2` rate limits |
| `PYTH_API_KEY` | *(empty)* | Optional Pyth Hermes Bearer token for authenticated `/v2/updates/price/latest` |
| `GOOGLE_GENERATIVE_AI_API_KEY` | *(empty)* | Optional Gemini key for `explain: true` (`gemini-2.5-flash-lite` / `gemini-2.5-flash`) |
| `CARAPACE_HACKATHON_FEE_ZERO` | `true` | Forces `0 bps` Safe-Route protocol fee and omits `feeAccount` in Hackathon Mode |
| `CARAPACE_FEE_BPS_TIER_CORE` | `10` | Mainnet target fee (bps) for Core / xStocks routes |
| `CARAPACE_FEE_BPS_TIER_LONGTAIL` | `15` | Mainnet target fee (bps) for Long-Tail routes |
| `CARAPACE_JUPITER_FEE_ACCOUNT_USDC` | *(empty)* | Initialized USDC fee ATA checked on-chain before attaching non-zero fee |
| `CARAPACE_JUPITER_FEE_ACCOUNT_WSOL` | *(empty)* | Initialized WSOL fee ATA checked on-chain before attaching non-zero fee |

### Build, Verify & Run

```bash
# 1. Build all workspace packages and apps
pnpm build

# 2. Run the full offline quality gate (Biome + TypeScript + Vitest + Knip + jscpd)
pnpm verify

# 3. Run the fast hackathon verify gate (lint + typecheck + offline tests)
pnpm verify:hackathon

# 4. Run the secret scanner
gitleaks detect --source . --no-git --redact

# 5. Start the stateless API server (http://localhost:3001)
pnpm --filter @carapace/api dev

# 6. Start the web security terminal (http://localhost:5173, proxies API & discovery to :3001)
pnpm --filter @carapace/web dev
```

### Live Mode vs. Recorded Replay Mode

- **Live Mode (`mode: "live"`, `dataMode: "LIVE_ANALYST" | "LIVE_DEMO"`)**: Runs demand-driven collectors with `4,500 ms` timeouts backed by an in-memory TTL + Stale-While-Revalidate (`SwrCache`, `45s` guard TTL / `10m` metadata TTL) with singleflight deduplication (`packages/agent-core/src/cache.ts`). Zero background `setInterval` polling and zero databases.
- **Recorded Replay Mode (`mode: "replay"`, `dataMode: "RECORDED_REPLAY"`)**: Loads raw upstream JSON snapshots from `fixtures/replay/` (`jup-usdc-safe.json`, `token2022-trap.json`, `wash-pool-trap.json`, `nvdax-xstock.json`, plus a deterministic `no-pool` preset), verifies SHA-256 checksums against `fixtures/replay/manifest.json`, and evaluates them through the **exact same** `parse*Raw()` decoders, native `BigInt` math, and `sniper-rules.ts` engine—never hardcoded verdicts. Replay responses always set `dataMode: "RECORDED_REPLAY"` and a non-null `recordedAt` capture timestamp.

### HTTP API, Machine Discovery & MCP

All schemas, discovery documents, and MCP tool definitions are generated from a single Zod source of truth in `packages/schemas/src/discovery.ts`:

| Surface | Path / Command | Description |
| :--- | :--- | :--- |
| **Presets** | `GET /api/v1/presets?mode=live\|replay` | Curated Safe, Token-2022 Trap, Wash-Pool Trap, xStock, and No-Pool presets (`Cache-Control: public, max-age=15, stale-while-revalidate=45`) |
| **Pre-Sign Guard** | `POST /api/v1/guard/solana` & `GET /api/v1/guard/solana/:mint` | Evaluates SPL/Token-2022, pool telemetry, Jupiter exit simulation, and Pyth xStock pegs; always returns HTTP `200` for all 5 `GuardVerdict` states (`EXECUTE`, `CAUTION`, `WAIT_STALE_NAV`, `BLOCK_RISK`, `NO_POOL`). Optional `inputMint` defaults to USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 6 decimals); pass WSOL (`So11111111111111111111111111111111111111112`, 9 decimals) for SOL. Responses echo `telemetry.jupiterSimulation.{inputMint, inputMintSymbol, inputMintDecimals, inputMintDefaulted}` |
| **Safe-Route Build** | `POST /api/v1/swap/build?mode=live\|replay` | **Requires `inputMint` explicitly** (HTTP `400 INVALID_REQUEST` when omitted). Returns unsigned Solana v0 tx (`unsignedTransactionBase64`) + Memo v2 receipt (`swap_with_memo` or standalone `memo_only`), echoing `inputMint`, `inputMintSymbol`, `inputMintDecimals`, and `inputMintDefaulted: false`, validating both SOL rent/fees (`preflight.hasSufficientSol`) and taker SPL/SOL input balance (`preflight.hasSufficientInputBalance`, `preflight.walletInputBalanceAtomic`, `preflight.requiredInputAmountAtomic`), plus `expiresAt`, `validForSeconds` (~60s), and `signingGuidance` (obtain user approval first, then rebuild immediately before signing); enforces HTTP `422 POLICY_GATE_BLOCKED` on blocked or unacknowledged risk verdicts |
| **Discovery** | `GET /llms.txt`, `GET /openapi.json`, `GET /SKILL.md`, `GET /.well-known/agent-registration.json`, `GET /.well-known/security.txt` | Single-sourced OpenAPI 3.1.0 spec, LLM directory, agent skill guide, service registration manifest, and RFC 9116 security contact |
| **MCP (HTTP)** | `POST /mcp` | Streamable HTTP MCP endpoint exposing `carapace_guard_solana` and `carapace_build_safe_swap` |
| **MCP (stdio)** | `pnpm --filter @carapace/api mcp:stdio` | Local stdio MCP server for agent runtimes |

---

### HTTP rate limits

Each API instance counts requests per client IP in separate 60-second windows.
Presets and guard share 30 requests. Swap build and broadcast share 10.
Assets and all other `/api/v1` paths share 30. HTTP `POST /mcp` gets 30
requests independently of REST. MCP stdio is unaffected.

Requests count before JSON parsing and authorization, including denied requests.
Check `X-RateLimit-Limit` and `X-RateLimit-Remaining`. On HTTP 429
(`RATE_LIMIT_EXCEEDED`), wait the number of seconds in `Retry-After`.
Discovery documents, CORS preflight and `/health` are exempt. Vercel routes
`/health` to the web service. Direct access to Express exposes the health
handler without authentication.

## How CoinGecko API Is Used

Carapace uses CoinGecko on-chain endpoints exclusively through Demo-safe routes (`packages/solana-intel/src/coingecko-client.ts`) and never depends on Analyst-only endpoints for core safety verdicts:

| Endpoint | Plan Tier | Role in Carapace `v0.2` | SWR TTL |
| :--- | :--- | :--- | :--- |
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools` | Demo-Safe | Spot USD price, FDV, aggregate pool reserve USD, 24h volume, and primary pool discovery | `45s` (guard cache) |
| `GET /onchain/networks/solana/tokens/{address}/info` | Demo-Safe | `gt_score`, `gt_verified`, authority hints, `holders.distribution_percentage.top_10` fallback, and metadata quarantined when `gtVerified !== true` | `10m` (`5m` SWR) |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Demo-Safe | Pool creation age (`poolAgeHours`), 24h buy/sell txns, and unique trader counts for wash-trading & bot-ratio heuristics | `45s` (guard cache) |
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | Demo-Safe | Single-credit batch summary for preset bar pricing & depth (up to 30 mints) | `60s` (`60s` SWR) |
| `GET /rwas/list` | Demo-Safe | Cached RWA catalog matching to identify Solana tokenized equities / xStocks | `6h` (`1h` SWR) |
| `GET /rwas/issuers/{id}` | Demo-Safe (Pro -> Demo -> Keyless cascade) | Solana mint list for one issuer (`tokens[].platforms.solana`, `tokens[].symbol`). This payload has no `gt_verified`; that flag stays on GeckoTerminal token `/info` (`attributes.gt_verified`) and is required together with the issuer list before any authority downgrade | `6h` (`18h` SWR) |

### `COINGECKO_MODE` Cascade & 31 Dec 2026 Analyst Expiry Resilience

- **`COINGECKO_MODE=auto|analyst|demo|replay`**: In `auto` mode, Carapace tries **Analyst** (`https://pro-api.coingecko.com/api/v3/onchain`, `x-cg-pro-api-key`) -> **Demo** (`https://api.coingecko.com/api/v3/onchain`, `x-cg-demo-api-key`) -> **keyless GeckoTerminal** (`https://api.geckoterminal.com/api/v2`) -> clean HTTP 200 degraded telemetry (`COINGECKO_DEGRADED`), or offline `RECORDED_REPLAY` when `mode=replay`.
- **Survives 31 Dec 2026 Key Expiry at `$0/mo`**: Because Analyst keys expire 31 Dec 2026 (locking `/top_holders` and dropping quota), primary top-10 concentration is computed permanently from direct Solana JSON-RPC `getTokenLargestAccounts` + `getTokenSupply` (`BigInt`), exit liquidity comes from Jupiter Swap V2 `/order`, equity references come from Pyth Hermes v2, and preset demos remain reproducible offline via SHA-256 verified Recorded Replay snapshots.
- **Zero Data Resale**: Carapace never resells raw CoinGecko JSON or gates telemetry behind x402 paywalls; `v0.2` uses `FreePassPaymentGate` (`$0.00`).

---

## How Solana Is Used

### 1. Direct JSON-RPC SPL & Token-2022 Extension Decoding (`packages/solana-intel/src/solana-rpc.ts`)

Carapace executes lightweight `fetch` + Zod JSON-RPC calls (`commitment: "confirmed"`, `4,500 ms` timeout) directly against `SOLANA_RPC_URL`:

- **`getAccountInfo(mint, { encoding: "jsonParsed" })`**: Distinguishes SPL Token (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) vs. Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`), reads `decimals`, `supply`, `mintAuthority`, `freezeAuthority`, and decodes `extensions[]`:
  - `permanentDelegate` -> `TOKEN2022_PERMANENT_DELEGATE` (`BLOCK_RISK` on standard tokens). A mint is `REGULATED_RWA_AUTHORITY` (INFO, +0) only when its exact base58 address is in the CoinGecko issuer list or the offline NVDAx/TSLAx seed (or is canonical USDC/USDT), `gt_verified === true`, and every active `mintAuthority`, `freezeAuthority`, `permanentDelegate`, `pausableConfig.authority`, and `confidentialTransferMint.authority` is null or in that issuer's pinned set. `paused === true` stays `TOKEN2022_MINT_PAUSED` (`BLOCK_RISK`)
  - `transferHook` -> `TOKEN2022_TRANSFER_HOOK` (flagged **only** when `programId !== null` and `active === true`)
  - `transferFeeConfig` -> extracts `newerTransferFee.transferFeeBasisPoints` and `transferFeeConfigAuthority` mutability (`> 500 bps` -> `BLOCK_RISK`; `1–500 bps` -> `CAUTION`, escalating to `BLOCK_RISK` when mutable and `roundTripLossBps >= 500`)
  - `nonTransferable` -> `TOKEN2022_NON_TRANSFERABLE` (`BLOCK_RISK`)
  - `defaultAccountState` -> `TOKEN2022_DEFAULT_FROZEN` when `accountState === "frozen"`
  - `pausableConfig` / `pausable` -> `TOKEN2022_PAUSABLE`
  - `mintCloseAuthority` -> `TOKEN2022_MINT_CLOSEABLE`
- **`getTokenLargestAccounts`**: Computes exact native `BigInt` top-10 concentration (`computeTop10ConcentrationBps`), cleanly returning `null` if RPC throttles so `guard-service.ts` falls back to `/info` `top_10`.

### 2. Jupiter Swap V2 Dual-Path (`/order` vs. `/build`) (`packages/solana-intel/src/jupiter-v2.ts`)

- **Read-Only Round-Trip Trap Simulation (`GET https://api.jup.ag/swap/v2/order` without `taker`)**:
  1. Quotes entry (`inputMint -> targetMint` at exact `amountAtomic` `BigInt`) -> `entryOutAmount`.
  2. Quotes exit (`targetMint -> inputMint` at `entryOutAmount`) -> `exitOutAmount`.
  3. Computes exact `BigInt` `roundTripLossBps`. Missing exit routes emit `BLOCK_RISK` (`NO_EXIT_ROUTE`); loss `>= 1,000 bps` emits `BLOCK_RISK` (`HIGH_ROUND_TRIP_SLIPPAGE`); `200–999 bps` emits `CAUTION` (`MODERATE_ROUND_TRIP_SLIPPAGE`).
- **Unsigned Safe-Route Transaction Construction (`GET https://api.jup.ag/swap/v2/build`)**:
  - Passes `transactionVersion="0"`, Lighthouse-safe `maxBytes="820"` with Memo v2 / `maxBytes="900"` without Memo v2 (retrying once at `maxBytes="720"` when serialized size exceeds `976` bytes or Memo v2 overflows), explicit Compute Unit headroom (`+50,000` Lighthouse, `+30,000` injected ATA, `+20,000` Memo) inside Solana's `1,232`-byte v0 packet limit, and policy-capped `slippageBps`.
  - Validates both string and 32-byte `number[]` blockhashes (`normalizeJupiterBlockhash`), hydrates `AddressLookupTableAccount` objects from `addressesByLookupTableAddress`, and returns an unsigned `VersionedTransaction` (`v0`) for client-side Phantom/Solflare signing.
  - **Phantom MCP `simulate` Guidance**: Agent integrators calling Phantom MCP `simulate` on Carapace's `unsignedTransactionBase64` should omit `url` (Carapace is a stateless API/MCP builder, and passing an unreviewed origin such as `*.vercel.app` can trigger `RELIABLE_SIMULATION_NOT_POSSIBLE`).
  - **Short-Lived Blockhash Expiry (~60s)**: Unsigned transactions expire ~60 seconds after build (`expiresAt`, `validForSeconds`, `lastValidBlockHeight`, and `signingGuidance`). Obtain user approval first, then call `/api/v1/swap/build` immediately before wallet signing and broadcast.
  - **Intermediate account rent** — Safe-Route REST and MCP builds list taker-owned accounts expected to be created and left open in `preflight.intermediateAtasCreated` (address, mint, rentLamports). Their refundable `estimatedIntermediateAtaRentLamports` is already included in `estimatedAtaRentLamports`. Unknown account existence is excluded from the breakdown. The web app rebuilds on acceptance and requests another review if the list changes.
  - **Required `inputMint` & Preflight Balance Validation**: On read-only `guard/solana`, omitted `inputMint` defaults to USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 6 decimals) with `inputMintDefaulted: true`. On `POST /api/v1/swap/build`, **`inputMint` is required** (HTTP `400 INVALID_REQUEST` if omitted — pass USDC or WSOL `So11111111111111111111111111111111111111112`, 9 decimals matching `amountAtomic`). Swap `preflight` checks both SOL rent/fees (`hasSufficientSol`) and taker SPL/Token-2022/SOL input balance (`inputAtaAddress`, `walletInputBalanceAtomic`, `requiredInputAmountAtomic`, `hasSufficientInputBalance`) in the same `getMultipleAccounts` batch.
  - **Zero Integrator `payer`**: Never sets the `payer` parameter on `/swap/v2/build`.

### 3. Solana Memo v2 SHA-256 Audit Receipt (`packages/solana-intel/src/memo-receipt.ts`)

- `canonicalizeJson()` recursively sorts object keys and serializes deterministic telemetry + verdict to compute a 64-char SHA-256 `auditHash`.
- `formatMemoReceipt()` formats the compact UTF-8 payload for Solana Memo v2 (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`):
  ```text
  carapace:v1|{verdict}|{auditHash16}|{slot}
  ```
- Bundled atomically into the unsigned v0 swap (`mode: "swap_with_memo"`, verifying `<= 1,232` serialized bytes) or constructed standalone (`mode: "memo_only"`), which is permitted on **every** verdict—including `BLOCK_RISK` and `NO_POOL`—so agents and wallets can anchor immutable proof of blocked tokens on Solana.

### 4. Pyth Hermes v2 xStocks Peg Checks (`packages/solana-intel/src/pyth-equity.ts`)

- Detects Solana xStocks from the offline seed (`NVDAx` `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh`, `TSLAx` `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB`), a mint returned by CoinGecko `GET /rwas/issuers/xstocks-ecosystem`, or an exact `/rwas/list` contract match. Ticker matching and an `Xs` prefix are not acceptance signals.
- Queries `GET https://hermes.pyth.network/v2/price_feeds?query={TICKER}&asset_type=equity` (`24h` static feed-id `SwrCache`, `60s` mutable `market_hours` cache invalidated at `next_open`/`next_close`, no API key, `3,000 ms` timeout, `pyth.dourolabs.app` mirror) and keeps a static Equity.US feed-id map for NVDA, TSLA, AAPL, SPY, QQQ, and the other top underlyings. For pinned tickers, `/v2/price_feeds`, `/v2/updates/price/latest` (`30s` cache, errors never cached), and keyless `GET https://api.xstocks.fi/api/v2/public/assets/{symbol}` (`60s` session cache, never receives `PYTH_API_KEY`) run in parallel. A feed matches when `attributes.asset_type` is `Equity` (any case), `attributes.quote_currency` is `USD`, and `attributes.base` equals the ticker. Hermes equity rows currently return `base: null`; the selector then requires `attributes.symbol === Equity.US.{ticker}/USD` (or the pinned feed id) so `Equity.Index.*` is not chosen.
- Scales both CoinGecko DEX USD price and Pyth `price * 10^expo` into `1e8` fixed-point `BigInt` (`API-05`) before computing signed `spreadBps` (explicitly labeled `COMPUTED` with clickable citations to both sources).
- **Decoupled Data Quality vs. 24/5 Trading Session (Graceful HTTP 200)**:
  - `telemetry.xstockPeg.referenceStatus` reports Pyth data quality only: `UNAVAILABLE` whenever `referencePriceUsd` is `null` (never masked as off-hours), `STALE` when `ageSeconds > 900` or confidence width `(conf * 10_000n) / price > 50n`, and `FRESH` otherwise.
  - `telemetry.xstockPeg.marketSession` (`REGULAR` | `EXTENDED` | `OVERNIGHT` | `CLOSED`) comes from `api.xstocks.fi` `trading.currentPeriod`, falling back to Pyth `market_hours` plus US Eastern 24/5 schedule and holiday overrides.
  - `EQUITY_REFERENCE_STALE` (`HIGH`, `WAIT_STALE_NAV`), `XSTOCK_PEG_DISLOCATION` (`|spreadBps| > 150`, `HIGH`, `WAIT_STALE_NAV`), `XSTOCK_PEG_DRIFT` (`76–150 bps`, `MEDIUM`, `CAUTION`), `EQUITY_REFERENCE_UNAVAILABLE` (`MEDIUM`, `CAUTION`, surfacing HTTP 401/429/timeout/no-feed), `EQUITY_OFF_HOURS` (`INFO`, active 24/5 extended/overnight with spread & age), and `EQUITY_MARKET_CLOSED` (`MEDIUM`/`CAUTION` on weekends/holidays, `HIGH`/`WAIT_STALE_NAV` when `isTradingHalted: true`). Never crashes with HTTP 503.

---

## What Is New vs. Reused from Hermit (With Exact Dates)

Carapace cleanly reuses the chain-agnostic `@carapace/agent-core` foundation originally authored in [`nicky-ru/hermit`](https://github.com/nicky-ru/hermit) between **9 December 2026 and 12 December 2026** (inside the 1 Dec 2026 hackathon window) and hardens it from commit one:

| Component | Origin & Dates | Hardening / Scope in Carapace `v0.2` |
| :--- | :--- | :--- |
| **`packages/agent-core`** (`types.ts`, `citations.ts`, `quarantine.ts`, `gate.ts`, `agent.ts`, `model-provider.ts`, `cache.ts`) | **Reused & hardened** from `nicky-ru/hermit` `packages/agent-core` commits `f5407a7` (**9 Dec 2026**) through `f521ae8` (**12 Dec 2026**) | Hardened from commit 1 with **`NEW-API-03`** (graceful malformed `SignalCard` drop, HTTPS domain allowlist, asset binding, zero uncited digits), **`API-04`** (`quarantineMetadata()` strips `description`/`websites`/`socials`/`handles` when `gtVerified !== true`), **Zero-LLM hard-gate short-circuit** (`BLOCK_RISK`, `NO_POOL`, `WAIT_STALE_NAV`, `explain=false` -> `$0.00` cost, `model: null`), Gemini **`2.5-flash-lite` / `2.5-flash`** pinning (rejecting `3.6`/`3.8` models), and zero-timer `SwrCache`. 100% chain-agnostic. |
| **Root quality-gate templates** (`biome.json`, `tsconfig.base.json`, `.husky/pre-commit`, `vitest.config.ts`) | **Adapted** from `nicky-ru/hermit` (**9–12 Dec 2026**) | Upgraded to Node 24 (`ES2023` / `NodeNext`), Biome `1.9.4`, `vitest.setup.ts` unmocked-fetch guard, `knip`, `jscpd` (`<= 5%`), and `gitleaks`. |
| **`packages/schemas`** (`@carapace/schemas`) | **100% New** (**15 Dec 2026**) | Zero-workspace-dependency Zod contracts (`zod` only) + recursive Zod-to-JSON-Schema generator driving `/openapi.json`, `/llms.txt`, `/SKILL.md`, `/.well-known/agent-registration.json`, and MCP tools from one source. |
| **`packages/solana-intel`** (`@carapace/solana-intel`) | **100% New** (**15 Dec 2026**) | Native `BigInt` (`1e8`) math (`API-05`), CoinGecko `auto\|analyst\|demo\|replay` cascade, direct Solana JSON-RPC SPL/Token-2022 & `getTokenLargestAccounts` decoder, Jupiter Swap V2 `/order` & `/build` v0 assembler, Pyth Hermes v2 xStocks peg engine, Memo v2 SHA-256 receipt builder, `sniper-rules.ts`, and SHA-256 verified `replay-loader.ts`. |
| **`apps/api`** (`@carapace/api`) | **100% New** (**15 Dec 2026**) | Stateless Express 5 API (`trust proxy`, zero-timer Map rate limiter), single-source discovery routes, and Streamable HTTP `/mcp` + `mcp:stdio` server (`@modelcontextprotocol/sdk`). |
| **`apps/web`** (`@carapace/web`) | **100% New** (**15 Dec 2026**) | `C3: Pelagic Chartroom` light-mode marine audit terminal (`IBM Plex Sans` + `IBM Plex Mono`), strict 6-primitive UI cap, fixture-first rendering (`replay-snapshots.json`), and Solana Wallet Adapter (Phantom/Solflare) unsigned tx signing. |
| **`fixtures/replay/`** | **100% New** (**15 Dec 2026**) | Real captured snapshots (`jup-usdc-safe.json`, `token2022-trap.json`, `wash-pool-trap.json`, `nvdax-xstock.json`) + `manifest.json` SHA-256 registry. |

**Explicit Exclusion Confirmation (`v0.2`):** Carapace `v0.2` contains **zero** Tidepool, Unichain, Reactive Network, `MirroredB20Venue`, `HermitTreasury`, custom Rust/Anchor programs, Neon Postgres, x402 paywalls, or custodial smart contract code anywhere in its packages, API, UI, or discovery outputs.

---

## Non-Custodial Safe-Route Fee Transparency

- **Hackathon Mode (`v0.2` Default):** `CARAPACE_HACKATHON_FEE_ZERO=true` forces **`0 bps`** (`feeAccount: null`) on every swap.
- **Mainnet Target (`resolveSafeRouteFee()` in `packages/schemas/src/swap.ts`):**
  - **`10 bps` (`CORE`)**: Verified blue-chip tokens (`gtVerified` & `>= $500,000` pool liquidity) and tokenized equities (xStocks).
  - **`15 bps` (`LONGTAIL`)**: Long-tail SPL / Token-2022 pairs.
- **Initialized Fee-ATA Guard:** `platformFeeBps` and `feeAccount` are passed to Jupiter Swap V2 `/build` **only** when `protocolFeeBps > 0` AND the fee mint's Associated Token Account (`USDC` or `WSOL`) is verified initialized on-chain via `isTokenAccountInitialized()`, preventing user swaps from reverting on uninitialized ATAs.
- **Zero Custody & Zero Integrator `payer`:** Carapace never holds private keys, never signs transactions, and never sets the `payer` parameter on `/swap/v2/build`—users sign in their own wallet and pay their own SOL gas and ATA rent.

---

## Data Attribution

- Market and pool telemetry attribution:
  - [Data provided by CoinGecko](https://www.coingecko.com?utm_source=carapace&utm_medium=referral) ([CoinGecko API](https://www.coingecko.com/en/api?utm_source=carapace&utm_medium=referral))
  - [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com?utm_source=carapace&utm_medium=referral)
- Official unmodified light-mode CoinGecko brand assets are located in `apps/web/public/brand/` (`coingecko-logo.png` and `coingecko-api-logo.png`) and rendered directly beneath Zone 3's KPI strip in `apps/web`.
- **Source Separation & Zero Endorsement Claims:** Carapace makes zero partnership or endorsement claims regarding CoinGecko. Every metric strictly attributes its upstream origin (CoinGecko / GeckoTerminal for market & pool telemetry, Solana RPC via Solscan links for mint state & top-10 concentration, Jupiter Swap V2 for round-trip exit simulation & swap routing, and Pyth Hermes v2 for US equity references, with xStock spreads labeled `COMPUTED` citing both CoinGecko DEX price and Pyth reference).

---

## Package Topology & Quality Gates

Strict acyclic dependency direction enforced by `AGENTS.md`:

```text
packages/schemas (zod only)
   ▲
   ├── packages/agent-core (@carapace/schemas, ai, @ai-sdk/google, zod)
   │      ▲
   │      └── packages/solana-intel (@carapace/schemas, @carapace/agent-core, zod, @solana/web3.js)
   │             ▲
   └── apps/api ─┴── (stateless Express 5 + MCP composition root)
   └── apps/web  ─── (@carapace/schemas TypeScript types only)
```

- **Lint & Format:** `@biomejs/biome` `1.9.4` (`pnpm lint`) with `recommended`, 2-space indent, `organizeImports`, and max cognitive complexity `32`.
- **Type Safety:** Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `ES2023`, `NodeNext`).
- **Offline Tests:** `pnpm test:ci` runs Vitest with `vitest.setup.ts` stubbing `globalThis.fetch` to throw on any unmocked network call.
- **Dead Code, Duplication & Secrets:** `knip` (`pnpm lint:knip`), `jscpd` (`pnpm lint:jscpd`, threshold `<= 5%`), and `gitleaks` (`.husky/pre-commit` + `.github/workflows/ci.yml`).
- **License:** [MIT](./LICENSE).