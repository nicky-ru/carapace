# Carapace — Pre-sign security for tokenized stocks and ETFs

[![License: MIT](https://img.shields.io/badge/License-MIT-0D9488.svg)](./LICENSE)
![Scope: v0.4 Solana Guard](https://img.shields.io/badge/Scope-v0.4%20Solana%20Guard-0F172A.svg)
![Custody: Non-Custodial](https://img.shields.io/badge/Custody-Zero%20Custody-047857.svg)
![Safe-Route Fee: 0 bps](https://img.shields.io/badge/Safe--Route%20Fee-0%20bps-0D9488.svg)

**Carapace** checks Backed xStocks on Solana before a wallet or agent signs. It verifies the issuer deployment and token controls, reports trading restrictions, compares per-share prices when a reference is available, and simulates the proposed trade and its return route through Jupiter. Safe-Route can build an unsigned transaction. The wallet retains signing control.

The web workbench pairs stocks and ETFs with USDC. HTTP and MCP also accept USDT and SOL via the WSOL mint. A preset is an example. The guard and builder check eligibility for each trade.

---

## Pre-Sign Pipeline

Every request runs a demand-driven, stateless pipeline with zero background polling and zero database dependencies:

```mermaid
flowchart LR
  Req["Client / Agent Request\n(mint, inputMint, amountAtomic, mode)"] --> Pair{"One security and one settlement asset?"}
  Pair -->|No| Unsupported["422 UNSUPPORTED_INSTRUMENT"]
  Pair -->|Yes| Collectors
  subgraph Collectors["Stage 0: Parallel Collectors (4,500 ms · SWR Cache)"]
    direction TB
    C1["Issuer catalog and optional market enrichment"]
    C2["Solana JSON-RPC\n(SPL / Token-2022 + LargestAccounts)"]
    C3["Jupiter Swap V2 /order\n(Read-only Entry + Exit Simulation)"]
    C4["DIA Lumina v2 + xStocks v2\n(Keyless xStocks Equity Reference)"]
  end
  Collectors --> Identity{"Issuer deployment and on-chain roles"}
  Identity -->|Unsupported| Unsupported
  Identity -->|Unavailable| Retry["503 GUARD_UPSTREAM_DEGRADED"]
  Identity -->|Mismatch| Reject["200 BLOCK_RISK · Both builds blocked"]
  Identity -->|Verified| Gate["Stage 1: Deterministic Policy Gate (Zero LLM · BigInt)\nEXECUTE | CAUTION | WAIT_STALE_NAV | BLOCK_RISK | NO_POOL"]
  Gate -->|"BLOCK_RISK / NO_POOL / WAIT_STALE_NAV / explain=false"| ShortCircuit["Zero-LLM Short-Circuit\n($0.00 · model: null · SHA-256 auditHash)"]
  Gate -->|"EXECUTE / CAUTION + explain=true"| Quarantine["Stage 2: Metadata Quarantine (API-04)\nStrip description/websites/socials if gtVerified != true"]
  Quarantine --> Narrator["Bounded Citation Narrator (Gemini 2.5 Flash-Lite)\nNEW-API-03: HTTPS allowlist + zero uncited digits"]
  ShortCircuit --> RouteGate
  Narrator --> RouteGate
  RouteGate{"Stage 3: POST /api/v1/swap/build"}
  RouteGate -->|"Blocked swap or missing acknowledgment"| Blocked["HTTP 422 POLICY_GATE_BLOCKED"]
  RouteGate -->|"Verified identity and permitted build"| UnsignedTx["Unsigned v0/v1 Tx (Jupiter V2 /build)\n+ Optional Memo v2 Receipt (Zero Custody)"]
```

---

## Quickstart & Setup

Prerequisites: **Node.js `>=24.0.0`**, **`pnpm@12.21.0`**, and **`gitleaks`** (used by `.husky/pre-commit`).

```bash
git clone https://github.com/nicky-ru/carapace.git
cd carapace
pnpm install --frozen-lockfile
cp .env.example .env
```

All API keys are optional. Live HTTP and MCP use public Solana RPC, on-demand Jupiter and keyless equity references. Market enrichment is disabled by default.

| Variable | Default (`v0.4`) | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3001` | Stateless Express 5 HTTP port |
| `PUBLIC_BASE_URL` | `http://localhost:3001` | Origin embedded in discovery documents |
| `TRUST_PROXY_HOPS` | `1` | Express `trust proxy` hop count for per-IP rate limiting |
| `COINGECKO_MODE` | `auto` | Legacy replay selector. Only `replay` changes hosted behavior. |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Solana JSON-RPC endpoint for mint, holder, and blockhash queries |
| `JUPITER_API_KEY` | *(empty)* | Optional Jupiter Portal key (`x-api-key`) for higher `/swap/v2` limits |
| `DIA_LUMINA_ENABLED` | `true` | Enable keyless DIA Lumina v2 RTH equity reference quotes |
| `XSTOCKS_ISSUER_QUOTE_FALLBACK` | `true` | Enable keyless xStocks `/price-data` fallback (gated by `/system/status`) |
| `EQUITY_REF_TIMEOUT_MS` | `2200` | Wall-clock deadline (ms) for xStocks equity reference resolution |
| `GOOGLE_GENERATIVE_AI_API_KEY` | *(empty)* | Optional Gemini key (`gemini-2.5-flash-lite` / `gemini-2.5-flash`) |
| `CARAPACE_HACKATHON_FEE_ZERO` | `true` | Forces `0 bps` Safe-Route protocol fee and omits `feeAccount` when true |
| `CARAPACE_FEE_BPS_TIER_CORE` | `10` | Configured fee for eligible equity routes when enabled |
| `CARAPACE_JUPITER_FEE_ACCOUNT_USDC` | *(empty)* | Initialized USDC fee ATA checked on-chain before charging |
| `CARAPACE_JUPITER_FEE_ACCOUNT_WSOL` | *(empty)* | Initialized WSOL fee ATA checked on-chain before charging |

### Build, Verify & Run

```bash
# 1. Build all workspace packages and apps
pnpm build

# 2. Run the full offline quality gate (Biome + TypeScript + Vitest + Knip + jscpd)
pnpm verify

# 3. Run the secret scanner
gitleaks detect --source . --no-git --redact

# 4. Start the stateless API server (http://localhost:3001)
pnpm --filter @carapace/api dev

# 5. Start the web security terminal (http://localhost:5173, proxies API & discovery to :3001)
pnpm --filter @carapace/web dev
```

- **Live Mode (`mode: "live"`)**: Demand-driven collectors (`4,500 ms` timeout) backed by in-memory `SwrCache` (`45s` guard / `10m` metadata TTL) with singleflight deduplication (`packages/agent-core/src/cache.ts`).
- **Recorded Replay Mode (`mode: "replay"`, deprecated — scheduled for removal)**: Verifies SHA-256 checksums for `fixtures/replay/*.json` against `manifest.json` and runs them through the same decoders, `BigInt` math, and `sniper-rules.ts` engine, returning `dataMode: "RECORDED_REPLAY"` and `recordedAt`. `POST /api/v1/guard/solana` accepts `mode` in the JSON body only (`?mode=` returns HTTP `400 INVALID_REQUEST`), whereas `GET /api/v1/guard/solana/:mint` and `GET /api/v1/presets` accept `?mode=replay`.

---

## HTTP API, Discovery & MCP

All schemas, discovery files, and MCP tools derive from `packages/schemas/src/discovery.ts`:

| Surface | Path / Command | Description |
| :--- | :--- | :--- |
| **Stock and ETF catalog** | `GET /api/v1/assets` | Discover Solana mints. Inspect `X-Registry-Status` for partial or stale results. |
| **Presets** | `GET /api/v1/presets?mode=live\|replay` | Curated tokenized stock/ETF (xStocks) example presets (`NVDAx`, `TSLAx`, `AAPLx`, `SPYx` live; `nvdax-xstock` replay, deprecated and scheduled for removal). Live issuer verification runs on guard and swap build evaluation |
| **Pre-Sign Guard** | `POST /api/v1/guard/solana` & `GET /api/v1/guard/solana/:mint` | Returns HTTP `200` for eligible stock/ETF verdicts (`EXECUTE`, `CAUTION`, `WAIT_STALE_NAV`, `BLOCK_RISK`, `NO_POOL`), including non-overridable `BLOCK_RISK` on unverified identity or authority mismatch. Returns HTTP `422 UNSUPPORTED_INSTRUMENT` for unsupported non-equity pairs. Omitted `inputMint` defaults to USDC (echoed via `telemetry.jupiterSimulation`). `POST /api/v1/guard/solana` takes `mode` in the JSON body only and rejects `?mode=` with HTTP `400 INVALID_REQUEST`; `GET /api/v1/guard/solana/:mint` accepts `?mode=live\|replay` (`replay` is deprecated and scheduled for removal) |
| **Safe-Route Build** | `POST /api/v1/swap/build?mode=live` | Requires explicit `inputMint` (HTTP `400 INVALID_REQUEST` if missing). Builds unsigned v0/v1 tx (`swap_with_memo` or `memo_only`) for verified tokenized stock/ETF pairs against USDC/USDT/SOL with SOL + input balance preflight, `expiresAt`/`validForSeconds` (~60s), HTTP `422 UNSUPPORTED_INSTRUMENT` for unsupported non-equity pairs, HTTP `422` structured funding errors (`INSUFFICIENT_USDC_BALANCE`, `INSUFFICIENT_INPUT_BALANCE`, `INSUFFICIENT_SOL`, `INPUT_ACCOUNT_FROZEN`) / HTTP `503 BALANCE_UNAVAILABLE` (no `unsignedTransactionBase64`, `memo_only` stays allowed), and HTTP `422 POLICY_GATE_BLOCKED` on blocked/unacked risks (unverified identity is non-overridable even with `acknowledgeCaution: true`) |
| **Broadcast Relay** | `POST /api/v1/swap/broadcast` | Pass-through RPC relay only: submits wallet-signed transaction bytes unchanged, does **not** independently verify transaction provenance, mints, or instructions, and is **not** a stocks-only transaction verification service |
| **Discovery** | `/llms.txt`, `/openapi.json`, `/SKILL.md`, `/.well-known/agent-registration.json`, `/.well-known/security.txt` | Single-sourced OpenAPI 3.1.0 spec, LLM directory, skill guide, agent manifest, and RFC 9116 contact |
| **MCP** | `POST /mcp` · `pnpm --filter @carapace/api mcp:stdio` | Exposes `carapace_guard_solana` and `carapace_build_safe_swap` |

**Swaps require live evidence.** The guard must evaluate the requested input mint, output mint and atomic amount. A swap build replay request (`POST /api/v1/swap/build?mode=replay` or body `telemetryMode: "replay"`) or a server configured with `COINGECKO_MODE=replay` blocks swaps before Jupiter, even with `acknowledgeCaution: true` or an explicit live override. REST returns HTTP 422 with `REPLAY_SWAP_BLOCKED` or, for mismatched trade evidence, `GUARD_EVIDENCE_MISMATCH`. MCP returns the same codes with `isError: true`. The API permits standalone `memo_only` receipts for verified eligible instruments across verdicts, including replay. The web sample disables all signing. For live swaps the web application requires another check after `WAIT_STALE_NAV`. HTTP and MCP clients should check `safeRoute.allowed` and acknowledge warnings only when `safeRoute.requiresCautionAck` is true. Confirmed halts always block swaps. Acknowledgment permits an attempt. An improved final quote can clear an initial peg warning.

**Rate Limits:** Per client IP in 60s windows (counted before parsing/auth, returning `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` on HTTP `429 RATE_LIMIT_EXCEEDED`): Presets + Guard share `30/min`; swap build + broadcast share `10/min`; other `/api/v1` paths share `30/min`; `POST /mcp` gets `30/min` independently. Discovery, CORS preflight, and `/health` are exempt (MCP stdio unaffected).

---

## Inspect a trade

Run these read-only requests against the local API. The first checks a 100 USDC purchase of NVDAx. The second checks a sale of 100,000,000 SPYx base units into USDC. The third demonstrates rejection of a settlement-only pair.

```bash
api=http://localhost:3001/api/v1
usdc=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v
nvda=Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh
spy=XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W
usdt=Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB

curl -i "$api/assets"
curl -sS "$api/guard/solana/$nvda?inputMint=$usdc&amountAtomic=100000000"
curl -sS "$api/guard/solana/$usdc?inputMint=$spy&amountAtomic=100000000"
curl -i "$api/guard/solana/$usdt?inputMint=$usdc&amountAtomic=100000000"
```

Connect an MCP client to `http://localhost:3001/mcp`. To inspect the recorded purchase, use this `tools/call` request after initialization.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"carapace_guard_solana","arguments":{"inputMint":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","mint":"Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh","amountAtomic":"100000000","mode":"replay","explain":false}}}
```

The landing page summarizes a December 30, 2026 NVDAx check. The xStocks reference was $140.72 with unverified age, Jupiter execution was $140.85 per share, and round-trip loss was 21 bps. The separate API Replay and JSON excerpt show the full December 15, 2026 recording. The issuer was verified and the simulated return was $99.79. The overnight reference and halt status were unavailable, so the verdict was `CAUTION`. Check `dataMode` and `recordedAt` before interpreting examples.

## Core Checks & Swap Pipeline

- **Issuer authenticity** requires a known deployment and matching Token-2022 authority roles. Inspect `telemetry.issuerVerification` on purchases and `telemetry.heldToken` on sales. Missing issuer evidence cannot be acknowledged away. For retryable `503 GUARD_UPSTREAM_DEGRADED` with `ISSUER_VERIFICATION_UNAVAILABLE`, respect `Retry-After`. MCP reports errors with `isError: true`.
- **Session and controls** include 24/5 trading hours, halt evidence, regulated authorities, active pauses and transfer restrictions. Verified issuer controls can still restrict transfers.
- **Reference integrity** uses the scaled per-share price. A fresh quote can still be dislocated. An absent spread is unknown. See the provider details below.
- **Jupiter Swap V2 `/order` & `/build` (`packages/solana-intel/src/jupiter-v2.ts`)**: Read-only `GET /swap/v2/order` (no `taker`) simulates exact `BigInt` entry + exit round-trips (`NO_EXIT_ROUTE` or `>= 1,000 bps` -> `BLOCK_RISK`; `200–999 bps` -> `CAUTION`). `GET /swap/v2/build` supports `transactionVersion=0` (default, Lighthouse-safe `maxBytes`, ALT hydration, `<= 1,232` bytes) and `transactionVersion=1` (`@solana/kit` config without `maxBytes`/ALTs, CU sizing, clamped `computeUnitPrice`, `sigVerify: false` simulation). Unsigned txs expire in ~60s; obtain user approval before building, omit `url` when calling Phantom MCP `simulate`, and never set integrator `payer`. `preflight` checks both SOL rent/fees and taker input balance via `getMultipleAccounts`; live `swap_with_memo` builds refuse underfunded wallets before simulation with structured `SwapFundingError` payloads (HTTP `422` / `503 BALANCE_UNAVAILABLE`, `memo_only` stays allowed).
- **Reviewing a swap** — HTTP and MCP clients should set `requireFreshReference: true` on `swap_with_memo` when the reviewed guard reports `telemetry.xstockPeg.referenceStatus: "FRESH"`. The web app sets this automatically. The optional field defaults to `false` and has no effect on `memo_only`. Even when omitted, an automatic rebuild must preserve fresh pricing if the first build attempt had it. Losing required freshness returns HTTP 422 `POLICY_GATE_BLOCKED` with `requiresCautionAck: false`. Run the guard again and review the updated trade before signing.
- **Final pricing** — For fresh equity references the builder caps Jupiter slippage at the smaller of the requested limit (default 150 bps) and 70 bps. The final quote must stay within 75 bps of reference and the minimum fill within 150 bps. A caution acknowledgment cannot override these limits. With a fresh reference, missing USDT or WSOL conversion pricing blocks swaps before Jupiter build. Use USDC until conversion pricing is available. On `POLICY_GATE_BLOCKED` with `requiresCautionAck: false`, address the cause and run a new check. If the equity reference itself is stale or unavailable, an acknowledged manual build checks the transaction structure and slippage alone and returns `equityPriceChecked: false` with `equityPriceCheckReason`, `equityPriceCheckMessage`, and `simulationSummary.effectiveSlippageBps` (70 bps cap inactive); fresh-priced `swap_with_memo` builds return `equityPriceChecked: true` and `simulationSummary.effectiveSlippageBps` (at most 70 bps).
- **Intermediate account rent** — Safe-Route REST and MCP builds list taker-owned accounts expected to be created and left open in `preflight.intermediateAtasCreated` (address, mint, rentLamports). Their refundable `estimatedIntermediateAtaRentLamports` is already included in `estimatedAtaRentLamports`. Unknown account existence is excluded from the breakdown. The web app rebuilds on acceptance and requests another review if the list changes.
- **Memo v2 Audit Receipt (`packages/solana-intel/src/memo-receipt.ts`)**: Canonicalizes JSON telemetry to compute a SHA-256 `auditHash` and embeds `carapace:v1|{verdict}|{auditHash16}|{slot}` via `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` atomically (`swap_with_memo`) or standalone (`memo_only`, requires verified identity on every verdict).
- **Keyless Option A xStocks Peg Checks (`packages/solana-intel/src/xstock-equity.ts`)**: Uses reviewed mint mappings and issuer discovery. Uses keyless DIA Lumina v2 (`/v2/assets` + `/v2/quotation/{group}/{SYMBOL}`) for RTH timestamped equity quotes and keyless xStocks Public API v2 (`/assets/{symbol}`, `/system/status/{symbol}` fail-closed halt gate, `/price-data` timestamp-free fallback), normalizing Token-2022 `scaledUiAmountConfig` multipliers via exact `1e12` `BigInt` math before computing `1e8` `spreadBps` (`COMPUTED`). `referenceStatus` (`FRESH` / `UNVERIFIED_AGE` / `STALE` / `UNAVAILABLE` / `NOT_APPLICABLE`) and `referenceSource` (`DIA_LUMINA` / `XSTOCKS_ISSUER`) decouple from 24/5 `marketSession` (`REGULAR` / `EXTENDED` / `OVERNIGHT` / `CLOSED`). Unhalted `CLOSED` sessions short-circuit off-chain quotes to `CAUTION` (`EQUITY_MARKET_CLOSED`); halted assets emit `WAIT_STALE_NAV`; issuer fallback quotes cap at `CAUTION` (`ISSUER_QUOTE_UNVERIFIED_AGE`) and escalate to `WAIT_STALE_NAV` when `|spreadBps| > 150`.

---

## Non-Custodial Safe-Route Fee Transparency

- **Default (`0 bps`):** `CARAPACE_HACKATHON_FEE_ZERO=true` forces `0 bps` and `feeAccount: null` on every swap.
- Eligible equity trades use the `CORE` tier. Check the returned `protocolFeeBps` before signing.
- **Initialized Fee-ATA Guard:** `platformFeeBps` and `feeAccount` are attached only when `protocolFeeBps > 0` AND the target `USDC`/`WSOL` fee ATA is initialized on-chain.
- **Zero Custody & Zero `payer`:** Carapace never holds keys, signs transactions, or sets `payer` on `/swap/v2/build`; users pay their own gas and ATA rent.

---

## Recorded captures and optional market data attribution

- [Data provided by CoinGecko](https://www.coingecko.com?utm_source=carapace&utm_medium=referral) ([CoinGecko API](https://www.coingecko.com/en/api?utm_source=carapace&utm_medium=referral))
- [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com?utm_source=carapace&utm_medium=referral)

Carapace claims no partnership or endorsement from CoinGecko; every metric attributes its upstream source (CoinGecko/GeckoTerminal, Solana RPC via Solscan, Jupiter Swap V2, DIA Lumina v2, or xStocks Public API v2).

---

## Package Topology & Quality Gates

```text
packages/schemas (zod only)
   ▲
   ├── packages/agent-core (@carapace/schemas, ai, @ai-sdk/google, zod)
   │      ▲
   │      └── packages/solana-intel (@carapace/schemas, @carapace/agent-core, zod, @solana/web3.js, @solana/kit)
   │             ▲
   └── apps/api ─┴── (stateless Express 5 + MCP composition root)
   └── apps/web  ─── (@carapace/schemas TypeScript types only)
```

Gates: Biome `1.9.4` (`pnpm lint`), strict TypeScript (`pnpm typecheck`), offline Vitest with fetch guard (`pnpm test:ci`), `knip` (`pnpm lint:knip`), `jscpd` `<= 5%` (`pnpm lint:jscpd`), and `gitleaks`. Licensed under [MIT](./LICENSE).
## Current coverage and limitations

The current issuer is Backed xStocks on Solana. Guard and preset responses retain schema `2.0.0`. Hosted live HTTP and MCP report `dataMode: "LIVE"` and `recordedAt: null`. Optional market enrichment is disabled by default. `telemetry.market.status: "DISABLED"` emits `MARKET_UNAVAILABLE` (INFO) and alone does not prevent `EXECUTE` for verified equities. Pool depth, turnover and holder measurements may be unavailable. Inspect them independently of issuer status.

Jupiter can supply a trade-size execution price for USDC pairs, assuming 1 USDC equals 1 USD. Without separate market evidence, USDT and SOL pairs may report `NON_USDC_PAIR` and no spread. Public RPC throttling, unavailable halt evidence or missing reference coverage can limit a check. Historical captures keep their original attribution.

After `pnpm build`, run `pnpm registry:inventory --live` manually. The CLI writes registry-report.json and registry-report.md in the working directory. Use `--once --summary` for one refresh with compact console output. Counts and records describe the final refresh. `refreshResults` shows each attempt. By default the CLI pauses between runs to reduce throttling and samples up to 20 uncached account refreshes against public mainnet. Discovery runs once outside the timed loop. The CLI allows 60 seconds for the xStocks v2 catalog. It reads `nodes` and follows zero-based `?page=N` until `page.hasNextPage` is false. Check `catalog.pages`, `catalog.currentPage` and `catalog.failure` if discovery is partial. A nonzero exit indicates incomplete coverage or sampling. An unreachable catalog leaves only the four reviewed xStock seeds. Check verifiedBeyondSeeds to confirm live discovery. Confirm issuer payload compatibility before claiming full coverage. Projections assume a single instance over 30 days, excluding retries and transaction requests.

The assets endpoint loads the inventory on demand with a 15-minute per-instance cache. It never schedules work. Prices and Jupiter simulations stay on the transaction path. To supply optional market evidence, inject a MarketEnrichmentProvider into the guard service without a legacy provider mode.

A successful catalog traversal can have partial coverage. When `catalog.traversalComplete` is true, malformed rows appear in `catalog.rejectedRows` and stay out of verification. The server can reuse verified results while reporting partial coverage. Interrupted discovery and unavailable RPC batches prevent snapshot caching. Compare `catalog.catalogMs` with the hosted 60-second inventory page retrieval budget. The CLI exits nonzero if the local run exceeds it. This timing excludes detail lookups and RPC verification.

Only the inventory endpoint traverses the full issuer catalog. A cold guard uses pinned records or a targeted issuer lookup based on the Backed metadata URI, bounded by the collector timeout. Only an exact issuer deployment match with verified on-chain roles grants the regulated exemption.
