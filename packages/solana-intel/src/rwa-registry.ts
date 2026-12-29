import { USDC_MINT, USDT_MINT, WSOL_MINT } from '@carapace/schemas';

/**
 * Compliance pubkeys verified by `getAccountInfo` jsonParsed against
 * https://api.mainnet-beta.solana.com on 2026-12-16 for NVDAx
 * (Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh), TSLAx
 * (XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB), and SPCXx
 * (Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8). All verified Backed xStocks share:
 * mintAuthority 7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj,
 * freezeAuthority and pausableConfig.authority
 * 91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c,
 * permanentDelegate and confidentialTransferMint.authority
 * FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC.
 * The recorded NVDAx replay fixture still carries the previous rotation
 * (permanentDelegate 5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq,
 * freeze/pause JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs).
 * USDC and USDT authorities are the same RPC read.
 */
export const XSTOCKS_ISSUER_ID = 'xstocks-ecosystem';

const xstockRoles = {
  mintAuthority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
  freezeAuthority: '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c',
  delegate: 'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC',
  replayDelegate: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
  replayFreezeAuthority: 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs',
};
const usdcRoles = {
  mintAuthority: 'BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG',
  freezeAuthority: '7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar',
};
const usdtRoles = {
  mintAuthority: 'Q6XprfkF8RQQKoQVG33xT88H7wi8Uk1B1CC7YAs69Gi',
  freezeAuthority: 'Q6XprfkF8RQQKoQVG33xT88H7wi8Uk1B1CC7YAs69Gi',
};

export { USDT_MINT };
export const PINNED_SETTLEMENT_MINTS: ReadonlySet<string> = new Set([
  WSOL_MINT,
  USDC_MINT,
  USDT_MINT,
]);
export const BACKED_XSTOCKS_DELEGATE = xstockRoles.delegate;
export const BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY =
  xstockRoles.freezeAuthority;
export const BACKED_XSTOCKS_MINT_AUTHORITY = xstockRoles.mintAuthority;

const XSTOCKS_AUTHORITY_LIST = Object.freeze([
  xstockRoles.mintAuthority,
  xstockRoles.freezeAuthority,
  xstockRoles.delegate,
]);

const USDC_AUTHORITY_LIST = Object.freeze([
  usdcRoles.mintAuthority,
  usdcRoles.freezeAuthority,
]);

const USDT_AUTHORITY_LIST = Object.freeze([
  usdtRoles.mintAuthority,
  usdtRoles.freezeAuthority,
]);

export interface RegulatedIssuer {
  readonly issuerId: string;
  readonly kind: 'XSTOCK' | 'REGULATED_STABLECOIN';
  readonly authorities: ReadonlySet<string>;
}

export const REGULATED_RWA_ISSUERS: Readonly<Record<string, RegulatedIssuer>> =
  Object.freeze({
    [XSTOCKS_ISSUER_ID]: Object.freeze({
      issuerId: XSTOCKS_ISSUER_ID,
      kind: 'XSTOCK' as const,
      authorities: new Set(XSTOCKS_AUTHORITY_LIST),
    }),
    usdc: Object.freeze({
      issuerId: 'usdc',
      kind: 'REGULATED_STABLECOIN' as const,
      authorities: new Set(USDC_AUTHORITY_LIST),
    }),
    usdt: Object.freeze({
      issuerId: 'usdt',
      kind: 'REGULATED_STABLECOIN' as const,
      authorities: new Set(USDT_AUTHORITY_LIST),
    }),
  });

/**
 * Active and pre-rotation Backed xStocks authority/delegate pubkeys
 * (mint, freeze, permanent delegate, pause, and confidential transfer).
 */
export const BACKED_XSTOCKS_KNOWN_AUTHORITIES: ReadonlySet<string> = new Set([
  ...(REGULATED_RWA_ISSUERS[XSTOCKS_ISSUER_ID]?.authorities ?? []),
  xstockRoles.replayDelegate,
  xstockRoles.replayFreezeAuthority,
]);

interface OfflineRwaSeedMint {
  readonly mint: string;
  readonly issuerId: typeof XSTOCKS_ISSUER_ID;
  readonly symbol: string;
  readonly underlyingTicker: string;
}

// xStocks v2 /assets/AAPLx, deployments[network=Solana], 2026-12-28 (#68).
const AAPLX_MINT = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp';
// Official Solana deployment reported in #64, /api/v2/public/assets/SPYx.
const SPYX_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
export const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';

export const OFFLINE_RWA_SEED_MINTS: Readonly<
  Record<string, OfflineRwaSeedMint>
> = Object.freeze({
  [AAPLX_MINT]: Object.freeze({
    mint: AAPLX_MINT,
    issuerId: XSTOCKS_ISSUER_ID,
    symbol: 'AAPLx',
    underlyingTicker: 'AAPL',
  }),
  [SPYX_MINT]: Object.freeze({
    mint: SPYX_MINT,
    issuerId: XSTOCKS_ISSUER_ID,
    symbol: 'SPYx',
    underlyingTicker: 'SPY',
  }),
  [NVDAX_MINT]: Object.freeze({
    mint: NVDAX_MINT,
    issuerId: XSTOCKS_ISSUER_ID,
    symbol: 'NVDAx',
    underlyingTicker: 'NVDA',
  }),
  [TSLAX_MINT]: Object.freeze({
    mint: TSLAX_MINT,
    issuerId: XSTOCKS_ISSUER_ID,
    symbol: 'TSLAx',
    underlyingTicker: 'TSLA',
  }),
});

export interface CanonicalRwaEntry {
  readonly mint: string;
  readonly kind: 'XSTOCK' | 'REGULATED_STABLECOIN';
  readonly symbol: string;
  readonly underlyingTicker: string | null;
  readonly canonicalPermanentDelegate: string | null;
  readonly canonicalIssuerAuthorities: readonly string[];
}

export const CANONICAL_RWA_REGISTRY: Readonly<
  Record<string, CanonicalRwaEntry>
> = Object.freeze({
  ...Object.fromEntries(
    Object.values(OFFLINE_RWA_SEED_MINTS).map(
      ({ mint, symbol, underlyingTicker }) => [
        mint,
        Object.freeze({
          mint,
          kind: 'XSTOCK' as const,
          symbol,
          underlyingTicker,
          canonicalPermanentDelegate: xstockRoles.delegate,
          canonicalIssuerAuthorities: XSTOCKS_AUTHORITY_LIST,
        }),
      ],
    ),
  ),
  [USDC_MINT]: Object.freeze({
    mint: USDC_MINT,
    kind: 'REGULATED_STABLECOIN' as const,
    symbol: 'USDC',
    underlyingTicker: null,
    canonicalPermanentDelegate: null,
    canonicalIssuerAuthorities: USDC_AUTHORITY_LIST,
  }),
  [USDT_MINT]: Object.freeze({
    mint: USDT_MINT,
    kind: 'REGULATED_STABLECOIN' as const,
    symbol: 'USDT',
    underlyingTicker: null,
    canonicalPermanentDelegate: null,
    canonicalIssuerAuthorities: USDT_AUTHORITY_LIST,
  }),
});

export const XSTOCKS_MINT_TO_UNDERLYING: Readonly<Record<string, string>> =
  Object.freeze({
    [AAPLX_MINT]: 'AAPL',
    [SPYX_MINT]: 'SPY',
    [NVDAX_MINT]: 'NVDA',
    [TSLAX_MINT]: 'TSLA',
  });

export const XSTOCKS_SYMBOL_TO_UNDERLYING: Readonly<Record<string, string>> =
  Object.freeze({
    NVDAX: 'NVDA',
    AAPLX: 'AAPL',
    TSLAX: 'TSLA',
    SPYX: 'SPY',
    QQQX: 'QQQ',
    METAX: 'META',
    AMZNX: 'AMZN',
    MSFTX: 'MSFT',
    GOOGLX: 'GOOGL',
    COINX: 'COIN',
    MSTRX: 'MSTR',
    CRCLX: 'CRCL',
  });

export function underlyingTickerFromXstockSymbol(
  symbol: string | null,
): string | null {
  if (!symbol) return null;
  const trimmed = symbol.trim();
  const upper = trimmed.toUpperCase();
  const curated = XSTOCKS_SYMBOL_TO_UNDERLYING[upper];
  if (curated) return curated;
  if (/^[A-Z0-9][A-Z0-9.-]{0,9}X$/.test(upper) && upper.length >= 2) {
    return upper.slice(0, -1);
  }
  return null;
}

export function getCanonicalRwaEntry(mint: string): CanonicalRwaEntry | null {
  return CANONICAL_RWA_REGISTRY[mint] ?? null;
}

export function isPinnedRwaAuthority(
  entry: CanonicalRwaEntry,
  pubkey: string | null | undefined,
  role: 'delegate' | 'issuer',
): boolean {
  if (!pubkey) return false;
  if (role !== 'delegate' && role !== 'issuer') return false;
  return role === 'delegate'
    ? pubkey === entry.canonicalPermanentDelegate
    : pubkey !== entry.canonicalPermanentDelegate &&
        entry.canonicalIssuerAuthorities.includes(pubkey);
}

export function resolveRegulatedIssuer(
  mint: string,
  listedXstockMints?: ReadonlySet<string>,
): RegulatedIssuer | null {
  if (mint === USDC_MINT) return REGULATED_RWA_ISSUERS.usdc ?? null;
  if (mint === USDT_MINT) return REGULATED_RWA_ISSUERS.usdt ?? null;
  if (OFFLINE_RWA_SEED_MINTS[mint] || listedXstockMints?.has(mint)) {
    return REGULATED_RWA_ISSUERS[XSTOCKS_ISSUER_ID] ?? null;
  }
  return null;
}

export function verifyIssuerRoles(
  issuer: RegulatedIssuer,
  account: import('./solana-rpc.js').ParsedSolanaMintAccount,
  replay = false,
): boolean {
  if (account.degraded || !account.isMint || !account.exists) return false;
  const stock = issuer.kind === 'XSTOCK';
  const roles = stock
    ? xstockRoles
    : issuer.issuerId === 'usdc'
      ? usdcRoles
      : usdtRoles;
  const freeze =
    stock && replay ? xstockRoles.replayFreezeAuthority : roles.freezeAuthority;
  const delegate = replay ? xstockRoles.replayDelegate : xstockRoles.delegate;
  if (
    account.tokenProgram !== (stock ? 'token-2022' : 'spl-token') ||
    account.mintAuthority !== roles.mintAuthority ||
    account.freezeAuthority !== freeze ||
    (stock &&
      !account.token2022Extensions.some(
        ({ type }) => type === 'permanentDelegate',
      ))
  )
    return false;
  return account.token2022Extensions.every(({ type, details }) => {
    switch (type) {
      case 'permanentDelegate':
        return stock && details.delegate === delegate;
      case 'pausable':
      case 'pausableConfig':
        return stock && details.authority === freeze;
      case 'confidentialTransferMint':
      case 'confidentialTransferFeeConfig':
        return stock && details.authority === delegate;
      case 'mintCloseAuthority':
        return details.closeAuthority === null;
      default:
        return true;
    }
  });
}
