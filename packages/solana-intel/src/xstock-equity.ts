import { SwrCache } from '@carapace/agent-core';
import type {
  EquityMarketSession,
  EquityReferenceSource,
  SolanaGuardResponse,
} from '@carapace/schemas';
import { z } from 'zod';
import {
  computeSignedSpreadBps,
  formatFixed1e8,
  normalizeDexPricePerShare1e8,
  parseDecimalToFixed1e8,
} from './bigint-math.js';
import {
  OFFLINE_RWA_SEED_MINTS,
  underlyingTickerFromXstockSymbol,
} from './rwa-registry.js';
import type { ParsedScaledUiAmountConfig } from './solana-rpc.js';

export const DIA_LUMINA_BASE_URL = 'https://api.diadata.org/v2';
export const XSTOCKS_PUBLIC_API_BASE_URL =
  'https://api.xstocks.fi/api/v2/public/assets';
export const XSTOCKS_SYSTEM_STATUS_BASE_URL =
  'https://api.xstocks.fi/api/v2/public/system/status';

export const MAX_EQUITY_REFERENCE_AGE_SECONDS = 900;
export const MAX_XSTOCK_PEG_SPREAD_BPS = 150;
export const DEFAULT_EQUITY_REF_TIMEOUT_MS = 2_200;

const DIA_CATALOG_TTL_MS = 21_600_000; // 6h
const DIA_CATALOG_SWR_MS = 3_600_000; // 1h
const DIA_QUOTE_TTL_MS = 30_000; // 30s
const DIA_QUOTE_SWR_MS = 30_000; // 30s
const XSTOCK_ASSET_TTL_MS = 60_000; // 60s
const XSTOCK_ASSET_SWR_MS = 30_000; // 30s
const XSTOCK_STATUS_TTL_MS = 30_000; // 30s
const XSTOCK_STATUS_SWR_MS = 15_000; // 15s
const XSTOCK_PRICE_TTL_MS = 30_000; // 30s
const XSTOCK_PRICE_SWR_MS = 30_000; // 30s
const DEFAULT_429_BACKOFF_MS = 60_000;
const MIN_429_BACKOFF_MS = 5_000;
const MAX_429_BACKOFF_MS = 3_600_000;
const SCALED_UI_TRANSITION_WINDOW_SECONDS = 86_400;
const MAX_EQUITY_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB
const STRICT_IDENTIFIER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,14}[A-Za-z0-9])?$/;
const XSTOCK_SUFFIX_RE = /^[A-Za-z0-9.-]+[xX]$/;

function isSafePathIdentifier(value: string): boolean {
  return STRICT_IDENTIFIER_RE.test(value) && !value.includes('..');
}

export function canonicalizeXStockSymbol(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !isSafePathIdentifier(trimmed)) return null;
  if (XSTOCK_SUFFIX_RE.test(trimmed)) {
    return `${trimmed.slice(0, -1).toUpperCase()}x`;
  }
  return trimmed;
}

export type DiaAssetGroup = 'stocks' | 'etfs';

export const CORE_DIA_ASSET_GROUPS: Readonly<Record<string, DiaAssetGroup>> =
  Object.freeze({
    NVDA: 'stocks',
    TSLA: 'stocks',
    AAPL: 'stocks',
    SPY: 'etfs',
    QQQ: 'etfs',
    META: 'stocks',
    AMZN: 'stocks',
    MSFT: 'stocks',
    GOOGL: 'stocks',
    COIN: 'stocks',
    MSTR: 'stocks',
    CRCL: 'stocks',
  });

const NY_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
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

export type EquityReferenceStatus =
  | 'FRESH'
  | 'UNVERIFIED_AGE'
  | 'STALE'
  | 'UNAVAILABLE'
  | 'NOT_APPLICABLE';

export type EquityUnavailableReason =
  | 'NO_FEED'
  | 'MARKET_CLOSED'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'TIMEOUT_OR_NETWORK'
  | 'EMPTY_PRICE'
  | 'INVALID_PRICE'
  | 'HALT_STATUS_UNVERIFIED'
  | 'NON_USD_UNDERLYING';

export interface RateLimitBreaker {
  blockedUntilMs: number;
}

export interface DiaQuotationSnapshot {
  readonly symbol: string;
  readonly price1e8: bigint;
  readonly publishedAtUnixSec: number;
  readonly staleFlag: boolean;
  readonly sourceUrl: string;
}

export interface XStockAssetSnapshot {
  readonly marketSession: EquityMarketSession;
  readonly xstockTradingOpen: boolean;
  readonly isTradingHalted: boolean;
  readonly hasAuthoritativeSession: boolean;
  readonly tradingHoursMode: string | null;
  readonly tradingCurrency: string | null;
  readonly underlyingSymbol: string | null;
  readonly underlyingCurrency: string | null;
  readonly underlyingCountry: string | null;
  readonly nextChangeAtUnixSec: number | null;
  readonly capturedAtUnixSec: number;
  readonly sourceUrl: string;
}

export interface XStockSystemStatus {
  readonly isMarketTradingHalted: boolean;
  readonly isAtomicTradingHalted: boolean;
  readonly sourceUrl: string;
}

export interface XStockIssuerQuote {
  readonly price1e8: bigint;
  readonly sourceUrl: string;
}

export interface ResolvedScaledUiMultiplier {
  readonly activeMultiplier: string | null;
  readonly isTransitionPending: boolean;
  readonly effectiveTimestamp: number | null;
}

export interface EvaluatedXStockEquity
  extends Pick<
    SolanaGuardResponse['telemetry']['xstockPeg'],
    'dexPriceSource' | 'dexPriceUnavailableReason'
  > {
  readonly isXStock: boolean;
  readonly underlyingTicker: string | null;
  readonly referenceStatus: EquityReferenceStatus;
  readonly referenceSource: EquityReferenceSource | null;
  readonly dexPriceUsd: string | null;
  readonly rawDexPriceUsd: string | null;
  readonly referencePriceUsd: string | null;
  readonly spreadBps: number | null;
  readonly spreadLabel: 'COMPUTED' | null;
  readonly scaledUiMultiplier: string | null;
  readonly scaledUiMultiplierPending: boolean;
  readonly scaledUiEffectiveTimestamp: number | null;
  readonly referencePublishedAt: string | null;
  readonly referenceSourceUrl: string | null;
  readonly marketSession: EquityMarketSession | null;
  readonly xstockTradingOpen: boolean | null;
  readonly isTradingHalted: boolean;
  readonly marketSessionSourceUrl: string | null;
  readonly ageSeconds: number | null;
  readonly unavailableReason: EquityUnavailableReason | null;
  readonly unavailableHttpStatus: number | null;
}

export interface XStockEquityClientOptions {
  readonly diaLuminaEnabled?: boolean | undefined;
  readonly xstocksIssuerQuoteFallback?: boolean | undefined;
  readonly xstockSymbol?: string | null | undefined;
  readonly timeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly nowUnixSeconds?: number | undefined;
  readonly scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null | undefined;
  readonly diaCatalogCache?:
    | SwrCache<ReadonlyMap<string, DiaAssetGroup>>
    | undefined;
  readonly diaQuoteCache?: SwrCache<DiaQuotationSnapshot | null> | undefined;
  readonly xstockAssetCache?: SwrCache<XStockAssetSnapshot> | undefined;
  readonly xstockStatusCache?: SwrCache<XStockSystemStatus> | undefined;
  readonly xstockPriceCache?: SwrCache<XStockIssuerQuote | null> | undefined;
  readonly diaBreaker?: RateLimitBreaker | undefined;
  readonly xstocksBreaker?: RateLimitBreaker | undefined;
}

const diaAssetEntrySchema = z
  .object({
    Group: z.string(),
    Symbol: z.string(),
    Quote: z.string().optional(),
  })
  .passthrough();

const diaQuotationSchema = z
  .object({
    Symbol: z.string().optional(),
    Price: z.union([z.number(), z.string()]),
    Time: z.string().min(1),
    Quote: z.string().optional(),
    Stale: z.boolean().optional(),
  })
  .passthrough();

const xstockAssetApiSchema = z
  .object({
    underlyingSymbol: z.string().nullable().optional(),
    isTradingHalted: z.boolean().optional(),
    underlying: z
      .object({
        currency: z.string().nullable().optional(),
        exchange: z
          .object({
            country: z.string().nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    trading: z
      .object({
        currency: z.string().nullable().optional(),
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
      .nullable()
      .optional(),
  })
  .passthrough();

const xstockSystemStatusSchema = z
  .object({
    symbol: z.string().optional(),
    isMarketTradingHalted: z.boolean().optional(),
    isAtomicTradingHalted: z.boolean().optional(),
  })
  .passthrough();

const xstockPriceDataSchema = z
  .object({
    quote: z.union([z.number(), z.string()]).nullable().optional(),
  })
  .passthrough();

const equitySnapshotEnvelopeSchema = z
  .object({
    diaQuote: z.unknown().optional(),
    xstocksAsset: z.unknown().optional(),
    xstocksSystemStatus: z.unknown().optional(),
    xstocksPriceData: z.unknown().optional(),
  })
  .passthrough();

const sharedDiaCatalogCache = new SwrCache<ReadonlyMap<string, DiaAssetGroup>>({
  maxEntries: 8,
});
const sharedDiaQuoteCache = new SwrCache<DiaQuotationSnapshot | null>({
  maxEntries: 128,
});
const sharedXStockAssetCache = new SwrCache<XStockAssetSnapshot>({
  maxEntries: 128,
});
const sharedXStockStatusCache = new SwrCache<XStockSystemStatus>({
  maxEntries: 128,
});
const sharedXStockPriceCache = new SwrCache<XStockIssuerQuote | null>({
  maxEntries: 128,
});
const sharedDiaBreaker: RateLimitBreaker = { blockedUntilMs: 0 };
const sharedXStocksBreaker: RateLimitBreaker = { blockedUntilMs: 0 };

interface HttpJsonResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly headers: Headers | null;
  readonly errorKind: 'ok' | 'http_error' | 'timeout_or_network';
}

interface FetchFailure {
  readonly reason: EquityUnavailableReason;
  readonly httpStatus: number | null;
}

class EquityFetchError extends Error {
  readonly reason: EquityUnavailableReason;
  readonly httpStatus: number | null;

  constructor(
    message: string,
    reason: EquityUnavailableReason,
    httpStatus: number | null,
  ) {
    super(message);
    this.name = 'EquityFetchError';
    this.reason = reason;
    this.httpStatus = httpStatus;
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
    hasEffectiveTs && nowUnixSeconds >= effectiveTs
      ? config.newMultiplier
      : config.multiplier;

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

interface NyDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: string;
  readonly hhmm: number;
}

function extractNyDateParts(nowUnixSeconds: number): NyDateParts {
  const parts = NY_PARTS_FORMATTER.formatToParts(
    new Date(nowUnixSeconds * 1000),
  );
  const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = Number.parseInt(lookup('year'), 10);
  const month = Number.parseInt(lookup('month'), 10);
  const day = Number.parseInt(lookup('day'), 10);
  const rawHour = lookup('hour');
  const hourNum = rawHour === '24' ? 0 : Number.parseInt(rawHour, 10);
  const minuteNum = Number.parseInt(lookup('minute'), 10);
  return {
    year: Number.isFinite(year) ? year : 1970,
    month: Number.isFinite(month) ? month : 1,
    day: Number.isFinite(day) ? day : 1,
    weekday: lookup('weekday'),
    hhmm:
      (Number.isFinite(hourNum) ? hourNum : 0) * 100 +
      (Number.isFinite(minuteNum) ? minuteNum : 0),
  };
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function observedFixedHoliday(
  year: number,
  month: number,
  day: number,
): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  const dow = date.getUTCDay();
  if (dow === 6) {
    date.setUTCDate(date.getUTCDate() - 1);
  } else if (dow === 0) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return formatYmd(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
  );
}

function nthWeekdayOfMonth(
  year: number,
  month: number,
  targetDow: number,
  nth: number,
): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (targetDow - firstDow + 7) % 7;
  return formatYmd(year, month, 1 + offset + (nth - 1) * 7);
}

function lastMondayOfMay(year: number): string {
  const lastDay = new Date(Date.UTC(year, 4, 31));
  const back = (lastDay.getUTCDay() - 1 + 7) % 7;
  lastDay.setUTCDate(lastDay.getUTCDate() - back);
  return formatYmd(year, 5, lastDay.getUTCDate());
}

/** Meeus/Jones/Butcher Gregorian Easter Sunday calculation -> Good Friday (-2 days). */
function computeGoodFridayYmd(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  const goodFriday = new Date(Date.UTC(year, month - 1, day - 2));
  return formatYmd(
    goodFriday.getUTCFullYear(),
    goodFriday.getUTCMonth() + 1,
    goodFriday.getUTCDate(),
  );
}

const holidayCache = new Map<number, ReadonlySet<string>>();

function getNyseHolidays(year: number): ReadonlySet<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const holidays = new Set<string>([
    observedFixedHoliday(year, 1, 1),
    nthWeekdayOfMonth(year, 1, 1, 3), // MLK Day
    nthWeekdayOfMonth(year, 2, 1, 3), // Presidents' Day
    computeGoodFridayYmd(year),
    lastMondayOfMay(year),
    observedFixedHoliday(year, 6, 19), // Juneteenth
    observedFixedHoliday(year, 7, 4), // Independence Day
    nthWeekdayOfMonth(year, 9, 1, 1), // Labor Day
    nthWeekdayOfMonth(year, 11, 4, 4), // Thanksgiving
    observedFixedHoliday(year, 12, 25), // Christmas
  ]);
  // If next year's Jan 1 falls on Saturday, Dec 31 of `year` is observed.
  if (new Date(Date.UTC(year + 1, 0, 1)).getUTCDay() === 6) {
    holidays.add(formatYmd(year, 12, 31));
  }
  holidayCache.set(year, holidays);
  return holidays;
}

function isNyseHoliday(year: number, month: number, day: number): boolean {
  return getNyseHolidays(year).has(formatYmd(year, month, day));
}

function isNextDayNyseHoliday(parts: NyDateParts): boolean {
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return isNyseHoliday(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
  );
}

export function deriveUsEquityCalendarSession(nowUnixSeconds: number): {
  readonly marketSession: EquityMarketSession;
  readonly xstockTradingOpen: boolean;
} {
  const parts = extractNyDateParts(nowUnixSeconds);
  const { weekday, hhmm } = parts;

  if (weekday === 'Sat') {
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }
  if (isNyseHoliday(parts.year, parts.month, parts.day)) {
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }
  if (weekday === 'Sun') {
    if (hhmm >= 2000 && !isNextDayNyseHoliday(parts)) {
      return { marketSession: 'OVERNIGHT', xstockTradingOpen: true };
    }
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }
  if (weekday === 'Fri' && hhmm >= 2000) {
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }
  if (hhmm >= 2000 && isNextDayNyseHoliday(parts)) {
    return { marketSession: 'CLOSED', xstockTradingOpen: false };
  }
  if (hhmm >= 930 && hhmm < 1600) {
    return { marketSession: 'REGULAR', xstockTradingOpen: true };
  }
  if ((hhmm >= 400 && hhmm < 930) || (hhmm >= 1600 && hhmm < 2000)) {
    return { marketSession: 'EXTENDED', xstockTradingOpen: true };
  }
  return { marketSession: 'OVERNIGHT', xstockTradingOpen: true };
}

function clampBackoffMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_429_BACKOFF_MS;
  return Math.max(MIN_429_BACKOFF_MS, Math.min(MAX_429_BACKOFF_MS, ms));
}

export function parseRetryAfterMs(
  headers: Headers | null,
  nowMs: number,
): number {
  if (!headers) return DEFAULT_429_BACKOFF_MS;
  const retryAfter = headers.get('retry-after')?.trim();
  if (retryAfter) {
    if (/^\d+(?:\.\d+)?$/.test(retryAfter)) {
      return clampBackoffMs(Math.ceil(Number(retryAfter) * 1000));
    }
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      return clampBackoffMs(parsedDate - nowMs);
    }
  }
  const reset = headers.get('x-ratelimit-reset')?.trim();
  if (reset) {
    if (/^\d+$/.test(reset)) {
      const asNum = Number(reset);
      const targetMs = asNum > 1e12 ? asNum : asNum * 1000;
      if (targetMs > nowMs) {
        return clampBackoffMs(targetMs - nowMs);
      }
    } else {
      const parsedDate = Date.parse(reset);
      if (Number.isFinite(parsedDate) && parsedDate > nowMs) {
        return clampBackoffMs(parsedDate - nowMs);
      }
    }
  }
  return DEFAULT_429_BACKOFF_MS;
}

function isBreakerOpen(breaker: RateLimitBreaker, nowMs: number): boolean {
  return breaker.blockedUntilMs > nowMs;
}

function tripBreaker(
  provider: 'dia-lumina' | 'xstocks-issuer',
  breaker: RateLimitBreaker,
  headers: Headers | null,
  nowMs: number,
): void {
  const backoffMs = parseRetryAfterMs(headers, nowMs);
  breaker.blockedUntilMs = Math.max(breaker.blockedUntilMs, nowMs + backoffMs);
  console.warn(
    JSON.stringify({
      level: 'warn',
      event: 'equity_reference_rate_limited',
      provider,
      backoffMs,
    }),
  );
}

function remainingTimeoutMs(deadlineMs: number): number {
  return Math.max(0, deadlineMs - Date.now());
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const rawLength = response.headers.get('content-length')?.trim();
  if (rawLength && /^\d+$/.test(rawLength)) {
    const declaredBytes = Number(rawLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } finally {
      reader.releaseLock();
    }
  }
  const text = await response.text();
  return Buffer.byteLength(text, 'utf8') > maxBytes ? null : text;
}

async function raceWithDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  if (timeoutMs <= 0) {
    void promise.catch(() => {});
    throw new EquityFetchError(
      'Equity reference deadline exceeded',
      'TIMEOUT_OR_NETWORK',
      null,
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void promise.catch(() => {});
      reject(
        new EquityFetchError(
          'Equity reference deadline exceeded',
          'TIMEOUT_OR_NETWORK',
          null,
        ),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
): Promise<HttpJsonResult> {
  if (timeoutMs <= 0) {
    return {
      ok: false,
      status: 0,
      body: null,
      headers: null,
      errorKind: 'timeout_or_network',
    };
  }
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await readBoundedText(response, MAX_EQUITY_RESPONSE_BYTES);
    if (text === null) {
      return {
        ok: false,
        status: response.status,
        body: null,
        headers: response.headers,
        errorKind: 'http_error',
      };
    }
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
      headers: response.headers,
      errorKind: response.ok ? 'ok' : 'http_error',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      body: null,
      headers: null,
      errorKind: 'timeout_or_network',
    };
  }
}

function classifyHttpFailure(res: HttpJsonResult): FetchFailure {
  if (res.errorKind === 'timeout_or_network') {
    return { reason: 'TIMEOUT_OR_NETWORK', httpStatus: null };
  }
  if (res.status === 429) {
    return { reason: 'RATE_LIMITED', httpStatus: 429 };
  }
  if (res.status === 404) {
    return { reason: 'NO_FEED', httpStatus: 404 };
  }
  if (res.status >= 400) {
    return { reason: 'HTTP_ERROR', httpStatus: res.status };
  }
  return { reason: 'EMPTY_PRICE', httpStatus: null };
}

function parseDiaCatalog(body: unknown): Map<string, DiaAssetGroup> | null {
  if (!Array.isArray(body)) return null;
  const map = new Map<string, DiaAssetGroup>();
  for (const item of body) {
    const parsed = diaAssetEntrySchema.safeParse(item);
    if (!parsed.success) continue;
    const group = parsed.data.Group.toLowerCase();
    if (group !== 'stocks' && group !== 'etfs') continue;
    if ((parsed.data.Quote ?? 'USD').toUpperCase() !== 'USD') continue;
    const symbol = parsed.data.Symbol.trim().toUpperCase();
    if (symbol.length > 0 && !map.has(symbol)) {
      map.set(symbol, group);
    }
  }
  return map;
}

function parseDiaQuotation(
  body: unknown,
  fallbackSourceUrl: string,
): DiaQuotationSnapshot | null {
  const parsed = diaQuotationSchema.safeParse(body);
  if (!parsed.success) return null;
  if ((parsed.data.Quote ?? 'USD').toUpperCase() !== 'USD') return null;
  const price1e8 = parseDecimalToFixed1e8(parsed.data.Price);
  if (price1e8 === null || price1e8 <= 0n) return null;
  const publishedMs = Date.parse(parsed.data.Time);
  if (!Number.isFinite(publishedMs)) return null;
  return {
    symbol: (parsed.data.Symbol ?? '').trim().toUpperCase(),
    price1e8,
    publishedAtUnixSec: Math.floor(publishedMs / 1000),
    staleFlag: parsed.data.Stale === true,
    sourceUrl: fallbackSourceUrl,
  };
}

function parseTradingPeriod(
  period: 'market' | 'extended' | 'overnight' | 'closed' | null | undefined,
): EquityMarketSession | null {
  switch (period) {
    case 'market':
      return 'REGULAR';
    case 'extended':
      return 'EXTENDED';
    case 'overnight':
      return 'OVERNIGHT';
    case 'closed':
      return 'CLOSED';
    default:
      return null;
  }
}

function parseXStockAssetSnapshot(
  body: unknown,
  sourceUrl: string,
  capturedAtUnixSec: number,
): XStockAssetSnapshot | null {
  const parsed = xstockAssetApiSchema.safeParse(body);
  if (!parsed.success) return null;
  const { data } = parsed;
  const hasTrading = data.trading !== undefined && data.trading !== null;
  const hasUnderlying =
    data.underlying !== undefined && data.underlying !== null;
  const hasUnderlyingSymbol =
    data.underlyingSymbol !== undefined && data.underlyingSymbol !== null;
  if (
    !hasTrading &&
    !hasUnderlying &&
    !hasUnderlyingSymbol &&
    data.isTradingHalted === undefined
  ) {
    return null;
  }
  const trading = data.trading;
  const isTradingHalted =
    data.isTradingHalted === true || trading?.isTradingHalted === true;
  const mappedPeriod = parseTradingPeriod(trading?.currentPeriod);
  const hasAuthoritativeSession = mappedPeriod !== null;
  const marketSession: EquityMarketSession =
    isTradingHalted || mappedPeriod === null ? 'CLOSED' : mappedPeriod;
  const xstockTradingOpen =
    isTradingHalted || !hasAuthoritativeSession
      ? false
      : (trading?.openNow ?? marketSession !== 'CLOSED');
  const nextMs = trading?.nextChangeAt
    ? Date.parse(trading.nextChangeAt)
    : Number.NaN;
  return {
    marketSession,
    xstockTradingOpen,
    isTradingHalted,
    hasAuthoritativeSession,
    tradingHoursMode: trading?.tradingHoursMode ?? null,
    tradingCurrency: trading?.currency?.trim().toUpperCase() ?? null,
    underlyingSymbol: data.underlyingSymbol?.trim().toUpperCase() || null,
    underlyingCurrency: data.underlying?.currency?.trim().toUpperCase() ?? null,
    underlyingCountry:
      data.underlying?.exchange?.country?.trim().toUpperCase() ?? null,
    nextChangeAtUnixSec: Number.isFinite(nextMs)
      ? Math.floor(nextMs / 1000)
      : null,
    capturedAtUnixSec,
    sourceUrl,
  };
}

function parseXStockSystemStatus(
  body: unknown,
  sourceUrl: string,
): XStockSystemStatus | null {
  const parsed = xstockSystemStatusSchema.safeParse(body);
  if (!parsed.success) return null;
  return {
    isMarketTradingHalted: parsed.data.isMarketTradingHalted === true,
    isAtomicTradingHalted: parsed.data.isAtomicTradingHalted === true,
    sourceUrl,
  };
}

function parseXStockPriceData(
  body: unknown,
  sourceUrl: string,
): XStockIssuerQuote | null {
  const parsed = xstockPriceDataSchema.safeParse(body);
  if (!parsed.success) return null;
  const price1e8 = parseDecimalToFixed1e8(parsed.data.quote);
  if (price1e8 === null || price1e8 <= 0n) return null;
  return { price1e8, sourceUrl };
}

function getCachedDiaQuote(params: {
  readonly normalizedTicker: string;
  readonly catalogCache: SwrCache<ReadonlyMap<string, DiaAssetGroup>>;
  readonly quoteCache: SwrCache<DiaQuotationSnapshot | null>;
}): DiaQuotationSnapshot | null {
  const group =
    params.catalogCache.get('dia:v2:assets')?.get(params.normalizedTicker) ??
    CORE_DIA_ASSET_GROUPS[params.normalizedTicker] ??
    null;
  if (!group) return null;
  const cacheKey = `dia:v2:quote:${group}:${params.normalizedTicker}`;
  return params.quoteCache.get(cacheKey) ?? null;
}

function handleOpenDiaBreaker(params: {
  readonly normalizedTicker: string;
  readonly catalogCache: SwrCache<ReadonlyMap<string, DiaAssetGroup>>;
  readonly quoteCache: SwrCache<DiaQuotationSnapshot | null>;
}): DiaQuoteOutcome {
  const cachedQuote = getCachedDiaQuote(params);
  if (cachedQuote) {
    return { quote: cachedQuote, failure: null };
  }
  return {
    quote: null,
    failure: { reason: 'RATE_LIMITED', httpStatus: 429 },
  };
}

async function resolveDiaAssetGroup(params: {
  readonly ticker: string;
  readonly upstreamTimeoutMs: number;
  readonly callerDeadlineMs: number;
  readonly catalogCache: SwrCache<ReadonlyMap<string, DiaAssetGroup>>;
  readonly breaker: RateLimitBreaker;
  readonly nowMsFn: () => number;
}): Promise<{
  readonly group: DiaAssetGroup | null;
  readonly failure: FetchFailure | null;
}> {
  const normalized = params.ticker.trim().toUpperCase();
  if (!isSafePathIdentifier(normalized)) {
    return { group: null, failure: { reason: 'NO_FEED', httpStatus: null } };
  }
  const cacheKey = 'dia:v2:assets';
  try {
    const result = await raceWithDeadline(
      params.catalogCache.getOrLoad(
        cacheKey,
        async () => {
          const res = await fetchJsonWithTimeout(
            `${DIA_LUMINA_BASE_URL}/assets`,
            params.upstreamTimeoutMs,
          );
          if (res.status === 429) {
            tripBreaker(
              'dia-lumina',
              params.breaker,
              res.headers,
              params.nowMsFn(),
            );
            throw new EquityFetchError(
              'DIA catalog rate limited',
              'RATE_LIMITED',
              429,
            );
          }
          if (!res.ok) {
            const fail = classifyHttpFailure(res);
            throw new EquityFetchError(
              'DIA catalog unavailable',
              fail.reason,
              fail.httpStatus,
            );
          }
          const catalog = parseDiaCatalog(res.body);
          if (!catalog || catalog.size === 0) {
            throw new EquityFetchError(
              'DIA catalog invalid',
              'HTTP_ERROR',
              res.status,
            );
          }
          return catalog;
        },
        { ttlMs: DIA_CATALOG_TTL_MS, swrMs: DIA_CATALOG_SWR_MS },
      ),
      remainingTimeoutMs(params.callerDeadlineMs),
    );
    const group = result.value.get(normalized) ?? null;
    return {
      group,
      failure: group ? null : { reason: 'NO_FEED', httpStatus: null },
    };
  } catch (error) {
    if (
      (error instanceof EquityFetchError && error.reason === 'RATE_LIMITED') ||
      isBreakerOpen(params.breaker, params.nowMsFn())
    ) {
      return {
        group: null,
        failure: { reason: 'RATE_LIMITED', httpStatus: 429 },
      };
    }
    const fallbackGroup = CORE_DIA_ASSET_GROUPS[normalized] ?? null;
    if (fallbackGroup) {
      return { group: fallbackGroup, failure: null };
    }
    const fetchErr = error instanceof EquityFetchError ? error : null;
    return {
      group: null,
      failure: {
        reason: fetchErr?.reason ?? 'TIMEOUT_OR_NETWORK',
        httpStatus: fetchErr?.httpStatus ?? null,
      },
    };
  }
}

interface DiaQuoteOutcome {
  readonly quote: DiaQuotationSnapshot | null;
  readonly failure: FetchFailure | null;
}

async function fetchDiaQuotation(params: {
  readonly ticker: string;
  readonly upstreamTimeoutMs: number;
  readonly callerDeadlineMs: number;
  readonly catalogCache: SwrCache<ReadonlyMap<string, DiaAssetGroup>>;
  readonly quoteCache: SwrCache<DiaQuotationSnapshot | null>;
  readonly breaker: RateLimitBreaker;
  readonly nowMsFn: () => number;
}): Promise<DiaQuoteOutcome> {
  const normalized = params.ticker.trim().toUpperCase();
  if (!isSafePathIdentifier(normalized)) {
    return { quote: null, failure: { reason: 'NO_FEED', httpStatus: null } };
  }
  if (isBreakerOpen(params.breaker, params.nowMsFn())) {
    return handleOpenDiaBreaker({
      normalizedTicker: normalized,
      catalogCache: params.catalogCache,
      quoteCache: params.quoteCache,
    });
  }

  const groupResult = await resolveDiaAssetGroup({
    ticker: normalized,
    upstreamTimeoutMs: params.upstreamTimeoutMs,
    callerDeadlineMs: params.callerDeadlineMs,
    catalogCache: params.catalogCache,
    breaker: params.breaker,
    nowMsFn: params.nowMsFn,
  });
  if (!groupResult.group) {
    return {
      quote: null,
      failure: groupResult.failure ?? { reason: 'NO_FEED', httpStatus: null },
    };
  }

  if (isBreakerOpen(params.breaker, params.nowMsFn())) {
    return handleOpenDiaBreaker({
      normalizedTicker: normalized,
      catalogCache: params.catalogCache,
      quoteCache: params.quoteCache,
    });
  }

  const group = groupResult.group;
  const sourceUrl = `${DIA_LUMINA_BASE_URL}/quotation/${group}/${encodeURIComponent(normalized)}`;
  const cacheKey = `dia:v2:quote:${group}:${normalized}`;

  try {
    const result = await raceWithDeadline(
      params.quoteCache.getOrLoad(
        cacheKey,
        async () => {
          const res = await fetchJsonWithTimeout(
            sourceUrl,
            params.upstreamTimeoutMs,
          );
          if (res.status === 429) {
            tripBreaker(
              'dia-lumina',
              params.breaker,
              res.headers,
              params.nowMsFn(),
            );
            throw new EquityFetchError(
              'DIA quote rate limited',
              'RATE_LIMITED',
              429,
            );
          }
          if (res.status === 404) {
            throw new EquityFetchError('DIA quote not found', 'NO_FEED', 404);
          }
          if (!res.ok) {
            const fail = classifyHttpFailure(res);
            throw new EquityFetchError(
              'DIA quote failed',
              fail.reason,
              fail.httpStatus,
            );
          }
          const parsed = parseDiaQuotation(res.body, sourceUrl);
          if (!parsed) {
            throw new EquityFetchError(
              'DIA quote invalid',
              'INVALID_PRICE',
              null,
            );
          }
          return parsed;
        },
        {
          ttlMs: DIA_QUOTE_TTL_MS,
          swrMs: DIA_QUOTE_SWR_MS,
          shouldCache: (val) => val !== null,
        },
      ),
      remainingTimeoutMs(params.callerDeadlineMs),
    );
    return { quote: result.value, failure: null };
  } catch (error) {
    const fetchErr = error instanceof EquityFetchError ? error : null;
    return {
      quote: null,
      failure: {
        reason: fetchErr?.reason ?? 'TIMEOUT_OR_NETWORK',
        httpStatus: fetchErr?.httpStatus ?? null,
      },
    };
  }
}

async function fetchXStockAssetInfo(params: {
  readonly symbol: string;
  readonly nowUnixSeconds: number;
  readonly upstreamTimeoutMs: number;
  readonly callerDeadlineMs: number;
  readonly cache: SwrCache<XStockAssetSnapshot>;
  readonly breaker: RateLimitBreaker;
  readonly nowMsFn: () => number;
}): Promise<XStockAssetSnapshot | null> {
  const canonicalSymbol = canonicalizeXStockSymbol(params.symbol);
  if (!canonicalSymbol) return null;
  const cacheKey = `xstocks:asset:${canonicalSymbol.toUpperCase()}`;
  const cached = params.cache.get(cacheKey);
  if (
    cached !== undefined &&
    cached.nextChangeAtUnixSec !== null &&
    cached.capturedAtUnixSec < cached.nextChangeAtUnixSec &&
    params.nowUnixSeconds >= cached.nextChangeAtUnixSec
  ) {
    params.cache.delete(cacheKey);
  }
  if (isBreakerOpen(params.breaker, params.nowMsFn())) return null;
  const sourceUrl = `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(canonicalSymbol)}`;
  try {
    const result = await raceWithDeadline(
      params.cache.getOrLoad(
        cacheKey,
        async () => {
          const res = await fetchJsonWithTimeout(
            sourceUrl,
            params.upstreamTimeoutMs,
          );
          if (res.status === 429) {
            tripBreaker(
              'xstocks-issuer',
              params.breaker,
              res.headers,
              params.nowMsFn(),
            );
            throw new EquityFetchError(
              'xStocks asset 429',
              'RATE_LIMITED',
              429,
            );
          }
          if (!res.ok) {
            const fail = classifyHttpFailure(res);
            throw new EquityFetchError(
              'xStocks asset failed',
              fail.reason,
              fail.httpStatus,
            );
          }
          const parsed = parseXStockAssetSnapshot(
            res.body,
            sourceUrl,
            params.nowUnixSeconds,
          );
          if (!parsed) {
            throw new EquityFetchError(
              'xStocks asset invalid',
              'HTTP_ERROR',
              res.status,
            );
          }
          return parsed;
        },
        { ttlMs: XSTOCK_ASSET_TTL_MS, swrMs: XSTOCK_ASSET_SWR_MS },
      ),
      remainingTimeoutMs(params.callerDeadlineMs),
    );
    return result.value;
  } catch {
    return null;
  }
}

async function fetchXStockSystemStatus(params: {
  readonly symbol: string;
  readonly upstreamTimeoutMs: number;
  readonly callerDeadlineMs: number;
  readonly cache: SwrCache<XStockSystemStatus>;
  readonly breaker: RateLimitBreaker;
  readonly nowMsFn: () => number;
}): Promise<XStockSystemStatus | null> {
  const canonicalSymbol = canonicalizeXStockSymbol(params.symbol);
  if (!canonicalSymbol) return null;
  if (isBreakerOpen(params.breaker, params.nowMsFn())) return null;
  const cacheKey = `xstocks:status:${canonicalSymbol.toUpperCase()}`;
  const sourceUrl = `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/${encodeURIComponent(canonicalSymbol)}`;
  try {
    const result = await raceWithDeadline(
      params.cache.getOrLoad(
        cacheKey,
        async () => {
          const res = await fetchJsonWithTimeout(
            sourceUrl,
            params.upstreamTimeoutMs,
          );
          if (res.status === 429) {
            tripBreaker(
              'xstocks-issuer',
              params.breaker,
              res.headers,
              params.nowMsFn(),
            );
            throw new EquityFetchError(
              'xStocks status 429',
              'RATE_LIMITED',
              429,
            );
          }
          if (!res.ok) {
            const fail = classifyHttpFailure(res);
            throw new EquityFetchError(
              'xStocks status failed',
              fail.reason,
              fail.httpStatus,
            );
          }
          const parsed = parseXStockSystemStatus(res.body, sourceUrl);
          if (!parsed) {
            throw new EquityFetchError(
              'xStocks status invalid',
              'HTTP_ERROR',
              res.status,
            );
          }
          return parsed;
        },
        { ttlMs: XSTOCK_STATUS_TTL_MS, swrMs: XSTOCK_STATUS_SWR_MS },
      ),
      remainingTimeoutMs(params.callerDeadlineMs),
    );
    return result.value;
  } catch {
    return null;
  }
}

interface IssuerPriceOutcome {
  readonly quote: XStockIssuerQuote | null;
  readonly failure: FetchFailure | null;
}

async function fetchXStockPriceData(params: {
  readonly symbol: string;
  readonly upstreamTimeoutMs: number;
  readonly callerDeadlineMs: number;
  readonly cache: SwrCache<XStockIssuerQuote | null>;
  readonly breaker: RateLimitBreaker;
  readonly nowMsFn: () => number;
}): Promise<IssuerPriceOutcome> {
  const canonicalSymbol = canonicalizeXStockSymbol(params.symbol);
  if (!canonicalSymbol) {
    return { quote: null, failure: { reason: 'NO_FEED', httpStatus: null } };
  }
  if (isBreakerOpen(params.breaker, params.nowMsFn())) {
    return {
      quote: null,
      failure: { reason: 'RATE_LIMITED', httpStatus: 429 },
    };
  }
  const cacheKey = `xstocks:price:${canonicalSymbol.toUpperCase()}`;
  const sourceUrl = `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(canonicalSymbol)}/price-data`;
  try {
    const result = await raceWithDeadline(
      params.cache.getOrLoad(
        cacheKey,
        async () => {
          const res = await fetchJsonWithTimeout(
            sourceUrl,
            params.upstreamTimeoutMs,
          );
          if (res.status === 429) {
            tripBreaker(
              'xstocks-issuer',
              params.breaker,
              res.headers,
              params.nowMsFn(),
            );
            throw new EquityFetchError(
              'xStocks price 429',
              'RATE_LIMITED',
              429,
            );
          }
          if (!res.ok) {
            const fail = classifyHttpFailure(res);
            throw new EquityFetchError(
              'xStocks price failed',
              fail.reason,
              fail.httpStatus,
            );
          }
          const parsed = parseXStockPriceData(res.body, sourceUrl);
          if (!parsed) {
            throw new EquityFetchError(
              'xStocks price empty',
              'EMPTY_PRICE',
              null,
            );
          }
          return parsed;
        },
        {
          ttlMs: XSTOCK_PRICE_TTL_MS,
          swrMs: XSTOCK_PRICE_SWR_MS,
          shouldCache: (val) => val !== null,
        },
      ),
      remainingTimeoutMs(params.callerDeadlineMs),
    );
    return { quote: result.value, failure: null };
  } catch (error) {
    const fetchErr = error instanceof EquityFetchError ? error : null;
    return {
      quote: null,
      failure: {
        reason: fetchErr?.reason ?? 'TIMEOUT_OR_NETWORK',
        httpStatus: fetchErr?.httpStatus ?? null,
      },
    };
  }
}

interface BuildResultBase {
  readonly underlyingTicker: string | null;
  readonly dexPriceUsd1e8: bigint | null;
  readonly scaledUi: ResolvedScaledUiMultiplier;
  readonly marketSession: EquityMarketSession | null;
  readonly xstockTradingOpen: boolean | null;
  readonly isTradingHalted: boolean;
  readonly marketSessionSourceUrl: string | null;
}

function buildNormalizedPrices(
  dexPriceUsd1e8: bigint | null,
  scaledUi: ResolvedScaledUiMultiplier,
): {
  readonly rawDexPriceUsd: string | null;
  readonly normalizedDex1e8: bigint | null;
  readonly dexPriceUsd: string | null;
} {
  if (dexPriceUsd1e8 === null || dexPriceUsd1e8 <= 0n) {
    return { rawDexPriceUsd: null, normalizedDex1e8: null, dexPriceUsd: null };
  }
  const normalizedDex1e8 = normalizeDexPricePerShare1e8(
    dexPriceUsd1e8,
    scaledUi.activeMultiplier,
  );
  if (normalizedDex1e8 === null) {
    return {
      rawDexPriceUsd: formatFixed1e8(dexPriceUsd1e8, 8),
      normalizedDex1e8: null,
      dexPriceUsd: null,
    };
  }
  return {
    rawDexPriceUsd: formatFixed1e8(dexPriceUsd1e8, 8),
    normalizedDex1e8,
    dexPriceUsd: formatFixed1e8(normalizedDex1e8, 8),
  };
}

function buildUnavailableEquity(
  base: BuildResultBase,
  referenceSourceUrl: string | null,
  reason: EquityUnavailableReason,
  httpStatus: number | null,
): EvaluatedXStockEquity {
  const prices = buildNormalizedPrices(base.dexPriceUsd1e8, base.scaledUi);
  return {
    isXStock: true,
    underlyingTicker: base.underlyingTicker,
    referenceStatus: 'UNAVAILABLE',
    referenceSource: null,
    dexPriceUsd: prices.dexPriceUsd,
    rawDexPriceUsd: prices.rawDexPriceUsd,
    referencePriceUsd: null,
    spreadBps: null,
    spreadLabel: null,
    scaledUiMultiplier: base.scaledUi.activeMultiplier,
    scaledUiMultiplierPending: base.scaledUi.isTransitionPending,
    scaledUiEffectiveTimestamp: base.scaledUi.effectiveTimestamp,
    referencePublishedAt: null,
    referenceSourceUrl,
    marketSession: base.marketSession,
    xstockTradingOpen: base.xstockTradingOpen,
    isTradingHalted: base.isTradingHalted,
    marketSessionSourceUrl: base.marketSessionSourceUrl,
    ageSeconds: null,
    unavailableReason: reason,
    unavailableHttpStatus: httpStatus,
  };
}

function buildDiaEquityResult(
  base: BuildResultBase,
  quote: DiaQuotationSnapshot,
  nowUnixSeconds: number,
): EvaluatedXStockEquity {
  const prices = buildNormalizedPrices(base.dexPriceUsd1e8, base.scaledUi);
  const ageSeconds = Math.max(
    0,
    Math.trunc(nowUnixSeconds - quote.publishedAtUnixSec),
  );
  const isStale =
    quote.staleFlag || ageSeconds > MAX_EQUITY_REFERENCE_AGE_SECONDS;
  const spreadBps =
    prices.normalizedDex1e8 !== null
      ? computeSignedSpreadBps(prices.normalizedDex1e8, quote.price1e8)
      : null;
  return {
    isXStock: true,
    underlyingTicker: base.underlyingTicker,
    referenceStatus: isStale ? 'STALE' : 'FRESH',
    referenceSource: 'DIA_LUMINA',
    dexPriceUsd: prices.dexPriceUsd,
    rawDexPriceUsd: prices.rawDexPriceUsd,
    referencePriceUsd: formatFixed1e8(quote.price1e8, 8),
    spreadBps,
    spreadLabel: spreadBps !== null ? 'COMPUTED' : null,
    scaledUiMultiplier: base.scaledUi.activeMultiplier,
    scaledUiMultiplierPending: base.scaledUi.isTransitionPending,
    scaledUiEffectiveTimestamp: base.scaledUi.effectiveTimestamp,
    referencePublishedAt: new Date(
      quote.publishedAtUnixSec * 1000,
    ).toISOString(),
    referenceSourceUrl: quote.sourceUrl,
    marketSession: base.marketSession,
    xstockTradingOpen: base.xstockTradingOpen,
    isTradingHalted: base.isTradingHalted,
    marketSessionSourceUrl: base.marketSessionSourceUrl,
    ageSeconds,
    unavailableReason: null,
    unavailableHttpStatus: null,
  };
}

function buildIssuerEquityResult(
  base: BuildResultBase,
  quote: XStockIssuerQuote,
): EvaluatedXStockEquity {
  const prices = buildNormalizedPrices(base.dexPriceUsd1e8, base.scaledUi);
  const spreadBps =
    prices.normalizedDex1e8 !== null
      ? computeSignedSpreadBps(prices.normalizedDex1e8, quote.price1e8)
      : null;
  return {
    isXStock: true,
    underlyingTicker: base.underlyingTicker,
    referenceStatus: 'UNVERIFIED_AGE',
    referenceSource: 'XSTOCKS_ISSUER',
    dexPriceUsd: prices.dexPriceUsd,
    rawDexPriceUsd: prices.rawDexPriceUsd,
    referencePriceUsd: formatFixed1e8(quote.price1e8, 8),
    spreadBps,
    spreadLabel: spreadBps !== null ? 'COMPUTED' : null,
    scaledUiMultiplier: base.scaledUi.activeMultiplier,
    scaledUiMultiplierPending: base.scaledUi.isTransitionPending,
    scaledUiEffectiveTimestamp: base.scaledUi.effectiveTimestamp,
    referencePublishedAt: null,
    referenceSourceUrl: quote.sourceUrl,
    marketSession: base.marketSession,
    xstockTradingOpen: base.xstockTradingOpen,
    isTradingHalted: base.isTradingHalted,
    marketSessionSourceUrl: base.marketSessionSourceUrl,
    ageSeconds: null,
    unavailableReason: null,
    unavailableHttpStatus: null,
  };
}

function buildNotApplicableEquity(
  scaledUi: ResolvedScaledUiMultiplier,
): EvaluatedXStockEquity {
  return {
    isXStock: false,
    underlyingTicker: null,
    referenceStatus: 'NOT_APPLICABLE',
    referenceSource: null,
    dexPriceUsd: null,
    rawDexPriceUsd: null,
    referencePriceUsd: null,
    spreadBps: null,
    spreadLabel: null,
    scaledUiMultiplier: scaledUi.activeMultiplier,
    scaledUiMultiplierPending: false,
    scaledUiEffectiveTimestamp: scaledUi.effectiveTimestamp,
    referencePublishedAt: null,
    referenceSourceUrl: null,
    marketSession: null,
    xstockTradingOpen: null,
    isTradingHalted: false,
    marketSessionSourceUrl: null,
    ageSeconds: null,
    unavailableReason: null,
    unavailableHttpStatus: null,
  };
}

function resolveAuthoritativeSession(
  asset: XStockAssetSnapshot | null,
  status: XStockSystemStatus | null,
  nowUnixSeconds: number,
  fallbackSessionUrl: string,
): {
  readonly marketSession: EquityMarketSession;
  readonly xstockTradingOpen: boolean;
  readonly isTradingHalted: boolean;
  readonly marketSessionSourceUrl: string;
} {
  const statusHalted =
    status?.isMarketTradingHalted === true ||
    status?.isAtomicTradingHalted === true;
  if (asset?.isTradingHalted || statusHalted) {
    return {
      marketSession: 'CLOSED',
      xstockTradingOpen: false,
      isTradingHalted: true,
      marketSessionSourceUrl: statusHalted
        ? (status?.sourceUrl ?? asset?.sourceUrl ?? fallbackSessionUrl)
        : (asset?.sourceUrl ?? fallbackSessionUrl),
    };
  }
  if (asset) {
    return {
      marketSession: asset.marketSession,
      xstockTradingOpen: asset.xstockTradingOpen,
      isTradingHalted: false,
      marketSessionSourceUrl: asset.sourceUrl,
    };
  }
  const calendar = deriveUsEquityCalendarSession(nowUnixSeconds);
  return {
    marketSession: calendar.marketSession,
    xstockTradingOpen: calendar.xstockTradingOpen,
    isTradingHalted: false,
    marketSessionSourceUrl: fallbackSessionUrl,
  };
}

function isNonUsdUnderlying(asset: XStockAssetSnapshot | null): boolean {
  if (!asset) return false;
  if (asset.underlyingCurrency !== null && asset.underlyingCurrency !== 'USD') {
    return true;
  }
  return asset.tradingCurrency !== null && asset.tradingCurrency !== 'USD';
}

function isVerifiedUnhalted(
  asset: XStockAssetSnapshot | null,
  status: XStockSystemStatus | null,
): boolean {
  if (asset === null || status === null) return false;
  if (status.isMarketTradingHalted || status.isAtomicTradingHalted) {
    return false;
  }
  return (
    !asset.isTradingHalted &&
    asset.hasAuthoritativeSession &&
    asset.marketSession !== 'CLOSED'
  );
}

function reconcileRegularSession(params: {
  readonly base: BuildResultBase;
  readonly asset: XStockAssetSnapshot | null;
  readonly status: XStockSystemStatus | null;
  readonly diaOutcome: DiaQuoteOutcome | null;
  readonly issuerOutcome: IssuerPriceOutcome | null;
  readonly nowUnixSeconds: number;
  readonly issuerFallbackEnabled: boolean;
  readonly defaultSourceUrl: string;
}): EvaluatedXStockEquity {
  const { base, asset, status, diaOutcome, issuerOutcome } = params;
  const usableDiaQuote = isUsUnderlyingExchange(asset)
    ? (diaOutcome?.quote ?? null)
    : null;
  if (
    usableDiaQuote &&
    isDiaQuoteFresh(usableDiaQuote, params.nowUnixSeconds)
  ) {
    return buildDiaEquityResult(base, usableDiaQuote, params.nowUnixSeconds);
  }
  if (
    params.issuerFallbackEnabled &&
    isVerifiedUnhalted(asset, status) &&
    issuerOutcome?.quote
  ) {
    return buildIssuerEquityResult(base, issuerOutcome.quote);
  }
  if (usableDiaQuote) {
    return buildDiaEquityResult(base, usableDiaQuote, params.nowUnixSeconds);
  }
  const unverifiedAssetOrStatus =
    asset === null || status === null || !asset.hasAuthoritativeSession;
  const diaHadNoQuote =
    diaOutcome === null || diaOutcome.failure?.reason === 'NO_FEED';
  if (
    params.issuerFallbackEnabled &&
    !isVerifiedUnhalted(asset, status) &&
    (issuerOutcome?.quote || (unverifiedAssetOrStatus && diaHadNoQuote))
  ) {
    return buildUnavailableEquity(
      base,
      issuerOutcome?.quote?.sourceUrl ??
        base.marketSessionSourceUrl ??
        params.defaultSourceUrl,
      'HALT_STATUS_UNVERIFIED',
      null,
    );
  }
  const fail = (diaOutcome?.failure?.reason === 'NO_FEED' &&
  issuerOutcome?.failure
    ? issuerOutcome.failure
    : diaOutcome?.failure) ??
    issuerOutcome?.failure ?? {
      reason: 'EMPTY_PRICE' as const,
      httpStatus: null,
    };
  return buildUnavailableEquity(
    base,
    params.defaultSourceUrl,
    fail.reason,
    fail.httpStatus,
  );
}

function reconcileEquityResult(params: {
  readonly base: BuildResultBase;
  readonly asset: XStockAssetSnapshot | null;
  readonly status: XStockSystemStatus | null;
  readonly diaOutcome: DiaQuoteOutcome | null;
  readonly issuerOutcome: IssuerPriceOutcome | null;
  readonly nowUnixSeconds: number;
  readonly issuerFallbackEnabled: boolean;
  readonly defaultSourceUrl: string;
}): EvaluatedXStockEquity {
  const { base, asset, status, issuerOutcome } = params;

  if (base.isTradingHalted) {
    return buildUnavailableEquity(
      base,
      base.marketSessionSourceUrl,
      'MARKET_CLOSED',
      null,
    );
  }
  if (isNonUsdUnderlying(asset)) {
    return buildUnavailableEquity(
      base,
      asset?.sourceUrl ?? params.defaultSourceUrl,
      'NON_USD_UNDERLYING',
      null,
    );
  }
  if (base.marketSession === 'CLOSED') {
    return buildUnavailableEquity(
      base,
      base.marketSessionSourceUrl,
      'MARKET_CLOSED',
      null,
    );
  }

  if (base.marketSession === 'REGULAR') {
    return reconcileRegularSession(params);
  }

  // EXTENDED or OVERNIGHT: issuer quote gated on verified-unhalted /system/status
  if (!params.issuerFallbackEnabled) {
    return buildUnavailableEquity(
      base,
      params.defaultSourceUrl,
      'NO_FEED',
      null,
    );
  }
  if (!isVerifiedUnhalted(asset, status)) {
    return buildUnavailableEquity(
      base,
      base.marketSessionSourceUrl ?? params.defaultSourceUrl,
      'HALT_STATUS_UNVERIFIED',
      null,
    );
  }
  if (issuerOutcome?.quote) {
    return buildIssuerEquityResult(base, issuerOutcome.quote);
  }
  const fail = issuerOutcome?.failure ?? {
    reason: 'EMPTY_PRICE' as const,
    httpStatus: null,
  };
  return buildUnavailableEquity(
    base,
    params.defaultSourceUrl,
    fail.reason,
    fail.httpStatus,
  );
}

function resolveSymbolAndTicker(
  rawTickerInput: string | null | undefined,
  rawSymbolInput: string | null | undefined,
): {
  readonly normalizedTicker: string | null;
  readonly canonicalSymbol: string | null;
} {
  const upperTicker = rawTickerInput?.trim().toUpperCase() || null;
  const normalizedTicker =
    upperTicker !== null && isSafePathIdentifier(upperTicker)
      ? upperTicker
      : null;
  const hasExplicitSymbol =
    rawSymbolInput !== undefined &&
    rawSymbolInput !== null &&
    rawSymbolInput.trim().length > 0;
  const canonicalSymbol = hasExplicitSymbol
    ? canonicalizeXStockSymbol(rawSymbolInput)
    : normalizedTicker
      ? canonicalizeXStockSymbol(`${normalizedTicker}x`)
      : null;
  return { normalizedTicker, canonicalSymbol };
}

export function evaluateXStockEquitySnapshot(params: {
  readonly isXStock: boolean;
  readonly underlyingTicker: string | null;
  readonly dexPriceUsd1e8: bigint | null;
  readonly rawSnapshot: unknown;
  readonly scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null | undefined;
  readonly nowUnixSeconds?: number | undefined;
  readonly xstockSymbol?: string | null | undefined;
  readonly unavailableReason?: EquityUnavailableReason | null | undefined;
  readonly unavailableHttpStatus?: number | null | undefined;
  readonly issuerFallbackEnabled?: boolean | undefined;
  readonly diaLuminaEnabled?: boolean | undefined;
}): EvaluatedXStockEquity {
  const nowUnix = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  const scaledUi = resolveScaledUiMultiplier(
    params.scaledUiAmountConfig,
    nowUnix,
  );

  if (!params.isXStock) {
    return buildNotApplicableEquity(scaledUi);
  }

  const diaEnabled = params.diaLuminaEnabled ?? true;
  const { normalizedTicker, canonicalSymbol } = resolveSymbolAndTicker(
    params.underlyingTicker,
    params.xstockSymbol,
  );
  const urlSymbol = canonicalSymbol ?? 'unknown';
  const assetSourceUrl = `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(urlSymbol)}`;
  const statusSourceUrl = `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/${encodeURIComponent(urlSymbol)}`;
  const priceSourceUrl = `${assetSourceUrl}/price-data`;

  const envParsed = equitySnapshotEnvelopeSchema.safeParse(params.rawSnapshot);
  const asset = envParsed.success
    ? parseXStockAssetSnapshot(
        envParsed.data.xstocksAsset,
        assetSourceUrl,
        nowUnix,
      )
    : null;
  const status = envParsed.success
    ? parseXStockSystemStatus(
        envParsed.data.xstocksSystemStatus,
        statusSourceUrl,
      )
    : null;
  const authoritativeTicker =
    asset?.underlyingSymbol && isSafePathIdentifier(asset.underlyingSymbol)
      ? asset.underlyingSymbol
      : null;
  const effectiveTicker = authoritativeTicker ?? normalizedTicker;
  const diaFallbackUrl = effectiveTicker
    ? `${DIA_LUMINA_BASE_URL}/quotation/${CORE_DIA_ASSET_GROUPS[effectiveTicker] ?? 'stocks'}/${encodeURIComponent(effectiveTicker)}`
    : `${DIA_LUMINA_BASE_URL}/assets`;
  const diaQuote =
    diaEnabled && envParsed.success
      ? parseDiaQuotation(envParsed.data.diaQuote, diaFallbackUrl)
      : null;
  const issuerQuote = envParsed.success
    ? parseXStockPriceData(envParsed.data.xstocksPriceData, priceSourceUrl)
    : null;

  const session = resolveAuthoritativeSession(
    asset,
    status,
    nowUnix,
    XSTOCKS_PUBLIC_API_BASE_URL,
  );
  const base: BuildResultBase = {
    underlyingTicker: authoritativeTicker ?? params.underlyingTicker,
    dexPriceUsd1e8:
      params.scaledUiAmountConfig && scaledUi.activeMultiplier === null
        ? null
        : params.dexPriceUsd1e8,
    scaledUi,
    ...session,
  };
  const defaultSourceUrl = buildDefaultEquitySourceUrl(
    session.marketSession,
    effectiveTicker,
    canonicalSymbol ?? '',
  );

  if (params.unavailableReason && !diaQuote && !issuerQuote) {
    return buildUnavailableEquity(
      base,
      defaultSourceUrl,
      params.unavailableReason,
      params.unavailableHttpStatus ?? null,
    );
  }

  return reconcileEquityResult({
    base,
    asset,
    status,
    diaOutcome: diaQuote ? { quote: diaQuote, failure: null } : null,
    issuerOutcome: issuerQuote ? { quote: issuerQuote, failure: null } : null,
    nowUnixSeconds: nowUnix,
    issuerFallbackEnabled: params.issuerFallbackEnabled ?? true,
    defaultSourceUrl,
  });
}

function isDiaQuoteFresh(
  diaQuote: DiaQuotationSnapshot | null,
  nowUnixSeconds: number,
): boolean {
  return (
    diaQuote !== null &&
    !diaQuote.staleFlag &&
    Math.max(0, Math.trunc(nowUnixSeconds - diaQuote.publishedAtUnixSec)) <=
      MAX_EQUITY_REFERENCE_AGE_SECONDS
  );
}

function isUsUnderlyingExchange(asset: XStockAssetSnapshot | null): boolean {
  return (
    asset?.underlyingCountry === null ||
    asset?.underlyingCountry === undefined ||
    asset.underlyingCountry === 'US'
  );
}

function resolveValidatedDiaOutcome(params: {
  readonly rawDiaOutcome: DiaQuoteOutcome | null;
  readonly asset: XStockAssetSnapshot | null;
  readonly prefetchedDiaTicker: string | null;
  readonly effectiveTicker: string | null;
}): DiaQuoteOutcome | null {
  if (params.rawDiaOutcome === null) return null;
  if (!isUsUnderlyingExchange(params.asset)) return null;
  if (
    params.prefetchedDiaTicker !== null &&
    params.effectiveTicker !== null &&
    params.prefetchedDiaTicker !== params.effectiveTicker
  ) {
    return null;
  }
  return params.rawDiaOutcome;
}

async function runEquityPhaseTwoFallbacks(params: {
  readonly session: ReturnType<typeof resolveAuthoritativeSession>;
  readonly asset: XStockAssetSnapshot | null;
  readonly status: XStockSystemStatus | null;
  readonly diaEnabled: boolean;
  readonly issuerFallbackEnabled: boolean;
  readonly effectiveTicker: string | null;
  readonly xstockSymbol: string;
  readonly nowUnix: number;
  readonly upstreamTimeoutMs: number;
  readonly callerDeadlineMs: number;
  readonly diaOutcome: DiaQuoteOutcome | null;
  readonly issuerOutcome: IssuerPriceOutcome | null;
  readonly diaCatalogCache: SwrCache<ReadonlyMap<string, DiaAssetGroup>>;
  readonly diaQuoteCache: SwrCache<DiaQuotationSnapshot | null>;
  readonly xstockPriceCache: SwrCache<XStockIssuerQuote | null>;
  readonly diaBreaker: RateLimitBreaker;
  readonly xstocksBreaker: RateLimitBreaker;
  readonly nowMsFn: () => number;
}): Promise<{
  readonly diaOutcome: DiaQuoteOutcome | null;
  readonly issuerOutcome: IssuerPriceOutcome | null;
}> {
  let { diaOutcome, issuerOutcome } = params;
  if (params.session.isTradingHalted || isNonUsdUnderlying(params.asset)) {
    return { diaOutcome, issuerOutcome };
  }

  const canFetchIssuer =
    params.issuerFallbackEnabled &&
    params.xstockSymbol.length > 0 &&
    isVerifiedUnhalted(params.asset, params.status) &&
    issuerOutcome === null &&
    remainingTimeoutMs(params.callerDeadlineMs) > 0;

  if (params.session.marketSession === 'REGULAR') {
    if (
      params.diaEnabled &&
      isUsUnderlyingExchange(params.asset) &&
      params.effectiveTicker !== null &&
      diaOutcome === null &&
      remainingTimeoutMs(params.callerDeadlineMs) > 0
    ) {
      diaOutcome = await fetchDiaQuotation({
        ticker: params.effectiveTicker,
        upstreamTimeoutMs: params.upstreamTimeoutMs,
        callerDeadlineMs: params.callerDeadlineMs,
        catalogCache: params.diaCatalogCache,
        quoteCache: params.diaQuoteCache,
        breaker: params.diaBreaker,
        nowMsFn: params.nowMsFn,
      });
    }
    if (
      !isDiaQuoteFresh(diaOutcome?.quote ?? null, params.nowUnix) &&
      canFetchIssuer
    ) {
      issuerOutcome = await fetchXStockPriceData({
        symbol: params.xstockSymbol,
        upstreamTimeoutMs: params.upstreamTimeoutMs,
        callerDeadlineMs: params.callerDeadlineMs,
        cache: params.xstockPriceCache,
        breaker: params.xstocksBreaker,
        nowMsFn: params.nowMsFn,
      });
    }
    return { diaOutcome, issuerOutcome };
  }

  const isOffHoursOpen =
    params.session.marketSession === 'EXTENDED' ||
    params.session.marketSession === 'OVERNIGHT';
  if (isOffHoursOpen && canFetchIssuer) {
    issuerOutcome = await fetchXStockPriceData({
      symbol: params.xstockSymbol,
      upstreamTimeoutMs: params.upstreamTimeoutMs,
      callerDeadlineMs: params.callerDeadlineMs,
      cache: params.xstockPriceCache,
      breaker: params.xstocksBreaker,
      nowMsFn: params.nowMsFn,
    });
  }
  return { diaOutcome, issuerOutcome };
}

function resolveEquityCachesAndBreakers(options: XStockEquityClientOptions) {
  return {
    diaCatalogCache: options.diaCatalogCache ?? sharedDiaCatalogCache,
    diaQuoteCache: options.diaQuoteCache ?? sharedDiaQuoteCache,
    xstockAssetCache: options.xstockAssetCache ?? sharedXStockAssetCache,
    xstockStatusCache: options.xstockStatusCache ?? sharedXStockStatusCache,
    xstockPriceCache: options.xstockPriceCache ?? sharedXStockPriceCache,
    diaBreaker: options.diaBreaker ?? sharedDiaBreaker,
    xstocksBreaker: options.xstocksBreaker ?? sharedXStocksBreaker,
  };
}

function buildDefaultEquitySourceUrl(
  marketSession: EquityMarketSession | null,
  effectiveTicker: string | null,
  xstockSymbol: string,
): string {
  if (marketSession === 'REGULAR' && effectiveTicker) {
    const group = CORE_DIA_ASSET_GROUPS[effectiveTicker] ?? 'stocks';
    return `${DIA_LUMINA_BASE_URL}/quotation/${group}/${encodeURIComponent(effectiveTicker)}`;
  }
  return xstockSymbol
    ? `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(xstockSymbol)}/price-data`
    : XSTOCKS_PUBLIC_API_BASE_URL;
}

export async function fetchXStockEquityPeg(
  detection: XStockDetectionResult,
  dexPriceUsd1e8: bigint | null,
  options: XStockEquityClientOptions = {},
): Promise<EvaluatedXStockEquity> {
  const nowMsFn = options.now ?? Date.now;
  const nowUnix = options.nowUnixSeconds ?? Math.floor(nowMsFn() / 1000);
  const scaledUi = resolveScaledUiMultiplier(
    options.scaledUiAmountConfig,
    nowUnix,
  );

  if (!detection.isXStock) {
    return buildNotApplicableEquity(scaledUi);
  }

  const { normalizedTicker, canonicalSymbol } = resolveSymbolAndTicker(
    detection.underlyingTicker,
    options.xstockSymbol,
  );
  const xstockSymbol = canonicalSymbol ?? '';
  const diaEnabled = options.diaLuminaEnabled ?? true;
  const issuerFallbackEnabled = options.xstocksIssuerQuoteFallback ?? true;
  const upstreamTimeoutMs = options.timeoutMs ?? DEFAULT_EQUITY_REF_TIMEOUT_MS;
  const callerDeadlineMs = Date.now() + upstreamTimeoutMs;
  const caches = resolveEquityCachesAndBreakers(options);

  const calendar = deriveUsEquityCalendarSession(nowUnix);
  const shouldPrefetchDia =
    diaEnabled &&
    normalizedTicker !== null &&
    calendar.marketSession === 'REGULAR';
  const prefetchedDiaTicker = shouldPrefetchDia ? normalizedTicker : null;
  const shouldPrefetchIssuer =
    issuerFallbackEnabled &&
    xstockSymbol.length > 0 &&
    (calendar.marketSession === 'EXTENDED' ||
      calendar.marketSession === 'OVERNIGHT') &&
    !isBreakerOpen(caches.xstocksBreaker, nowMsFn());

  const [assetSettled, statusSettled, diaSettled, issuerSettled] =
    await Promise.allSettled([
      xstockSymbol.length > 0
        ? fetchXStockAssetInfo({
            symbol: xstockSymbol,
            nowUnixSeconds: nowUnix,
            upstreamTimeoutMs,
            callerDeadlineMs,
            cache: caches.xstockAssetCache,
            breaker: caches.xstocksBreaker,
            nowMsFn,
          })
        : Promise.resolve(null),
      xstockSymbol.length > 0
        ? fetchXStockSystemStatus({
            symbol: xstockSymbol,
            upstreamTimeoutMs,
            callerDeadlineMs,
            cache: caches.xstockStatusCache,
            breaker: caches.xstocksBreaker,
            nowMsFn,
          })
        : Promise.resolve(null),
      shouldPrefetchDia
        ? fetchDiaQuotation({
            ticker: normalizedTicker,
            upstreamTimeoutMs,
            callerDeadlineMs,
            catalogCache: caches.diaCatalogCache,
            quoteCache: caches.diaQuoteCache,
            breaker: caches.diaBreaker,
            nowMsFn,
          })
        : Promise.resolve<DiaQuoteOutcome | null>(null),
      shouldPrefetchIssuer
        ? fetchXStockPriceData({
            symbol: xstockSymbol,
            upstreamTimeoutMs,
            callerDeadlineMs,
            cache: caches.xstockPriceCache,
            breaker: caches.xstocksBreaker,
            nowMsFn,
          })
        : Promise.resolve<IssuerPriceOutcome | null>(null),
    ]);

  const asset = assetSettled.status === 'fulfilled' ? assetSettled.value : null;
  const status =
    statusSettled.status === 'fulfilled' ? statusSettled.value : null;
  const session = resolveAuthoritativeSession(
    asset,
    status,
    nowUnix,
    XSTOCKS_PUBLIC_API_BASE_URL,
  );
  const authoritativeTicker =
    asset?.underlyingSymbol && isSafePathIdentifier(asset.underlyingSymbol)
      ? asset.underlyingSymbol
      : null;
  const effectiveTicker = authoritativeTicker ?? normalizedTicker;
  const base: BuildResultBase = {
    underlyingTicker: authoritativeTicker ?? detection.underlyingTicker ?? null,
    dexPriceUsd1e8:
      options.scaledUiAmountConfig && scaledUi.activeMultiplier === null
        ? null
        : dexPriceUsd1e8,
    scaledUi,
    ...session,
  };
  const validatedDiaOutcome = resolveValidatedDiaOutcome({
    rawDiaOutcome: diaSettled.status === 'fulfilled' ? diaSettled.value : null,
    asset,
    prefetchedDiaTicker,
    effectiveTicker,
  });

  const resolved = await runEquityPhaseTwoFallbacks({
    session,
    asset,
    status,
    diaEnabled,
    issuerFallbackEnabled,
    effectiveTicker,
    xstockSymbol,
    nowUnix,
    upstreamTimeoutMs,
    callerDeadlineMs,
    diaOutcome: validatedDiaOutcome,
    issuerOutcome:
      issuerSettled.status === 'fulfilled' ? issuerSettled.value : null,
    ...caches,
    nowMsFn,
  });

  return reconcileEquityResult({
    base,
    asset,
    status,
    diaOutcome: resolved.diaOutcome,
    issuerOutcome: resolved.issuerOutcome,
    nowUnixSeconds: nowUnix,
    issuerFallbackEnabled,
    defaultSourceUrl: buildDefaultEquitySourceUrl(
      session.marketSession,
      effectiveTicker,
      xstockSymbol,
    ),
  });
}
