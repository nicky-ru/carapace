# AGENTS.md — Carapace Monorepo Engineering & Architectural Contract

This repository implements **Carapace**, a non-custodial pre-sign security firewall, citation middleware, and safe-route swap builder. Every contributor and coding agent MUST follow these rules strictly.

---

## 1. Two-Horizon Scope (`[TODAY v0.1]` vs. `[MAINNET v1+]`)

### `[TODAY v0.1]` Active Scope (Module 1: Solana Guard & Safe-Route)
- **Stateless API + Client SPA**: Node 24 TypeScript API (`apps/api`, Express 5 + MCP) and React/Vite SPA (`apps/web`).
- **Solana Module 1 Only**: SPL + Token-2022 inspection, CoinGecko/GeckoTerminal telemetry, Jupiter Swap V2 read-only `/order` simulation & unsigned `/build` + Memo v2 receipt, and keyless Option A xStocks peg checks (DIA Lumina v2 + xStocks Public API v2).
- **Zero-Database Caching**: In-memory TTL + Stale-While-Revalidate (SWR) + singleflight deduplication only (`packages/agent-core/src/cache.ts`).
- **Free Access**: `$0.00` fee-free default access; `FreePassPaymentGate`; `CARAPACE_HACKATHON_FEE_ZERO=true` (`0 bps`).

### Explicit `[TODAY v0.1]` Non-Goals (HARD BAN)
Do **NOT** add any of the following in `v0.1` code, UI, API routes, schemas, or discovery files:
- **Zero Neon Postgres** (`pg`, `drizzle-orm`, `@neondatabase/serverless`, or database schemas/migrations).
- **Zero Mainnet v1+ Modules**: No `packages/base-b20`, `packages/trust-sniper`, or `packages/collateral-watch` code or routes in `v0.1` (keep UI header tabs strictly reserved/inactive if displayed per `DESIGN.md`, with zero backend execution logic).
- **Zero Rust / Anchor / Custom Smart Contracts**: Carapace holds zero user or operator custody.
- **Zero x402 Paywalls**: Never return HTTP `402` or charge for / resell raw CoinGecko JSON.
- **Zero Background Polling Loops**: Never run `setInterval` or 60-second background polling workers; all reads are strictly demand-driven.

---

## 2. Strict Package Dependency Direction

Imports MUST follow this strict DAG; violating package boundaries is a blocking defect:

1. **`packages/schemas` (`@carapace/schemas`)**:
   - Allowed dependencies: `zod` ONLY.
   - Zero workspace dependencies.
2. **`packages/agent-core` (`@carapace/agent-core`)**:
   - Allowed dependencies: `@carapace/schemas`, `ai`, `@ai-sdk/google`, `zod` ONLY.
   - Zero Solana (`@solana/web3.js`), EVM (`viem`), CoinGecko, SQL, or Express imports. Must remain 100% chain-agnostic.
3. **`packages/solana-intel` (`@carapace/solana-intel`)**:
   - Allowed dependencies: `@carapace/schemas`, `@carapace/agent-core`, `zod`, `@solana/web3.js`, `@solana/kit` ONLY.
   - Zero database or HTTP server (`express`) imports.
4. **`apps/api` (`@carapace/api`)**:
   - Composition root wiring `@carapace/schemas`, `@carapace/agent-core`, `@carapace/solana-intel`, stateless Express 5 HTTP routes, single-source discovery (`/llms.txt`, `/openapi.json`, `/SKILL.md`, `/.well-known/agent-registration.json`), and MCP (`/mcp` + stdio).
5. **`apps/web` (`@carapace/web`)**:
   - Allowed workspace imports: `@carapace/schemas` **TypeScript types only** (`import type ...`).
   - Never imports server code, secret environment variables, or `VITE_*` API keys.

---

## 3. Agent-Core Security Hardening

`packages/agent-core` enforces these core security invariants:
- **`NEW-API-03` (Graceful Citation & Card Sanitization)**: `sanitizeSignalCards()` validates HTTPS allowlisted domains, asset binding (`card.asset`), finite values, and timestamps, **dropping malformed cards gracefully** without throwing/crashing responses. LLM prose enforces zero uncited digits.
- **`API-04` (Unvetted Metadata Quarantine)**: `quarantineMetadata()` strips `description`, `websites`, `socials`, and `handles` whenever `gtVerified !== true` before any LLM prompt construction.
- **Zero-LLM Hard-Gate Short-Circuit**: `BLOCK_RISK`, `NO_POOL`, `WAIT_STALE_NAV`, and `explain === false` bypass the LLM completely (`$0.00` cost, `model: null`).
- **Model Pinning**: Primary `gemini-2.5-flash-lite` (`$0.10/$0.40` per 1M), fallback `gemini-2.5-flash` (`$0.30/$2.50` per 1M). Explicitly reject `3.6` / `3.8` models (1 Jan 2027 2x LLM price cliff).

---

## 4. Technical & Economic Invariants

- **`API-05` Exact `BigInt` Math**: All SPL raw atomic amounts, lamports, Jupiter quote inputs/outputs, Token-2022 transfer fee bps, top-10 holder concentration bps, Token-2022 `scaledUiAmountConfig` `1e12` multiplier normalization, and `1e8` fixed-point equity/DEX peg spread bps MUST use native `BigInt`. Format floats strictly at the final display edge.
- **Keyless Option A Equity Reference Graceful HTTP 200 Degradation**: DIA Lumina v2 `ageSeconds > 900` or `Stale: true` emits `WAIT_STALE_NAV` (`HTTP 200`); timestamp-free xStocks `/price-data` fallback quotes emit `ISSUER_QUOTE_UNVERIFIED_AGE` and cap at `CAUTION` (escalating to `WAIT_STALE_NAV` on `|spreadBps| > 150`); unhalted `CLOSED` sessions short-circuit off-chain quotes to `CAUTION` (`EQUITY_MARKET_CLOSED`); halted assets emit `WAIT_STALE_NAV`; timeouts/missing feeds emit `EQUITY_REFERENCE_UNAVAILABLE` and downgrade `EXECUTE` to `CAUTION` (`HTTP 200`). Never crash with HTTP 503.
- **CoinGecko `COINGECKO_MODE=auto|analyst|demo|replay` Cascade**: Automatically cascades Analyst -> Demo -> keyless GeckoTerminal (`api.geckoterminal.com/api/v2`) -> labeled Recorded Replay (`fixtures/replay/*.json`). Every CoinGecko/GeckoTerminal metric carries attribution (`"Data provided by CoinGecko"` / `"On-chain data provided by GeckoTerminal"`) and UTM source URLs. Never resell raw CoinGecko JSON or claim endorsement.
- **Solana RPC Primary Concentration + GeckoTerminal Fallback**: `getAccountInfo(jsonParsed)` + `getTokenLargestAccounts` + `getTokenSupply` permanently provide SPL/Token-2022 inspection and top-10 concentration, with GeckoTerminal providing fallback pool/token metadata.
- **Jupiter Swap V2 Dual-Path + Safe-Route Fee Guards**:
  - `GET /swap/v2/order` (without `taker`): strictly read-only entry + exit round-trip liquidity simulation (`NO_EXIT_ROUTE` detection).
  - `GET /swap/v2/build`:
    - `transactionVersion=0` (default): passes `maxBytes`, compiles v0 with ALTs + optional Solana Memo v2 (`carapace:v1|{verdict}|{auditHash16}|{slot}`).
    - `transactionVersion=1`: omits `maxBytes` (v0-only) and never uses `maxSupportedTransactionVersion`, builds v1 via `@solana/kit` v8+ `setTransactionMessageConfig` (no ALTs, no `ComputeBudgetProgram` instructions), simulates at `1,400,000` CU and sizes `computeUnitLimit = min(max(ceil(units * 1.3), units + 100,000, Jupiter SetComputeUnitLimit), 1,400,000)` (the sizing simulation includes the same memo and any injected output ATA used by the final transaction, so those costs are not double-counted), sets `loadedAccountsDataSizeLimit = 64 MiB`, clamps `computeUnitPrice` before computing `BigInt` `priorityFeeLamports`, simulates the final unsigned tx with `sigVerify: false`, and reads/confirms with `maxSupportedTransactionVersion: 1`.
  - `resolveSafeRouteFee()`: returns `0` bps + `null` fee account when `CARAPACE_HACKATHON_FEE_ZERO=true` OR when the fee mint's ATA (`USDC`/`WSOL`) is uninitialized; otherwise returns `10` bps (`CORE`) or `15` bps (`LONGTAIL`).
  - **Zero Integrator `payer`**: Never set the `payer` parameter on `/swap/v2/build`; users always pay their own gas and ATA rent.
- **Visual & Microcopy Contract (`DESIGN.md`)**: Enforce `C3: Pelagic Chartroom` tokens, 6-primitive UI cap, zero shadows/gradients/emojis/native dialogs, tabular numerals, and `SCREAMING_SNAKE_CASE` reason codes.

---

## 5. Non-Negotiable Quality Gates

Every change MUST pass all gates before commit and push:
- **Lint & Format**: `@biomejs/biome` `1.9.4` (`pnpm lint`) — `recommended`, 2-space indent, `organizeImports`, `noUnusedVariables`/`noUnusedImports` error, `noExcessiveCognitiveComplexity` max `32`.
- **Strict TypeScript**: `pnpm typecheck` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `ES2023`, `NodeNext`).
- **Offline Deterministic Tests**: `pnpm test:ci` — `vitest.setup.ts` stubs `globalThis.fetch` to throw an Error on any unmocked network call.
- **Dead Code & Duplication**: `pnpm lint:knip` (`knip`) and `pnpm lint:jscpd` (`jscpd`, threshold `<= 5%`).
- **Build**: `pnpm build` (`pnpm -r build`).
- **Secret Hygiene**: `.husky/pre-commit` runs `pnpm exec lint-staged && gitleaks protect --staged --redact`, and CI runs `gitleaks detect --source . --no-git --redact`. **NEVER** pass `--no-verify` or set `HUSKY=0`.
