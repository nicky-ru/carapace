import { SwrCache } from '@carapace/agent-core';
import type { EquityMarketSession } from '@carapace/schemas';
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
export const XSTOCKS_PUBLIC_API_BASE_URL =
  'https://api.xstocks.fi/api/v2/public/assets';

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
const FEED_CACHE_TTL_MS = 86_400_000; // 24h static feed id/symbol/schedule
const FEED_CACHE_SWR_MS = 3_600_000;
const FEED_MISS_CACHE_TTL_MS = 300_000; // 5m for confirmed empty feed list
const MARKET_HOURS_CACHE_TTL_MS = 60_000; // 60s mutable market_hours
const MARKET_HOURS_CACHE_SWR_MS = 30_000;
const PRICE_CACHE_TTL_MS = 30_000; // 30s
const PRICE_CACHE_SWR_MS = 30_000;
const XSTOCK_SESSION_TTL_MS = 60_000; // 60s
const XSTOCK_SESSION_SWR_MS = 30_000;

export const MAX_PYTH_REFERENCE_AGE_SECONDS = 900;
export const MAX_PYTH_CONFIDENCE_BPS = 50n;
export const MAX_XSTOCK_PEG_SPREAD_BPS = 150;
const SCALED_UI_TRANSITION_WINDOW_SECONDS = 86_400;
const XSTOCK_SYMBOL_RE = /^[A-Za-z0-9.-]{1,16}$/;

const NY_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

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

export interface PythMarketHoursSnapshot {
  readonly isMarketOpen: boolean | null;
  readonly nextOpen: number | null;
  readonly nextClose: number | null;
}

export interface PythFeedMetadata {
  readonly id: string;
  readonly symbol: string | null;
  readonly isMarketOpen: boolean | null;
  readonly nextOpen?: number | null | undefined;
  readonly nextClose?: number | null | undefined;
  readonly schedule?: string | null | undefined;
}

export type PythReferenceStatus =
  | 'FRESH'
  | 'STALE'
  | 'UNAVAILABLE'
  | 'NOT_APPLICABLE';

export type PythUnavailableReason =
  | 'NO_FEED'
  | 'AUTH_REQUIRED'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'TIMEOUT_OR_NETWORK'
  | 'EMPTY_PRICE'
  | 'INVALID_PRICE';

export interface XStockTradingSession {
  readonly marketSession: EquityMarketSession;
  readonly xstockTradingOpen: boolean;
  readonly isTradingHalted: boolean;
  readonly tradingHoursMode: string | null;
  readonly sourceUrl: string;
}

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
  readonly marketSession: EquityMarketSession | null;
  readonly xstockTradingOpen: boolean | null;
  readonly isTradingHalted: boolean;
  readonly marketSessionSourceUrl: string | null;
  readonly ageSeconds: number | null;
  readonly confidenceRatioBps: bigint | null;
  readonly unavailableReason: PythUnavailableReason | null;
  readonly unavailableHttpStatus: number | null;
}

export interface PythEquityClientOptions {
  readonly pythApiKey?: string | undefined;
  readonly xstockSymbol?: string | null | undefined;
  readonly timeoutMs?: number | undefined;
  readonly nowUnixSeconds?: number | undefined;
  readonly scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null | undefined;
  readonly feedCache?: SwrCache<PythFeedMetadata | null> | undefined;
  readonly marketHoursCache?: SwrCache<PythMarketHoursSnapshot> | undefined;
  readonly latestCache?: SwrCache<unknown> | undefined;
  readonly xstockSessionCache?: SwrCache<XStockTradingSession> | undefined;
}

const pythFeedItemSchema = z
  .object({
    id: z.string().min(1),
    market_hours: z
      .object({
        is_open: z.boolean().nullable().optional(),
        next_open: z.number().int().nullable().optional(),
        next_close: z.number().int().nullable().optional(),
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
        schedule: z.string().nullable().optional(),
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

const pythRecordedErrorSchema = z
  .object({
    httpStatus: z.number().int().optional(),
  })
  .passthrough();

const pythCombinedSnapshotSchema = z
  .object({
    feed: pythFeedItemSchema.nullable().optional(),
    latest: z.unknown().nullable().optional(),
  })
  .passthrough();

const xstockAssetApiSchema = z
  .object({
    isTradingHalted: z.boolean().optional(),
    trading: z
      .object({
        tradingHoursMode: z.string().nullable().optional(),
        isTradingHalted: z.boolean().optional(),
        currentPeriod: z
          .enum(['market', 'extended', 'overnight', 'closed'])
          .nullable()
          .optional(),
        openNow: z.boolean().nullable().optional(),
        nextChangeAt: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const sharedFeedCache = new SwrCache<PythFeedMetadata | null>({
  maxEntries: 128,
});
const sharedMarketHoursCache = new SwrCache<PythMarketHoursSnapshot>({
  maxEntries: 128,
});
const sharedLatestCache = new SwrCache<unknown>({ maxEntries: 128 });
const sharedXStockSessionCache = new SwrCache<XStockTradingSession>({
  maxEntries: 128,
});

interface HttpJsonResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly errorKind: 'ok' | 'http_error' | 'timeout_or_network';
}

interface PythAttemptSummary {
  readonly host: string;
  readonly status: number;
  readonly reason: PythUnavailableReason;
}

class PythPriceFetchError extends Error {
  readonly reason: PythUnavailableReason;
  readonly httpStatus: number | null;
  readonly attempts: readonly PythAttemptSummary[];

  constructor(params: {
    readonly message: string;
    readonly reason: PythUnavailableReason;
    readonly httpStatus: number | null;
    readonly attempts: readonly PythAttemptSummary[];
  }) {
    super(params.message);
    this.name = 'PythPriceFetchError';
    this.reason = params.reason;
    this.httpStatus = params.httpStatus;
    this.attempts = params.attempts;
  }
}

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

function extractNyTimeParts(nowUnixSeconds: number): {
  readonly weekday: string;
  readonly mmdd: string;
  readonly hhmm: number;
} {
  const parts = NY_TIME_FORMATTER.formatToParts(
    new Date(nowUnixSeconds * 1000),
  );
  const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const rawHour = lookup('hour');
  const hourNum = rawHour === '24' ? 0 : Number.parseInt(rawHour, 10);
  const minuteNum = Number.parseInt(lookup('minute'), 10);
  return {
    weekday: lookup('weekday'),
    mmdd: `${lookup('month')}${lookup('day')}`,
    hhmm:
      (Number.isFinite(hourNum) ? hourNum : 0) * 100 +
      (Number.isFinite(minuteNum) ? minuteNum : 0),
  };
}

function isScheduleHolidayClosed(
  schedule: string | null | undefined,
  mmdd: string,
): boolean {
  if (!schedule) return false;
  const segments = schedule.split(';');
  const holidays = segments[2];
  if (!holidays) return false;
  const target = `${mmdd}/C`;
  return holidays
    .split(',')
    .some((entry) => entry.trim().toUpperCase() === target);
}

function deriveUsEquity24x5Session(
  nowUnixSeconds: number,
  isMarketOpen: boolean | null,
  schedule: string | null | undefined,
): {
  readonly marketSession: EquityMarketSession | null;
  readonly xstockTradingOpen: boolean | null;
} {
  if (isMarketOpen === true) {
    return { marketSession: 'REGULAR', xstockTradingOpen: true };
  }
  if (isMarketOpen === null) {
    return { marketSession: null, xstockTradingOpen: null };
  }

  const { weekday, mmdd, hhmm } = extractNyTimeParts(nowUnixSeconds);
  if (isScheduleHolidayClosed(schedule, mmdd)) {
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }

  const isWeekday =
    weekday === 'Mon' ||
    weekday === 'Tue' ||
    weekday === 'Wed' ||
    weekday === 'Thu' ||
    weekday === 'Fri';

  if (isWeekday && hhmm >= 930 && hhmm < 1600) {
    // Regular NYSE/Nasdaq hours, yet Pyth reported is_open: false (holiday/halt/early close).
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }
  if (
    isWeekday &&
    ((hhmm >= 400 && hhmm < 930) || (hhmm >= 1600 && hhmm < 2000))
  ) {
    return { marketSession: 'EXTENDED', xstockTradingOpen: true };
  }

  const isOvernightWeekday =
    (weekday === 'Mon' ||
      weekday === 'Tue' ||
      weekday === 'Wed' ||
      weekday === 'Thu') &&
    (hhmm < 400 || hhmm >= 2000);
  if (
    isOvernightWeekday ||
    (weekday === 'Fri' && hhmm < 400) ||
    (weekday === 'Sun' && hhmm >= 2000)
  ) {
    return { marketSession: 'OVERNIGHT', xstockTradingOpen: true };
  }

  return { marketSession: 'CLOSED', xstockTradingOpen: false };
}

function resolveMarketSession(params: {
  readonly xstockSession?: XStockTradingSession | null | undefined;
  readonly isMarketOpen: boolean | null;
  readonly schedule?: string | null | undefined;
  readonly nowUnixSeconds: number;
  readonly fallbackSourceUrl: string;
}): {
  readonly marketSession: EquityMarketSession | null;
  readonly xstockTradingOpen: boolean | null;
  readonly isTradingHalted: boolean;
  readonly marketSessionSourceUrl: string | null;
} {
  if (params.xstockSession) {
    return {
      marketSession: params.xstockSession.marketSession,
      xstockTradingOpen: params.xstockSession.xstockTradingOpen,
      isTradingHalted: params.xstockSession.isTradingHalted,
      marketSessionSourceUrl: params.xstockSession.sourceUrl,
    };
  }

  const derived = deriveUsEquity24x5Session(
    params.nowUnixSeconds,
    params.isMarketOpen,
    params.schedule,
  );
  return {
    marketSession: derived.marketSession,
    xstockTradingOpen: derived.xstockTradingOpen,
    isTradingHalted: false,
    marketSessionSourceUrl:
      derived.marketSession !== null ? params.fallbackSourceUrl : null,
  };
}

function classifyHttpStatus(status: number): PythUnavailableReason {
  if (status === 401 || status === 403) return 'AUTH_REQUIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 400) return 'HTTP_ERROR';
  return 'EMPTY_PRICE';
}

function inferRecordedUnavailableReason(
  latestRaw: unknown,
  hasFeedId: boolean,
): {
  readonly reason: PythUnavailableReason;
  readonly httpStatus: number | null;
} {
  const errParsed = pythRecordedErrorSchema.safeParse(latestRaw);
  if (
    errParsed.success &&
    errParsed.data.httpStatus !== undefined &&
    errParsed.data.httpStatus >= 400
  ) {
    return {
      reason: classifyHttpStatus(errParsed.data.httpStatus),
      httpStatus: errParsed.data.httpStatus,
    };
  }
  return {
    reason: hasFeedId ? 'EMPTY_PRICE' : 'NO_FEED',
    httpStatus: null,
  };
}

function buildUnavailableEquityResult(params: {
  readonly underlyingTicker: string | null;
  readonly dexPriceUsd: string | null;
  readonly scaledUi: ResolvedScaledUiMultiplier;
  readonly sourceUrl: string;
  readonly isMarketOpen: boolean | null;
  readonly session: ReturnType<typeof resolveMarketSession>;
  readonly unavailableReason: PythUnavailableReason;
  readonly unavailableHttpStatus: number | null;
}): EvaluatedPythEquity {
  return {
    isXStock: true,
    underlyingTicker: params.underlyingTicker,
    referenceStatus: 'UNAVAILABLE',
    dexPriceUsd: params.dexPriceUsd,
    referencePriceUsd: null,
    spreadBps: null,
    spreadLabel: null,
    scaledUiMultiplier: params.scaledUi.activeMultiplier,
    scaledUiMultiplierPending: params.scaledUi.isTransitionPending,
    scaledUiEffectiveTimestamp: params.scaledUi.effectiveTimestamp,
    referencePublishedAt: null,
    referenceSourceUrl: params.sourceUrl,
    isMarketOpen: params.isMarketOpen,
    marketSession: params.session.marketSession,
    xstockTradingOpen: params.session.xstockTradingOpen,
    isTradingHalted: params.session.isTradingHalted,
    marketSessionSourceUrl: params.session.marketSessionSourceUrl,
    ageSeconds: null,
    confidenceRatioBps: null,
    unavailableReason: params.unavailableReason,
    unavailableHttpStatus: params.unavailableHttpStatus,
  };
}

export function evaluatePythEquitySnapshot(params: {
  readonly isXStock: boolean;
  readonly underlyingTicker: string | null;
  readonly dexPriceUsd1e8: bigint | null;
  readonly rawSnapshot: unknown;
  readonly scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null | undefined;
  readonly nowUnixSeconds?: number | undefined;
  readonly xstockSession?: XStockTradingSession | null | undefined;
  readonly unavailableReason?: PythUnavailableReason | null | undefined;
  readonly unavailableHttpStatus?: number | null | undefined;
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
      marketSession: null,
      xstockTradingOpen: null,
      isTradingHalted: false,
      marketSessionSourceUrl: null,
      ageSeconds: null,
      confidenceRatioBps: null,
      unavailableReason: null,
      unavailableHttpStatus: null,
    };
  }

  const snapshotParsed = pythCombinedSnapshotSchema.safeParse(
    params.rawSnapshot,
  );
  const feed = snapshotParsed.success ? snapshotParsed.data.feed : null;
  const feedId = feed?.id ?? null;
  const isMarketOpen = feed?.market_hours?.is_open ?? null;
  const schedule = feed?.attributes?.schedule ?? null;
  const sourceUrl = buildPythLatestUrl(feedId);
  const session = resolveMarketSession({
    xstockSession: params.xstockSession,
    isMarketOpen,
    schedule,
    nowUnixSeconds: nowUnix,
    fallbackSourceUrl: `${PYTH_HERMES_BASE_URL}/price_feeds`,
  });

  const latestRaw = snapshotParsed.success
    ? snapshotParsed.data.latest
    : params.rawSnapshot;
  const latestParsed = pythLatestSchema.safeParse(latestRaw);
  const entry = latestParsed.success
    ? latestParsed.data.parsed?.[0]
    : undefined;

  if (!entry) {
    const inferred = inferRecordedUnavailableReason(latestRaw, feedId !== null);
    return buildUnavailableEquityResult({
      underlyingTicker: params.underlyingTicker,
      dexPriceUsd,
      scaledUi,
      sourceUrl,
      isMarketOpen,
      session,
      unavailableReason: params.unavailableReason ?? inferred.reason,
      unavailableHttpStatus:
        params.unavailableHttpStatus ?? inferred.httpStatus,
    });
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
    return buildUnavailableEquityResult({
      underlyingTicker: params.underlyingTicker,
      dexPriceUsd,
      scaledUi,
      sourceUrl,
      isMarketOpen,
      session,
      unavailableReason: 'INVALID_PRICE',
      unavailableHttpStatus: null,
    });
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

  const isStale =
    ageSeconds > MAX_PYTH_REFERENCE_AGE_SECONDS ||
    (confidenceRatioBps !== null &&
      confidenceRatioBps > MAX_PYTH_CONFIDENCE_BPS);

  return {
    isXStock: true,
    underlyingTicker: params.underlyingTicker,
    referenceStatus: isStale ? 'STALE' : 'FRESH',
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
    marketSession: session.marketSession,
    xstockTradingOpen: session.xstockTradingOpen,
    isTradingHalted: session.isTradingHalted,
    marketSessionSourceUrl: session.marketSessionSourceUrl,
    ageSeconds,
    confidenceRatioBps,
    unavailableReason: null,
    unavailableHttpStatus: null,
  };
}

async function fetchPythJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<HttpJsonResult> {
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
    return {
      ok: response.ok,
      status: response.status,
      body,
      errorKind: response.ok ? 'ok' : 'http_error',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      body: null,
      errorKind: 'timeout_or_network',
    };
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

function selectPreferredFeedMetadata(
  rawBody: readonly unknown[],
  normalized: string,
): PythFeedMetadata | null {
  const feeds = rawBody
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
    nextOpen: preferred.market_hours?.next_open ?? null,
    nextClose: preferred.market_hours?.next_close ?? null,
    schedule: preferred.attributes?.schedule ?? null,
  };
}

async function fetchPythFeedList(
  normalized: string,
  timeoutMs: number,
): Promise<PythFeedMetadata | null> {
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
    throw new Error('PYTH_PRICE_FEEDS_UNAVAILABLE');
  }
  if (res.body.length === 0) {
    return null;
  }
  return selectPreferredFeedMetadata(res.body, normalized);
}

function isMarketHoursBoundaryPassed(
  snapshot: PythMarketHoursSnapshot,
  nowUnixSeconds: number,
): boolean {
  if (snapshot.nextOpen !== null && nowUnixSeconds >= snapshot.nextOpen) {
    return true;
  }
  if (snapshot.nextClose !== null && nowUnixSeconds >= snapshot.nextClose) {
    return true;
  }
  return false;
}

function toMarketHoursSnapshot(
  feed: PythFeedMetadata,
): PythMarketHoursSnapshot {
  return {
    isMarketOpen: feed.isMarketOpen,
    nextOpen: feed.nextOpen ?? null,
    nextClose: feed.nextClose ?? null,
  };
}

async function resolvePythFeed(
  ticker: string,
  timeoutMs: number,
  nowUnixSeconds: number,
  feedCache: SwrCache<PythFeedMetadata | null>,
  marketHoursCache: SwrCache<PythMarketHoursSnapshot>,
): Promise<PythFeedMetadata | null> {
  const normalized = ticker.trim().toUpperCase();
  const feedKey = `pyth:feed:${normalized}`;
  const mhKey = `pyth:mh:${normalized}`;

  const cachedMh = marketHoursCache.get(mhKey);
  if (cachedMh && isMarketHoursBoundaryPassed(cachedMh, nowUnixSeconds)) {
    marketHoursCache.delete(mhKey);
  }

  const cachedStatic = feedCache.get(feedKey);
  if (cachedStatic === null) {
    return null;
  }

  if (cachedStatic !== undefined) {
    try {
      const mhResult = await marketHoursCache.getOrLoad(
        mhKey,
        async () => {
          const fresh = await fetchPythFeedList(normalized, timeoutMs);
          if (!fresh) {
            throw new Error('PYTH_MARKET_HOURS_EMPTY');
          }
          return toMarketHoursSnapshot(fresh);
        },
        { ttlMs: MARKET_HOURS_CACHE_TTL_MS, swrMs: MARKET_HOURS_CACHE_SWR_MS },
      );
      return {
        ...cachedStatic,
        isMarketOpen: mhResult.value.isMarketOpen,
        nextOpen: mhResult.value.nextOpen,
        nextClose: mhResult.value.nextClose,
      };
    } catch {
      return {
        ...cachedStatic,
        isMarketOpen: null,
        nextOpen: null,
        nextClose: null,
      };
    }
  }

  try {
    const loaded = await fetchPythFeedList(normalized, timeoutMs);
    if (!loaded) {
      feedCache.set(feedKey, null, FEED_MISS_CACHE_TTL_MS, 0);
      return null;
    }
    feedCache.set(feedKey, loaded, FEED_CACHE_TTL_MS, FEED_CACHE_SWR_MS);
    marketHoursCache.set(
      mhKey,
      toMarketHoursSnapshot(loaded),
      MARKET_HOURS_CACHE_TTL_MS,
      MARKET_HOURS_CACHE_SWR_MS,
    );
    return loaded;
  } catch {
    return null;
  }
}

function classifyAttemptFailure(res: HttpJsonResult): PythUnavailableReason {
  if (res.errorKind === 'timeout_or_network') {
    return 'TIMEOUT_OR_NETWORK';
  }
  return classifyHttpStatus(res.status);
}

function hasParsedPythPrice(body: unknown): boolean {
  const parsed = pythLatestSchema.safeParse(body);
  return parsed.success && (parsed.data.parsed?.length ?? 0) > 0;
}

async function fetchPythLatestPrice(params: {
  readonly ticker: string;
  readonly feedId: string;
  readonly pythApiKey: string | undefined;
  readonly timeoutMs: number;
  readonly latestCache: SwrCache<unknown>;
}): Promise<{
  readonly latest: unknown;
  readonly unavailableReason: PythUnavailableReason | null;
  readonly httpStatus: number | null;
}> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const trimmedKey = params.pythApiKey?.trim();
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  const cacheKey = `pyth:latest:${params.feedId}:${trimmedKey ? 'auth' : 'anon'}`;

  try {
    const result = await params.latestCache.getOrLoad(
      cacheKey,
      async () => {
        const path = `updates/price/latest?ids[]=${encodeURIComponent(params.feedId)}&parsed=true`;
        const attempts: PythAttemptSummary[] = [];

        const primaryRes = await fetchPythJson(
          `${PYTH_HERMES_BASE_URL}/${path}`,
          headers,
          params.timeoutMs,
        );
        if (primaryRes.ok && hasParsedPythPrice(primaryRes.body)) {
          return primaryRes.body;
        }
        attempts.push({
          host: 'hermes.pyth.network',
          status: primaryRes.status,
          reason: classifyAttemptFailure(primaryRes),
        });

        const mirrorRes = await fetchPythJson(
          `${PYTH_HERMES_MIRROR_URL}/${path}`,
          headers,
          params.timeoutMs,
        );
        if (mirrorRes.ok && hasParsedPythPrice(mirrorRes.body)) {
          return mirrorRes.body;
        }
        attempts.push({
          host: 'pyth.dourolabs.app',
          status: mirrorRes.status,
          reason: classifyAttemptFailure(mirrorRes),
        });

        const primaryAttempt = attempts[0];
        const reason = primaryAttempt?.reason ?? 'EMPTY_PRICE';
        const httpStatus =
          primaryAttempt && primaryAttempt.status >= 400
            ? primaryAttempt.status
            : null;
        throw new PythPriceFetchError({
          message: `Pyth Hermes latest price unavailable for ${params.ticker}`,
          reason,
          httpStatus,
          attempts,
        });
      },
      {
        ttlMs: PRICE_CACHE_TTL_MS,
        swrMs: PRICE_CACHE_SWR_MS,
        shouldCache: (value) => value !== null,
      },
    );
    return { latest: result.value, unavailableReason: null, httpStatus: null };
  } catch (error) {
    const fetchError = error instanceof PythPriceFetchError ? error : null;
    const reason = fetchError?.reason ?? 'TIMEOUT_OR_NETWORK';
    const httpStatus = fetchError?.httpStatus ?? null;
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'pyth_hermes_price_unavailable',
        ticker: params.ticker,
        feedId: params.feedId,
        hasApiKey: Boolean(trimmedKey),
        reason,
        httpStatus,
        attempts: fetchError?.attempts ?? [],
      }),
    );
    return { latest: null, unavailableReason: reason, httpStatus };
  }
}

function parseXStockSessionResponse(
  body: unknown,
  sourceUrl: string,
): XStockTradingSession | null {
  const parsed = xstockAssetApiSchema.safeParse(body);
  if (!parsed.success || !parsed.data.trading) {
    return null;
  }
  const trading = parsed.data.trading;
  const halted =
    parsed.data.isTradingHalted === true || trading.isTradingHalted === true;
  if (halted) {
    return {
      marketSession: 'CLOSED',
      xstockTradingOpen: false,
      isTradingHalted: true,
      tradingHoursMode: trading.tradingHoursMode ?? null,
      sourceUrl,
    };
  }

  let marketSession: EquityMarketSession | null = null;
  switch (trading.currentPeriod) {
    case 'market':
      marketSession = 'REGULAR';
      break;
    case 'extended':
      marketSession = 'EXTENDED';
      break;
    case 'overnight':
      marketSession = 'OVERNIGHT';
      break;
    case 'closed':
      marketSession = 'CLOSED';
      break;
    default:
      return null;
  }

  return {
    marketSession,
    xstockTradingOpen: trading.openNow ?? marketSession !== 'CLOSED',
    isTradingHalted: false,
    tradingHoursMode: trading.tradingHoursMode ?? null,
    sourceUrl,
  };
}

async function fetchXStockTradingSession(
  symbol: string | null | undefined,
  timeoutMs: number,
  cache: SwrCache<XStockTradingSession>,
): Promise<XStockTradingSession | null> {
  const trimmed = symbol?.trim();
  if (!trimmed || !XSTOCK_SYMBOL_RE.test(trimmed)) {
    return null;
  }
  const cacheKey = `xstocks:session:${trimmed.toUpperCase()}`;
  const sourceUrl = `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(trimmed)}`;

  try {
    const result = await cache.getOrLoad(
      cacheKey,
      async () => {
        const res = await fetchPythJson(
          sourceUrl,
          { accept: 'application/json' },
          timeoutMs,
        );
        if (!res.ok) {
          throw new Error(`XSTOCKS_SESSION_HTTP_${res.status}`);
        }
        const session = parseXStockSessionResponse(res.body, sourceUrl);
        if (!session) {
          throw new Error('XSTOCKS_SESSION_INVALID_SCHEMA');
        }
        return session;
      },
      { ttlMs: XSTOCK_SESSION_TTL_MS, swrMs: XSTOCK_SESSION_SWR_MS },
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
      unavailableReason: 'NO_FEED',
    });
  }

  const normalizedTicker = detection.underlyingTicker.trim().toUpperCase();
  const nowUnix = options.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const feedCache = options.feedCache ?? sharedFeedCache;
  const marketHoursCache = options.marketHoursCache ?? sharedMarketHoursCache;
  const latestCache = options.latestCache ?? sharedLatestCache;
  const xstockSessionCache =
    options.xstockSessionCache ?? sharedXStockSessionCache;
  const xstockSymbol = options.xstockSymbol ?? `${normalizedTicker}x`;
  const pinnedId = XSTOCK_PYTH_FEED_IDS[normalizedTicker];

  if (pinnedId) {
    const [feedSettled, priceSettled, sessionSettled] =
      await Promise.allSettled([
        resolvePythFeed(
          normalizedTicker,
          timeoutMs,
          nowUnix,
          feedCache,
          marketHoursCache,
        ),
        fetchPythLatestPrice({
          ticker: normalizedTicker,
          feedId: pinnedId,
          pythApiKey: options.pythApiKey,
          timeoutMs,
          latestCache,
        }),
        fetchXStockTradingSession(xstockSymbol, timeoutMs, xstockSessionCache),
      ]);

    const resolvedFeed =
      feedSettled.status === 'fulfilled' ? feedSettled.value : null;
    let priceOutcome =
      priceSettled.status === 'fulfilled'
        ? priceSettled.value
        : {
            latest: null,
            unavailableReason: 'TIMEOUT_OR_NETWORK' as PythUnavailableReason,
            httpStatus: null,
          };
    const xstockSession =
      sessionSettled.status === 'fulfilled' ? sessionSettled.value : null;

    if (
      resolvedFeed &&
      resolvedFeed.id !== pinnedId &&
      priceOutcome.latest === null
    ) {
      priceOutcome = await fetchPythLatestPrice({
        ticker: normalizedTicker,
        feedId: resolvedFeed.id,
        pythApiKey: options.pythApiKey,
        timeoutMs,
        latestCache,
      });
    }

    const activeFeed: PythFeedMetadata = resolvedFeed ?? {
      id: pinnedId,
      symbol: `Equity.US.${normalizedTicker}/USD`,
      isMarketOpen: null,
      schedule: null,
    };

    return evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: detection.underlyingTicker,
      dexPriceUsd1e8,
      rawSnapshot: {
        feed: {
          id: activeFeed.id,
          market_hours: {
            is_open: activeFeed.isMarketOpen,
            next_open: activeFeed.nextOpen ?? null,
            next_close: activeFeed.nextClose ?? null,
          },
          attributes: {
            symbol: activeFeed.symbol ?? undefined,
            schedule: activeFeed.schedule ?? null,
          },
        },
        latest: priceOutcome.latest,
      },
      scaledUiAmountConfig: options.scaledUiAmountConfig,
      nowUnixSeconds: nowUnix,
      xstockSession,
      unavailableReason: priceOutcome.unavailableReason,
      unavailableHttpStatus: priceOutcome.httpStatus,
    });
  }

  const [feedSettled, sessionSettled] = await Promise.allSettled([
    resolvePythFeed(
      normalizedTicker,
      timeoutMs,
      nowUnix,
      feedCache,
      marketHoursCache,
    ),
    fetchXStockTradingSession(xstockSymbol, timeoutMs, xstockSessionCache),
  ]);
  const feed = feedSettled.status === 'fulfilled' ? feedSettled.value : null;
  const xstockSession =
    sessionSettled.status === 'fulfilled' ? sessionSettled.value : null;

  if (!feed) {
    return evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: detection.underlyingTicker,
      dexPriceUsd1e8,
      rawSnapshot: null,
      scaledUiAmountConfig: options.scaledUiAmountConfig,
      nowUnixSeconds: nowUnix,
      xstockSession,
      unavailableReason: 'NO_FEED',
    });
  }

  const priceOutcome = await fetchPythLatestPrice({
    ticker: normalizedTicker,
    feedId: feed.id,
    pythApiKey: options.pythApiKey,
    timeoutMs,
    latestCache,
  });

  return evaluatePythEquitySnapshot({
    isXStock: true,
    underlyingTicker: detection.underlyingTicker,
    dexPriceUsd1e8,
    rawSnapshot: {
      feed: {
        id: feed.id,
        market_hours: {
          is_open: feed.isMarketOpen,
          next_open: feed.nextOpen ?? null,
          next_close: feed.nextClose ?? null,
        },
        attributes: {
          symbol: feed.symbol ?? undefined,
          schedule: feed.schedule ?? null,
        },
      },
      latest: priceOutcome.latest,
    },
    scaledUiAmountConfig: options.scaledUiAmountConfig,
    nowUnixSeconds: nowUnix,
    xstockSession,
    unavailableReason: priceOutcome.unavailableReason,
    unavailableHttpStatus: priceOutcome.httpStatus,
  });
}
