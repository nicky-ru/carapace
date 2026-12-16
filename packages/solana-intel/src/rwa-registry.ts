import { USDC_MINT } from '@carapace/schemas';

/**
 * Compliance pubkeys verified by `getAccountInfo` jsonParsed against
 * https://api.mainnet-beta.solana.com on 2026-12-16 for NVDAx
 * (Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh) and TSLAx
 * (XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB). Both mints share:
 * mintAuthority 7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj,
 * freezeAuthority and pausableConfig.authority
 * 91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c,
 * permanentDelegate FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC.
 * The recorded NVDAx replay fixture still carries the previous rotation
 * (permanentDelegate 5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq,
 * freeze/pause JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs).
 * USDC and USDT authorities are the same RPC read.
 */
export const XSTOCKS_ISSUER_ID = 'xstocks-ecosystem';

const XSTOCKS_MINT_AUTHORITY = '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj';
const XSTOCKS_PERMANENT_DELEGATE =
  'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC';
const XSTOCKS_FREEZE_AND_PAUSE_AUTHORITY =
  '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c';
const XSTOCKS_REPLAY_PERMANENT_DELEGATE =
  '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq';
const XSTOCKS_REPLAY_FREEZE_AND_PAUSE_AUTHORITY =
  'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs';

const USDC_MINT_AUTHORITY = 'BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG';
const USDC_FREEZE_AUTHORITY = '7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const USDT_AUTHORITY = 'Q6XprfkF8RQQKoQVG33xT88H7wi8Uk1B1CC7YAs69Gi';

export const BACKED_XSTOCKS_DELEGATE = XSTOCKS_PERMANENT_DELEGATE;
export const BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY =
  XSTOCKS_FREEZE_AND_PAUSE_AUTHORITY;
export const BACKED_XSTOCKS_MINT_AUTHORITY = XSTOCKS_MINT_AUTHORITY;

const XSTOCKS_AUTHORITY_LIST = Object.freeze([
  XSTOCKS_MINT_AUTHORITY,
  XSTOCKS_PERMANENT_DELEGATE,
  XSTOCKS_FREEZE_AND_PAUSE_AUTHORITY,
  XSTOCKS_REPLAY_PERMANENT_DELEGATE,
  XSTOCKS_REPLAY_FREEZE_AND_PAUSE_AUTHORITY,
]);

const USDC_AUTHORITY_LIST = Object.freeze([
  USDC_MINT_AUTHORITY,
  USDC_FREEZE_AUTHORITY,
]);

const USDT_AUTHORITY_LIST = Object.freeze([USDT_AUTHORITY]);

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

interface OfflineRwaSeedMint {
  readonly mint: string;
  readonly issuerId: typeof XSTOCKS_ISSUER_ID;
  readonly symbol: string;
  readonly underlyingTicker: string;
}

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
export const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';

export const OFFLINE_RWA_SEED_MINTS: Readonly<
  Record<string, OfflineRwaSeedMint>
> = Object.freeze({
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
  [NVDAX_MINT]: Object.freeze({
    mint: NVDAX_MINT,
    kind: 'XSTOCK' as const,
    symbol: 'NVDAx',
    underlyingTicker: 'NVDA',
    canonicalPermanentDelegate: XSTOCKS_PERMANENT_DELEGATE,
    canonicalIssuerAuthorities: XSTOCKS_AUTHORITY_LIST,
  }),
  [TSLAX_MINT]: Object.freeze({
    mint: TSLAX_MINT,
    kind: 'XSTOCK' as const,
    symbol: 'TSLAx',
    underlyingTicker: 'TSLA',
    canonicalPermanentDelegate: XSTOCKS_PERMANENT_DELEGATE,
    canonicalIssuerAuthorities: XSTOCKS_AUTHORITY_LIST,
  }),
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
  if (/^[A-Z][A-Z0-9]{0,9}X$/.test(upper) && upper.length >= 2) {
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
  return entry.canonicalIssuerAuthorities.includes(pubkey);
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

export function complianceAuthoritiesMatch(
  issuer: RegulatedIssuer,
  authorities: readonly (string | null)[],
): boolean {
  return authorities.every(
    (pubkey) => pubkey === null || issuer.authorities.has(pubkey),
  );
}
