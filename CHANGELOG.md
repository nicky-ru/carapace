# Changelog

## v0.4.0

Carapace now checks tokenized stocks and ETFs on Solana. Start at [carapace-sec.dev](https://carapace-sec.dev) and run a live check before building an unsigned trade.

### Upgrading clients

- Guard, swap and MCP requests require one verified Backed xStock and one settlement asset (USDC, USDT or WSOL). Generic token pairs such as JUP/USDC now return HTTP 422 with `UNSUPPORTED_INSTRUMENT`. The response schema remains `2.0.0`. (#84)
- Recorded examples are for inspection only. Live swap construction requires matching live evidence. The workbench opens with a 100 USDC NVDAx example and checks the held security on sales. (#82, #85)
- Update integrations to use `https://carapace-sec.dev`. (#89)

### Execution safeguards

- Automatic execution requires affirmative issuer trading status. Confirmed halts block swaps even with acknowledgment. Disabled optional market coverage alone no longer forces caution on verified equities. (#73, #77)
- The guard rejects mismatched reverse quotes and invalid DIA references. Signal cards use the same price bands as the verdict. (#79, #80, #81)
- Swap builds recheck evidence after the last issuer read. With fresh equity pricing, the requested slippage is a ceiling. Jupiter receives at most 70 bps, the final quote must be within 75 bps of reference, and the worst permitted fill must be within 150 bps. Acknowledgment cannot override those checks. An improved final quote can clear an initial peg warning. Address the cause and rerun the guard when a refusal reports `requiresCautionAck: false`. (#76, #78, #87, #88)
- Check `safeRoute.allowed` before building. Acknowledge only when `safeRoute.requiresCautionAck` is true. With a fresh equity reference, USDT and WSOL swaps require USD conversion pricing, which is unavailable by default on the hosted service. Use USDC in that case.
- When the guard reports `referenceStatus: "FRESH"`, send `requireFreshReference: true` with the swap build. The web app does this automatically. A build that starts with fresh pricing always retains that requirement on retry. If pricing loses freshness, run the guard again and review the new terms.
- An acknowledged trade without a fresh reference still checks transaction terms and slippage. Its fill cannot be verified against a current equity price.

### Known limitation

Phantom simulation with the new domain still needs confirmation. Treat any wallet warning as a reason to stop. (#23)

[Full comparison](https://github.com/nicky-ru/carapace/compare/v0.3.0...v0.4.0)

## v0.3.0

Carapace now supports selling tokens for SOL and signing Solana v1 swaps with Phantom. For xStocks, you can compare the execution price per share from a Jupiter USDC order with the equity reference price before signing.

### Upgrading API clients

Guard and preset routes now return **schema 2.0.0**. Expect `LIVE` in hosted live mode. Read `telemetry.market.available` separately from `telemetry.issuerVerification`. Missing market data can trigger `MARKET_UNAVAILABLE` and require a caution acknowledgment. (#63, #66)

### Swaps and wallets

- Sell to native SOL with xStock checks on the input token. Native SOL no longer triggers a zero-supply warning. (#31, #41)
- Connect after choosing a wallet, retry failed connections, and use v1 transactions with Phantom. (#42, #43)
- Check wallet funding before simulation, see structured funding errors and review refundable rent for intermediate accounts. The purchase flow also clarifies when USDC is required. (#45, #52, #53)
- Recover from missing blockhashes in v0 and v1 swaps, check expiry before rebuilding signed swaps, and return a retryable HTTP 503 when refresh fails. (#46, #47, #49, #55, #57)
- Limit compute budget retries using simulation data, including compute units from RPC errors. Bound Jupiter build retries and forward `Retry-After` when rate limited. (#71, #72)

### Token checks and xStocks

- Run on-chain mint checks even without a liquidity pool and identify accounts that are not token mints. (#54)
- Replace Pyth with keyless DIA Lumina v2 and xStocks v2 data. Verify issuer roles independently, restore SPYx and AAPLx verification, and show per-share execution spreads. (#59, #63, #66, #70)
- Batch on-demand Solana inventory checks and add a mainnet benchmark. (#67)

### Security and maintenance

- Apply rate limits before authorization and MCP parsing, run CodeQL on pull requests targeting main, and refresh the documentation. (#40, #51, #62)

[Full comparison](https://github.com/nicky-ru/carapace/compare/v0.2.0...v0.3.0)

## v0.2.0

Carapace now checks whether your wallet can cover a Jupiter swap before you sign. The redesigned interface makes Solana trade checks easier to find and includes setup instructions for agents. For xStocks, Carapace now reports market hours separately from the freshness of the reference price.

### Upgrading API clients

- **Breaking change** — Send the mint address of the token you are spending as `inputMint` on every `POST /api/v1/swap/build` request. Read-only guard checks still default to USDC and indicate when that default was used. (#26, #32)
- Retry a guard check if it returns HTTP 503. Carapace no longer caches degraded results. (#33)

### Swap preparation

- Check the input token balance and estimate SOL needed for fees and account rent from the compiled transaction. First-time buyers can create the destination token account without failing if it already exists. (#17, #25, #32)
- Use `expiresAt` and `validForSeconds` to decide when to rebuild an unsigned swap. Transactions now leave room for Lighthouse instructions, and the docs cover Phantom MCP simulation. (#26, #27)

### xStocks and token verification

- Verify xStocks using issuer authorities and Pyth Hermes equity feeds. Check CoinGecko Pro and Demo issuer data for SPCXx and other xStocks, and preserve authority information for regulated assets. (#10, #12, #33)
- Evaluate the 24/5 trading session independently of price freshness so a stale feed alone no longer implies the market is closed. (#34)

### Web and documentation

- Redesign the trade check interface, improve search visibility, and add agent onboarding. Correct Jupiter exit links in live and replay results. (#13, #15, #16)
- Link the repository from the footer, remove the README screenshot placeholder, and omit the internal health endpoint from public API discovery. (#11, #14, #24)

### Security

- Restrict outbound provider requests, apply rate limits before authorization, and publish security contact details in `security.txt`. (#27, #36)
- Address nine Dependabot alerts affecting Zod and Solana dependencies. (#35)
