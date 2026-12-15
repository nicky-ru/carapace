import { SwrCache } from '@carapace/agent-core';
import { USDC_MINT } from '@carapace/schemas';
import { z } from 'zod';
import {
  computeConfidenceRatioBps,
  computeSignedSpreadBps,
  formatFixed1e8,
  parseAtomicBigInt,
  parseSignedBigInt,
  pythPriceToFixed1e8,
} from './bigint-math.js';
import type { ParsedScaledUiAmountConfig } from './solana-rpc.js';

export const PYTH_HERMES_BASE_URL = 'https://hermes.pyth.network/v2';
export const PYTH_HERMES_MIRROR_URL = 'https://pyth.dourolabs.app/hermes/v2';

const DEFAULT_TIMEOUT_MS = 3_000;
const FEED_CACHE_TTL_MS = 86_400_000; // 24h
const FEED_CACHE_SWR_MS = 3_600_000;
const PRICE_CACHE_TTL_MS = 30_000; // 30s
const PRICE_CACHE_SWR_MS = 30_000;

export const MAX_PYTH_REFERENCE_AGE_SECONDS = 900;
export const MAX_PYTH_CONFIDENCE_BPS = 50n;
export const MAX_XSTOCK_PEG_SPREAD_BPS = 150;
const SCALED_UI_TRANSITION_WINDOW_SECONDS = 86_400;

const BACKED_XSTOCKS_ROLES = Object.freeze({
  delegate: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
  freezeAuthority: 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs',
  mintAuthority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
});

export const BACKED_XSTOCKS_DELEGATE: string = BACKED_XSTOCKS_ROLES.delegate;
export const BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY: string =
  BACKED_XSTOCKS_ROLES.freezeAuthority;
export const BACKED_XSTOCKS_MINT_AUTHORITY: string =
  BACKED_XSTOCKS_ROLES.mintAuthority;
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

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
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: Object.freeze({
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    kind: 'XSTOCK',
    symbol: 'NVDAx',
    underlyingTicker: 'NVDA',
    canonicalPermanentDelegate: BACKED_XSTOCKS_DELEGATE,
    canonicalIssuerAuthorities: Object.freeze([
      BACKED_XSTOCKS_DELEGATE,
      BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
      BACKED_XSTOCKS_MINT_AUTHORITY,
    ]),
  }),
  [USDC_MINT]: Object.freeze({
    mint: USDC_MINT,
    kind: 'REGULATED_STABLECOIN',
    symbol: 'USDC',
    underlyingTicker: null,
    canonicalPermanentDelegate: null,
    canonicalIssuerAuthorities: Object.freeze([]),
  }),
  [USDT_MINT]: Object.freeze({
    mint: USDT_MINT,
    kind: 'REGULATED_STABLECOIN',
    symbol: 'USDT',
    underlyingTicker: null,
    canonicalPermanentDelegate: null,
    canonicalIssuerAuthorities: Object.freeze([]),
  }),
});

export const XSTOCKS_MINT_TO_UNDERLYING: Readonly<Record<string, string>> = {
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: 'NVDA',
};

export const XSTOCKS_SYMBOL_TO_UNDERLYING: Readonly<Record<string, string>> = {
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
};

export function getCanonicalRwaEntry(mint: string): CanonicalRwaEntry | null {
  return CANONICAL_RWA_REGISTRY[mint] ?? null;
}

export function isPinnedRwaAuthority(
  entry: CanonicalRwaEntry,
  pubkey: string | null | undefined,
  role: 'delegate' | 'issuer',
): boolean {
  if (!pubkey) return false;
  if (role === 'delegate') {
    return entry.canonicalPermanentDelegate === pubkey;
  }
  return entry.canonicalIssuerAuthorities.includes(pubkey);
}

export interface XStockDetectionInput {
  readonly mint: string;
  readonly symbol: string | null;
  readonly gtVerified: boolean;
  readonly categories: readonly string[];
  readonly isRwaCatalogMatch: boolean;
  readonly metadataUri: string | null;
  readonly hasScaledUiAmount?: boolean | undefined;
}

export interface XStockDetectionResult {
  readonly isXStock: boolean;
  readonly underlyingTicker: string | null;
}

export interface PythFeedMetadata {
  readonly id: string;
  readonly symbol: string | null;
  readonly isMarketOpen: boolean | null;
}

export type PythReferenceStatus =
  | 'FRESH'
  | 'STALE_OFF_HOURS'
  | 'UNAVAILABLE'
  | 'NOT_APPLICABLE';

export interface ResolvedScaledUiMultiplier {
  readonly activeMultiplier: string | null;
  readonly isTransitionPending: boolean;
  readonly effectiveTimestamp: number | null;
}

export interface EvaluatedPythEquity {
  readonly isXStock: boolean;
  readonly underlyingTicker: string | null;
  readonly referenceStatus: PythReferenceStatus;
  readonly dexPriceUsd: string | null;
  readonly referencePriceUsd: string | null;
  readonly spreadBps: number | null;
  readonly spreadLabel: 'COMPUTED' | null;
  readonly scaledUiMultiplier: string | null;
  readonly scaledUiMultiplierPending: boolean;
  readonly scaledUiEffectiveTimestamp: number | null;
  readonly referencePublishedAt: string | null;
  readonly referenceSourceUrl: string | null;
  readonly isMarketOpen: boolean | null;
  readonly ageSeconds: number | null;
  readonly confidenceRatioBps: bigint | null;
}

export interface PythEquityClientOptions {
  readonly pythApiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly nowUnixSeconds?: number | undefined;
  readonly scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null | undefined;
  readonly feedCache?: SwrCache<PythFeedMetadata | null> | undefined;
  readonly latestCache?: SwrCache<unknown> | undefined;
}

const pythFeedItemSchema = z
  .object({
    id: z.string().min(1),
    market_hours: z
      .object({
        is_open: z.boolean().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    attributes: z
      .object({
        symbol: z.string().optional(),
        display_symbol: z.string().optional(),
        nasdaq_symbol: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const pythLatestSchema = z
  .object({
    parsed: z
      .array(
        z
          .object({
            id: z.string().optional(),
            price: z.object({
              price: z.union([z.string(), z.number()]),
              conf: z.union([z.string(), z.number()]),
              expo: z.number().int(),
              publish_time: z.number().int(),
            }),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

const pythCombinedSnapshotSchema = z
  .object({
    feed: pythFeedItemSchema.nullable().optional(),
    latest: z.unknown().nullable().optional(),
  })
  .passthrough();

const sharedFeedCache = new SwrCache<PythFeedMetadata | null>({
  maxEntries: 128,
});
const sharedLatestCache = new SwrCache<unknown>({ maxEntries: 128 });

function deriveUnderlyingFromSymbol(symbol: string | null): string | null {
  if (!symbol) return null;
  const trimmed = symbol.trim();
  const upper = trimmed.toUpperCase();
  const curated = XSTOCKS_SYMBOL_TO_UNDERLYING[upper];
  if (curated) return curated;
  if (/^[A-Z]{2,6}x$/.test(trimmed)) {
    return trimmed.slice(0, -1).toUpperCase();
  }
  return null;
}

export function detectXStock(
  input: XStockDetectionInput,
): XStockDetectionResult {
  const canonical = getCanonicalRwaEntry(input.mint);
  if (canonical?.kind === 'XSTOCK') {
    return {
      isXStock: true,
      underlyingTicker: canonical.underlyingTicker,
    };
  }

  if (input.isRwaCatalogMatch === true) {
    return {
      isXStock: true,
      underlyingTicker: deriveUnderlyingFromSymbol(input.symbol),
    };
  }

  return { isXStock: false, underlyingTicker: null };
}

export function resolveScaledUiMultiplier(
  config: ParsedScaledUiAmountConfig | null | undefined,
  nowUnixSeconds: number,
): ResolvedScaledUiMultiplier {
  if (!config) {
    return {
      activeMultiplier: null,
      isTransitionPending: false,
      effectiveTimestamp: null,
    };
  }

  const effectiveTs = config.newMultiplierEffectiveTimestamp;
  const hasEffectiveTs = effectiveTs !== null && effectiveTs > 0;
  const activeMultiplier =
    hasEffectiveTs &&
    nowUnixSeconds >= effectiveTs &&
    config.newMultiplier !== null
      ? config.newMultiplier
      : (config.multiplier ?? config.newMultiplier);

  const isTransitionPending =
    hasEffectiveTs &&
    config.newMultiplier !== null &&
    config.multiplier !== null &&
    config.newMultiplier !== config.multiplier &&
    Math.abs(nowUnixSeconds - effectiveTs) <=
      SCALED_UI_TRANSITION_WINDOW_SECONDS;

  return {
    activeMultiplier,
    isTransitionPending,
    effectiveTimestamp: effectiveTs,
  };
}

function buildPythLatestUrl(feedId: string | null): string {
  if (!feedId) return `${PYTH_HERMES_BASE_URL}/price_feeds`;
  return `${PYTH_HERMES_BASE_URL}/updates/price/latest?ids[]=${encodeURIComponent(feedId)}&parsed=true`;
}

export function evaluatePythEquitySnapshot(params: {
  readonly isXStock: boolean;
  readonly underlyingTicker: string | null;
  readonly dexPriceUsd1e8: bigint | null;
  readonly rawSnapshot: unknown;
  readonly scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null | undefined;
  readonly nowUnixSeconds?: number | undefined;
}): EvaluatedPythEquity {
  const nowUnix = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  const scaledUi = resolveScaledUiMultiplier(
    params.scaledUiAmountConfig,
    nowUnix,
  );
  const dexPriceUsd =
    params.dexPriceUsd1e8 !== null
      ? formatFixed1e8(params.dexPriceUsd1e8, 8)
      : null;

  if (!params.isXStock) {
    return {
      isXStock: false,
      underlyingTicker: null,
      referenceStatus: 'NOT_APPLICABLE',
      dexPriceUsd: null,
      referencePriceUsd: null,
      spreadBps: null,
      spreadLabel: null,
      scaledUiMultiplier: scaledUi.activeMultiplier,
      scaledUiMultiplierPending: false,
      scaledUiEffectiveTimestamp: scaledUi.effectiveTimestamp,
      referencePublishedAt: null,
      referenceSourceUrl: null,
      isMarketOpen: null,
      ageSeconds: null,
      confidenceRatioBps: null,
    };
  }

  const snapshotParsed = pythCombinedSnapshotSchema.safeParse(
    params.rawSnapshot,
  );
  const feed = snapshotParsed.success ? snapshotParsed.data.feed : null;
  const feedId = feed?.id ?? null;
  const isMarketOpen = feed?.market_hours?.is_open ?? null;
  const sourceUrl = buildPythLatestUrl(feedId);

  const latestRaw = snapshotParsed.success
    ? snapshotParsed.data.latest
    : params.rawSnapshot;
  const latestParsed = pythLatestSchema.safeParse(latestRaw);
  const entry = latestParsed.success
    ? latestParsed.data.parsed?.[0]
    : undefined;

  if (!entry) {
    return {
      isXStock: true,
      underlyingTicker: params.underlyingTicker,
      referenceStatus:
        isMarketOpen === false ? 'STALE_OFF_HOURS' : 'UNAVAILABLE',
      dexPriceUsd,
      referencePriceUsd: null,
      spreadBps: null,
      spreadLabel: null,
      scaledUiMultiplier: scaledUi.activeMultiplier,
      scaledUiMultiplierPending: scaledUi.isTransitionPending,
      scaledUiEffectiveTimestamp: scaledUi.effectiveTimestamp,
      referencePublishedAt: null,
      referenceSourceUrl: sourceUrl,
      isMarketOpen,
      ageSeconds: null,
      confidenceRatioBps: null,
    };
  }

  const priceBigInt = parseSignedBigInt(entry.price.price);
  const confBigInt = parseAtomicBigInt(entry.price.conf);
  const refPrice1e8 = pythPriceToFixed1e8(entry.price.price, entry.price.expo);

  if (
    priceBigInt === null ||
    priceBigInt <= 0n ||
    refPrice1e8 === null ||
    refPrice1e8 <= 0n
  ) {
    return {
      isXStock: true,
      underlyingTicker: params.underlyingTicker,
      referenceStatus:
        isMarketOpen === false ? 'STALE_OFF_HOURS' : 'UNAVAILABLE',
      dexPriceUsd,
      referencePriceUsd: null,
      spreadBps: null,
      spreadLabel: null,
      scaledUiMultiplier: scaledUi.activeMultiplier,
      scaledUiMultiplierPending: scaledUi.isTransitionPending,
      scaledUiEffectiveTimestamp: scaledUi.effectiveTimestamp,
      referencePublishedAt: null,
      referenceSourceUrl: sourceUrl,
      isMarketOpen,
      ageSeconds: null,
      confidenceRatioBps: null,
    };
  }

  const ageSeconds = Math.max(
    0,
    Math.trunc(nowUnix - entry.price.publish_time),
  );
  const confidenceRatioBps =
    confBigInt !== null
      ? computeConfidenceRatioBps(confBigInt, priceBigInt)
      : null;

  const spreadBps =
    params.dexPriceUsd1e8 !== null && params.dexPriceUsd1e8 > 0n
      ? computeSignedSpreadBps(params.dexPriceUsd1e8, refPrice1e8)
      : null;

  const isStaleOrOffHours =
    ageSeconds > MAX_PYTH_REFERENCE_AGE_SECONDS ||
    (confidenceRatioBps !== null &&
      confidenceRatioBps > MAX_PYTH_CONFIDENCE_BPS) ||
    isMarketOpen === false;

  return {
    isXStock: true,
    underlyingTicker: params.underlyingTicker,
    referenceStatus: isStaleOrOffHours ? 'STALE_OFF_HOURS' : 'FRESH',
    dexPriceUsd,
    referencePriceUsd: formatFixed1e8(refPrice1e8, 8),
    spreadBps,
    spreadLabel: spreadBps !== null ? 'COMPUTED' : null,
    scaledUiMultiplier: scaledUi.activeMultiplier,
    scaledUiMultiplierPending: scaledUi.isTransitionPending,
    scaledUiEffectiveTimestamp: scaledUi.effectiveTimestamp,
    referencePublishedAt: new Date(
      entry.price.publish_time * 1000,
    ).toISOString(),
    referenceSourceUrl: buildPythLatestUrl(entry.id ?? feedId),
    isMarketOpen,
    ageSeconds,
    confidenceRatioBps,
  };
}

async function fetchPythJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly body: unknown }> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    return { ok: response.ok, body };
  } catch {
    return { ok: false, body: null };
  }
}

async function resolvePythFeed(
  ticker: string,
  timeoutMs: number,
  feedCache: SwrCache<PythFeedMetadata | null>,
): Promise<PythFeedMetadata | null> {
  const normalized = ticker.trim().toUpperCase();
  const cacheKey = `pyth:feed:${normalized}`;
  try {
    const result = await feedCache.getOrLoad(
      cacheKey,
      async () => {
        const query = `price_feeds?query=${encodeURIComponent(normalized)}&asset_type=equity`;
        let res = await fetchPythJson(
          `${PYTH_HERMES_BASE_URL}/${query}`,
          { accept: 'application/json' },
          timeoutMs,
        );
        if (!res.ok || !Array.isArray(res.body)) {
          res = await fetchPythJson(
            `${PYTH_HERMES_MIRROR_URL}/${query}`,
            { accept: 'application/json' },
            timeoutMs,
          );
        }
        if (!res.ok || !Array.isArray(res.body) || res.body.length === 0) {
          return null;
        }

        const feeds = res.body
          .map((item) => pythFeedItemSchema.safeParse(item))
          .filter((parsed) => parsed.success)
          .map((parsed) => parsed.data);

        if (feeds.length === 0) return null;
        const targetSymbol = `Equity.US.${normalized}/USD`;
        const preferred =
          feeds.find(
            (item) =>
              item.attributes?.symbol === targetSymbol ||
              item.attributes?.display_symbol === normalized ||
              item.attributes?.nasdaq_symbol === normalized,
          ) ?? feeds[0];
        if (!preferred) return null;

        return {
          id: preferred.id,
          symbol: preferred.attributes?.symbol ?? null,
          isMarketOpen: preferred.market_hours?.is_open ?? null,
        };
      },
      { ttlMs: FEED_CACHE_TTL_MS, swrMs: FEED_CACHE_SWR_MS },
    );
    return result.value;
  } catch {
    return null;
  }
}

async function fetchPythLatestPrice(
  feedId: string,
  pythApiKey: string | undefined,
  timeoutMs: number,
  latestCache: SwrCache<unknown>,
): Promise<unknown> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const trimmedKey = pythApiKey?.trim();
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  const cacheKey = `pyth:latest:${feedId}:${trimmedKey ? 'auth' : 'anon'}`;

  try {
    const result = await latestCache.getOrLoad(
      cacheKey,
      async () => {
        const path = `updates/price/latest?ids[]=${encodeURIComponent(feedId)}&parsed=true`;
        const res = await fetchPythJson(
          `${PYTH_HERMES_BASE_URL}/${path}`,
          headers,
          timeoutMs,
        );
        if (res.ok && res.body) return res.body;

        const mirror = await fetchPythJson(
          `${PYTH_HERMES_MIRROR_URL}/${path}`,
          headers,
          timeoutMs,
        );
        return mirror.ok ? mirror.body : null;
      },
      { ttlMs: PRICE_CACHE_TTL_MS, swrMs: PRICE_CACHE_SWR_MS },
    );
    return result.value;
  } catch {
    return null;
  }
}

export async function fetchPythEquityPeg(
  detection: XStockDetectionResult,
  dexPriceUsd1e8: bigint | null,
  options: PythEquityClientOptions = {},
): Promise<EvaluatedPythEquity> {
  if (!detection.isXStock) {
    return evaluatePythEquitySnapshot({
      isXStock: false,
      underlyingTicker: null,
      dexPriceUsd1e8,
      rawSnapshot: null,
      scaledUiAmountConfig: options.scaledUiAmountConfig,
      nowUnixSeconds: options.nowUnixSeconds,
    });
  }

  if (!detection.underlyingTicker) {
    return evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: null,
      dexPriceUsd1e8,
      rawSnapshot: null,
      scaledUiAmountConfig: options.scaledUiAmountConfig,
      nowUnixSeconds: options.nowUnixSeconds,
    });
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const feedCache = options.feedCache ?? sharedFeedCache;
  const latestCache = options.latestCache ?? sharedLatestCache;

  const feed = await resolvePythFeed(
    detection.underlyingTicker,
    timeoutMs,
    feedCache,
  );
  if (!feed) {
    return evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: detection.underlyingTicker,
      dexPriceUsd1e8,
      rawSnapshot: null,
      scaledUiAmountConfig: options.scaledUiAmountConfig,
      nowUnixSeconds: options.nowUnixSeconds,
    });
  }

  const latest = await fetchPythLatestPrice(
    feed.id,
    options.pythApiKey,
    timeoutMs,
    latestCache,
  );

  return evaluatePythEquitySnapshot({
    isXStock: true,
    underlyingTicker: detection.underlyingTicker,
    dexPriceUsd1e8,
    rawSnapshot: {
      feed: {
        id: feed.id,
        market_hours: { is_open: feed.isMarketOpen },
        attributes: { symbol: feed.symbol },
      },
      latest,
    },
    scaledUiAmountConfig: options.scaledUiAmountConfig,
    nowUnixSeconds: options.nowUnixSeconds,
  });
}
