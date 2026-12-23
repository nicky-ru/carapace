# Changelog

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

[Full comparison](https://github.com/nicky-ru/carapace/compare/v0.1.0-long-tail-submission...v0.2.0)
