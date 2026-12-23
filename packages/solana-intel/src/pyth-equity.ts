import { SwrCache } from '@carapace/agent-core';
import { z } from 'zod';
import {
  computeConfidenceRatioBps,
  computeSignedSpreadBps,
  formatFixed1e8,
  parseAtomicBigInt,
  parseSignedBigInt,
  pythPriceToFixed1e8,
} from './bigint-math.js';
import {
  OFFLINE_RWA_SEED_MINTS,
  underlyingTickerFromXstockSymbol,
} from './rwa-registry.js';
import type { ParsedScaledUiAmountConfig } from './solana-rpc.js';

export {
  BACKED_XSTOCKS_DELEGATE,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  BACKED_XSTOCKS_MINT_AUTHORITY,
  CANONICAL_RWA_REGISTRY,
  type CanonicalRwaEntry,
  USDT_MINT,
  XSTOCKS_MINT_TO_UNDERLYING,
  XSTOCKS_SYMBOL_TO_UNDERLYING,
  getCanonicalRwaEntry,
  isPinnedRwaAuthority,
} from './rwa-registry.js';

export const PYTH_HERMES_BASE_URL = 'https://hermes.pyth.network/v2';
export const PYTH_HERMES_MIRROR_URL = 'https://pyth.dourolabs.app/hermes/v2';

/**
 * Equity.US feed ids read from Hermes
 * `GET /v2/price_feeds?query={ticker}&asset_type=equity` on 2026-12-16.
 * `attributes.base` was null on every equity hit; the US feed is the row
 * whose `attributes.symbol` is `Equity.US.{ticker}/USD`.
 */
export const XSTOCK_PYTH_FEED_IDS: Readonly<Record<string, string>> =
  Object.freeze({
    NVDA: 'b1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593',
    TSLA: '16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1',
    AAPL: '49f6b65cb1de6b10eaf75e7c03ca029c306d0357e91b5311b175084a5ad55688',
    SPY: '19e09bb805456ada3979a7d1cbb4b6d63babc3a0f8e8a9509f68afa5c4c11cd5',
    QQQ: '9695e2b96ea7b3859da9ed25b7a46a920a776e2fdae19a7bcfdf2b219230452d',
    META: '78a3e3b8e676a8f73c439f5d749737034b139bbbe899ba5775216fba596607fe',
    AMZN: 'b5d0e0fa58a1f8b81498ae670ce93c872d14434b72c364885d4fa1b257cbb07a',
    MSFT: 'd0ca23c1cc005e004ccf1db5bf76aeb6a49218f43dac3d4b275e92de12ded4d1',
    GOOGL: '5a48c03e9b9cb337801073ed9d166817473697efff0d138874e0f6a33d6d5aa6',
    COIN: 'fee33f2a978bf32dd6b662b65ba8083c6773b494f8401194ec1870c640860245',
    MSTR: 'e1e80251e5f5184f2195008382538e847fafc36f751896889dd3d1b1f6111f09',
    CRCL: '92b8527aabe59ea2b12230f7b532769b133ffb118dfbd48ff676f14b273f1365',
  });

const DEFAULT_TIMEOUT_MS = 3_000;
const FEED_CACHE_TTL_MS = 86_400_000; // 24h
const FEED_CACHE_SWR_MS = 3_600_000;
const PRICE_CACHE_TTL_MS = 30_000; // 30s
const PRICE_CACHE_SWR_MS = 30_000;

export const MAX_PYTH_REFERENCE_AGE_SECONDS = 900;
export const MAX_PYTH_CONFIDENCE_BPS = 50n;
export const MAX_XSTOCK_PEG_SPREAD_BPS = 150;
const SCALED_UI_TRANSITION_WINDOW_SECONDS = 86_400;

export interface XStockDetectionInput {
  readonly mint: string;
  readonly symbol: string | null;
  readonly gtVerified: boolean;
  readonly categories: readonly string[];
  readonly isRwaCatalogMatch: boolean;
  readonly metadataUri: string | null;
  readonly hasScaledUiAmount?: boolean | undefined;
  readonly issuerListedMint?: {
    readonly underlyingTicker: string | null;
  } | null;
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
        asset_type: z.string().optional(),
        base: z.string().nullable().optional(),
        quote_currency: z.string().nullable().optional(),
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

export function detectXStock(
  input: XStockDetectionInput,
): XStockDetectionResult {
  const seed = OFFLINE_RWA_SEED_MINTS[input.mint];
  if (seed) {
    return {
      isXStock: true,
      underlyingTicker: seed.underlyingTicker,
    };
  }

  if (input.issuerListedMint) {
    return {
      isXStock: true,
      underlyingTicker:
        input.issuerListedMint.underlyingTicker ??
        underlyingTickerFromXstockSymbol(input.symbol),
    };
  }

  if (input.isRwaCatalogMatch === true) {
    return {
      isXStock: true,
      underlyingTicker: underlyingTickerFromXstockSymbol(input.symbol),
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

type PythFeedItem = z.infer<typeof pythFeedItemSchema>;

function matchesEquityUsdFeed(feed: PythFeedItem, ticker: string): boolean {
  const attrs = feed.attributes;
  if (!attrs) return false;
  if ((attrs.asset_type ?? '').toLowerCase() !== 'equity') return false;
  if ((attrs.quote_currency ?? '').toUpperCase() !== 'USD') return false;
  const base = (attrs.base ?? '').trim().toUpperCase();
  if (base.length > 0) return base === ticker;
  const symbol = (attrs.symbol ?? '').trim().toUpperCase();
  if (symbol === `EQUITY.US.${ticker}/USD`) return true;
  const pinnedId = XSTOCK_PYTH_FEED_IDS[ticker];
  return pinnedId !== undefined && feed.id === pinnedId;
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
        if (!res.ok || !Array.isArray(res.body)) {
          throw new Error('PYTH_FEED_UPSTREAM_UNAVAILABLE');
        }
        if (res.body.length === 0) {
          return null;
        }

        const feeds = res.body
          .map((item) => pythFeedItemSchema.safeParse(item))
          .filter((parsed) => parsed.success)
          .map((parsed) => parsed.data);

        const matches = feeds.filter((item) =>
          matchesEquityUsdFeed(item, normalized),
        );
        if (matches.length === 0) return null;
        const targetSymbol = `EQUITY.US.${normalized}/USD`;
        const pinnedId = XSTOCK_PYTH_FEED_IDS[normalized];
        const preferred =
          matches.find(
            (item) => item.attributes?.symbol?.toUpperCase() === targetSymbol,
          ) ??
          matches.find((item) => item.id === pinnedId) ??
          matches[0];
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
      {
        ttlMs: PRICE_CACHE_TTL_MS,
        swrMs: PRICE_CACHE_SWR_MS,
        shouldCache: (value) => value !== null,
      },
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
