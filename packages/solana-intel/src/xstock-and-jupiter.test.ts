import { SwrCache } from '@carapace/agent-core';
import {
  MEMO_PROGRAM_ID,
  USDC_MINT,
  WSOL_MINT,
  formatMemoReceipt,
} from '@carapace/schemas';
import {
  PublicKey,
  SystemProgram,
  VersionedTransaction,
} from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BASE_SIGNATURE_FEE_LAMPORTS,
  SPL_ATA_RENT_EXEMPT_LAMPORTS,
  TOKEN_2022_BASE_ATA_RENT_EXEMPT_LAMPORTS,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  calculateAtaDataLengthBytes,
  deriveAssociatedTokenAddress,
  estimateAtaRentExemptLamports,
  estimateRentExemptLamportsFallback,
  evaluateWalletSolPreflight,
} from './ata.js';
import {
  fetchJupiterBuildPayload,
  parseJupiterBuildPayload,
  simulateRoundTripOrder,
} from './jupiter-v2.js';
import {
  INJECTED_ATA_CU_HEADROOM,
  LIGHTHOUSE_BYTE_HEADROOM,
  LIGHTHOUSE_CU_HEADROOM,
  LIGHTHOUSE_TARGET_MAX_TX_BYTES,
  LOADED_ACCOUNTS_DATA_SIZE_HEADROOM,
  MEMO_CU_HEADROOM,
  SOLANA_MAX_TRANSACTION_BYTES,
  assembleMemoOnlyTransaction,
  assembleSwapWithMemoTransaction,
  buildMemoInstruction,
  canonicalizeJson,
  computeAuditHash,
  hydrateAddressLookupTables,
  inspectCompiledSwapTransaction,
} from './memo-receipt.js';
import { SPL_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './solana-rpc.js';
import {
  DIA_LUMINA_BASE_URL,
  type DiaAssetGroup,
  type DiaQuotationSnapshot,
  type RateLimitBreaker,
  XSTOCKS_PUBLIC_API_BASE_URL,
  XSTOCKS_SYSTEM_STATUS_BASE_URL,
  type XStockAssetSnapshot,
  type XStockIssuerQuote,
  type XStockSystemStatus,
  canonicalizeXStockSymbol,
  deriveUsEquityCalendarSession,
  detectXStock,
  evaluateXStockEquitySnapshot,
  fetchXStockEquityPeg,
  parseRetryAfterMs,
  resolveScaledUiMultiplier,
} from './xstock-equity.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
const SPYX_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
const SNDKX_MINT = 'Xswbpc8UqU6e1j9QZEWCjBMjyvz4twqD7PCy6j2e7jj';
const STRCX_MINT = 'Xstrc11111111111111111111111111111111111111';
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const FEE_ATA = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeIsolatedCaches() {
  return {
    diaCatalogCache: new SwrCache<ReadonlyMap<string, DiaAssetGroup>>(),
    diaQuoteCache: new SwrCache<DiaQuotationSnapshot | null>(),
    xstockAssetCache: new SwrCache<XStockAssetSnapshot>(),
    xstockStatusCache: new SwrCache<XStockSystemStatus>(),
    xstockPriceCache: new SwrCache<XStockIssuerQuote | null>(),
    diaBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
    xstocksBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
  };
}

function makeAssetBody(params: {
  ticker: string;
  period: 'market' | 'extended' | 'overnight' | 'closed';
  openNow?: boolean;
  isTradingHalted?: boolean;
  underlyingCurrency?: string;
  tradingCurrency?: string;
  nextChangeAt?: string | null;
}) {
  return {
    underlyingSymbol: params.ticker,
    isTradingHalted: params.isTradingHalted ?? false,
    underlying: {
      currency: params.underlyingCurrency ?? 'USD',
      exchange: { country: 'US' },
    },
    trading: {
      currency: params.tradingCurrency ?? 'USD',
      tradingHoursMode: 'TwentyFourFive',
      isTradingHalted: params.isTradingHalted ?? false,
      currentPeriod: params.period,
      openNow: params.openNow ?? params.period !== 'closed',
      ...(params.nextChangeAt !== undefined
        ? { nextChangeAt: params.nextChangeAt }
        : {}),
    },
  };
}

function makeStatusBody(
  symbol: string,
  marketHalted = false,
  atomicHalted = false,
) {
  return {
    symbol,
    isMarketTradingHalted: marketHalted,
    isAtomicTradingHalted: atomicHalted,
  };
}

describe('xstock-equity Option A (DIA Lumina v2 + xStocks Public API v2)', () => {
  it('detects curated and Backed xStocks while rejecting unverified impersonators', () => {
    expect(
      detectXStock({
        mint: NVDAX_MINT,
        symbol: 'NVDAx',
        gtVerified: true,
        categories: ['Tokenized Stocks'],
        isRwaCatalogMatch: false,
        metadataUri: null,
      }),
    ).toEqual({ isXStock: true, underlyingTicker: 'NVDA' });

    expect(
      detectXStock({
        mint: TSLAX_MINT,
        symbol: 'TSLAx',
        gtVerified: false,
        categories: [],
        isRwaCatalogMatch: false,
        metadataUri: null,
      }),
    ).toEqual({ isXStock: true, underlyingTicker: 'TSLA' });

    expect(
      detectXStock({
        mint: STRCX_MINT,
        symbol: 'STRCx',
        gtVerified: true,
        categories: [],
        isRwaCatalogMatch: false,
        metadataUri: null,
        issuerListedMint: { underlyingTicker: 'STRC' },
      }),
    ).toEqual({ isXStock: true, underlyingTicker: 'STRC' });

    expect(
      detectXStock({
        mint: 'SpoofMint1111111111111111111111111111111111',
        symbol: 'NVDAx',
        gtVerified: false,
        categories: ['Tokenized Stocks'],
        isRwaCatalogMatch: false,
        metadataUri: null,
      }),
    ).toEqual({ isXStock: false, underlyingTicker: null });
  });

  it('resolves Token-2022 scaledUiAmountConfig multiplier and detects pending transitions', () => {
    const effectiveTs = 1_765_850_000;
    const config = {
      authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
      multiplier: '1.0028200945446666',
      newMultiplier: '1.05',
      newMultiplierEffectiveTimestamp: effectiveTs,
    };

    expect(resolveScaledUiMultiplier(config, effectiveTs - 3_600)).toEqual({
      activeMultiplier: '1.0028200945446666',
      isTransitionPending: true,
      effectiveTimestamp: effectiveTs,
    });

    expect(resolveScaledUiMultiplier(config, effectiveTs + 3_600)).toEqual({
      activeMultiplier: '1.05',
      isTransitionPending: true,
      effectiveTimestamp: effectiveTs,
    });

    expect(
      resolveScaledUiMultiplier(config, effectiveTs + 200_000),
    ).toMatchObject({
      activeMultiplier: '1.05',
      isTransitionPending: false,
    });
  });

  it('derives US equity calendar sessions including NYSE holidays and night-before-holiday closure', () => {
    const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000);

    // Regular Tuesday 10:30 AM EST
    expect(deriveUsEquityCalendarSession(unix('2026-12-22T15:30:00Z'))).toEqual(
      {
        marketSession: 'REGULAR',
        xstockTradingOpen: true,
      },
    );
    // Extended pre-market Tuesday 07:00 AM EST
    expect(deriveUsEquityCalendarSession(unix('2026-12-22T12:00:00Z'))).toEqual(
      {
        marketSession: 'EXTENDED',
        xstockTradingOpen: true,
      },
    );
    // Overnight Tuesday 02:00 AM EST
    expect(deriveUsEquityCalendarSession(unix('2026-12-22T07:00:00Z'))).toEqual(
      {
        marketSession: 'OVERNIGHT',
        xstockTradingOpen: true,
      },
    );
    // Saturday closed
    expect(deriveUsEquityCalendarSession(unix('2026-12-26T15:00:00Z'))).toEqual(
      {
        marketSession: 'CLOSED',
        xstockTradingOpen: false,
      },
    );
    // Good Friday 2026-04-03 closed
    expect(deriveUsEquityCalendarSession(unix('2026-04-03T15:00:00Z'))).toEqual(
      {
        marketSession: 'CLOSED',
        xstockTradingOpen: false,
      },
    );
    // Independence Day observed 2026-07-03 (Friday) closed
    expect(deriveUsEquityCalendarSession(unix('2026-07-03T15:00:00Z'))).toEqual(
      {
        marketSession: 'CLOSED',
        xstockTradingOpen: false,
      },
    );
    // Night before Christmas 2026-12-24 20:30 EST closed
    expect(deriveUsEquityCalendarSession(unix('2026-12-25T01:30:00Z'))).toEqual(
      {
        marketSession: 'CLOSED',
        xstockTradingOpen: false,
      },
    );
    // Christmas Day 2026-12-25 closed
    expect(deriveUsEquityCalendarSession(unix('2026-12-25T15:00:00Z'))).toEqual(
      {
        marketSession: 'CLOSED',
        xstockTradingOpen: false,
      },
    );
  });

  it('parses Retry-After headers with clamping and default fallback', () => {
    const nowMs = Date.parse('2026-12-22T15:30:00Z');
    expect(parseRetryAfterMs(null, nowMs)).toBe(60_000);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '1' }), nowMs)).toBe(
      5_000,
    );
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '42' }), nowMs)).toBe(
      42_000,
    );
    expect(
      parseRetryAfterMs(new Headers({ 'retry-after': '9999' }), nowMs),
    ).toBe(3_600_000);
    const futureHttpDate = new Date(nowMs + 90_000).toUTCString();
    expect(
      parseRetryAfterMs(new Headers({ 'retry-after': futureHttpDate }), nowMs),
    ).toBe(90_000);
    expect(
      parseRetryAfterMs(new Headers({ 'retry-after': 'not-a-date' }), nowMs),
    ).toBe(60_000);
  });

  it('fetches DIA stocks and etfs in RTH and normalizes SPYx and SNDKx scaledUiAmountConfig multipliers', async () => {
    const nowSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
            { Group: 'stocks', Symbol: 'SNDK', Quote: 'USD' },
            { Group: 'etfs', Symbol: 'SPY', Quote: 'USD' },
          ]);
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/etfs/SPY`) {
          return jsonResponse({
            Symbol: 'SPY',
            Price: 736.855,
            Time: new Date((nowSec - 20) * 1000).toISOString(),
            Quote: 'USD',
            Stale: false,
          });
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/SNDK`) {
          return jsonResponse({
            Symbol: 'SNDK',
            Price: 87.5,
            Time: new Date((nowSec - 10) * 1000).toISOString(),
            Quote: 'USD',
            Stale: false,
          });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/SPYx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'SPY', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/SPYx`) {
          return jsonResponse(makeStatusBody('SPYx'));
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/SNDKx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'SNDK', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/SNDKx`) {
          return jsonResponse(makeStatusBody('SNDKx'));
        }
        return jsonResponse({ error: 'unexpected' }, 404);
      }),
    );

    const caches = makeIsolatedCaches();
    // SPYx: GT 744.0504 / 1.0097654634480615 = 736.85467 -> ~0 bps vs 736.855
    const spyx = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'SPY' },
      74_405_040_000n,
      {
        ...caches,
        xstockSymbol: 'SPYx',
        nowUnixSeconds: nowSec,
        scaledUiAmountConfig: {
          authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
          multiplier: '1.0097654634480615',
          newMultiplier: '1.0097654634480615',
          newMultiplierEffectiveTimestamp: nowSec - 86_400,
        },
      },
    );
    expect(spyx.referenceStatus).toBe('FRESH');
    expect(spyx.referenceSource).toBe('DIA_LUMINA');
    expect(spyx.spreadBps).toBe(0);
    expect(spyx.rawDexPriceUsd).toBe('744.0504');
    expect(spyx.referenceSourceUrl).toBe(
      `${DIA_LUMINA_BASE_URL}/quotation/etfs/SPY`,
    );

    // SNDKx: GT 700.00 / 8 = 87.50 -> 0 bps vs DIA 87.50
    const sndkx = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'SNDK' },
      70_000_000_000n,
      {
        ...caches,
        xstockSymbol: 'SNDKx',
        nowUnixSeconds: nowSec,
        scaledUiAmountConfig: {
          authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
          multiplier: '8',
          newMultiplier: '8',
          newMultiplierEffectiveTimestamp: nowSec - 86_400,
        },
      },
    );
    expect(sndkx.referenceStatus).toBe('FRESH');
    expect(sndkx.dexPriceUsd).toBe('87.5');
    expect(sndkx.spreadBps).toBe(0);
    expect(SNDKX_MINT.length).toBeGreaterThan(30);
    expect(SPYX_MINT.length).toBeGreaterThan(30);
  });

  it('recomputes DIA quote age at read time and marks cached quotes STALE after 900s', async () => {
    const t0 = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    let quoteFetches = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
          ]);
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`) {
          quoteFetches += 1;
          return jsonResponse({
            Symbol: 'NVDA',
            Price: 141.85,
            Time: new Date((t0 - 10) * 1000).toISOString(),
            Quote: 'USD',
            Stale: false,
          });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'NVDA', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(makeStatusBody('NVDAx'));
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeIsolatedCaches();
    const fresh = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_185_000_000n,
      {
        ...caches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: t0,
      },
    );
    expect(fresh.referenceStatus).toBe('FRESH');
    expect(fresh.ageSeconds).toBe(10);

    // Advance nowUnixSeconds by 950s while quote remains cached (no refetch!)
    const aged = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_185_000_000n,
      {
        ...caches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: t0 + 950,
      },
    );
    expect(quoteFetches).toBe(1);
    expect(aged.referenceStatus).toBe('STALE');
    expect(aged.ageSeconds).toBe(960);
  });

  it('trips DIA 429 rate-limit breaker and falls through to xStocks Tier 2 when unhalted', async () => {
    const nowSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    let diaQuoteHits = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
          ]);
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`) {
          diaQuoteHits += 1;
          return jsonResponse({ error: 'too many requests' }, 429, {
            'retry-after': '120',
          });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'NVDA', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(makeStatusBody('NVDAx'));
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx/price-data`) {
          return jsonResponse({ quote: 141.5 });
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeIsolatedCaches();
    const first = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      { ...caches, xstockSymbol: 'NVDAx', nowUnixSeconds: nowSec },
    );
    expect(first.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(first.referenceSource).toBe('XSTOCKS_ISSUER');
    expect(caches.diaBreaker.blockedUntilMs).toBeGreaterThan(Date.now());

    // Second call skips DIA completely while breaker is open
    const second = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      { ...caches, xstockSymbol: 'NVDAx', nowUnixSeconds: nowSec },
    );
    expect(second.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(diaQuoteHits).toBe(1);
  });

  it('fails closed on extended/overnight issuer quotes when /system/status is unavailable or halted', async () => {
    const nowSec = Math.floor(Date.parse('2026-12-22T11:30:00Z') / 1000);
    let mode: 'ok' | 'status_503' | 'atomic_halt' = 'ok';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'TSLA', period: 'extended' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/TSLAx`) {
          if (mode === 'status_503')
            return jsonResponse({ error: 'down' }, 503);
          return jsonResponse(
            makeStatusBody('TSLAx', false, mode === 'atomic_halt'),
          );
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx/price-data`) {
          return jsonResponse({ quote: 400.0 });
        }
        return jsonResponse({}, 404);
      }),
    );

    const ok = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'TSLAx',
        nowUnixSeconds: nowSec,
      },
    );
    expect(ok.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(ok.referenceSource).toBe('XSTOCKS_ISSUER');
    expect(ok.isTradingHalted).toBe(false);

    mode = 'status_503';
    const unverified = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'TSLAx',
        nowUnixSeconds: nowSec,
      },
    );
    expect(unverified.referenceStatus).toBe('UNAVAILABLE');
    expect(unverified.unavailableReason).toBe('HALT_STATUS_UNVERIFIED');

    mode = 'atomic_halt';
    const halted = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'TSLAx',
        nowUnixSeconds: nowSec,
      },
    );
    expect(halted.isTradingHalted).toBe(true);
    expect(halted.marketSession).toBe('CLOSED');
    expect(halted.unavailableReason).toBe('MARKET_CLOSED');
  });

  it('short-circuits weekend CLOSED ignoring non-null /price-data and guards non-USD underlyings', async () => {
    const saturdaySec = Math.floor(Date.parse('2026-12-26T15:00:00Z') / 1000);
    const closedSnap = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_161_720_000n,
      nowUnixSeconds: saturdaySec,
      rawSnapshot: {
        xstocksAsset: makeAssetBody({
          ticker: 'NVDA',
          period: 'closed',
          openNow: false,
        }),
        xstocksSystemStatus: makeStatusBody('NVDAx'),
        xstocksPriceData: { quote: 140.875 },
      },
    });
    expect(closedSnap.marketSession).toBe('CLOSED');
    expect(closedSnap.referenceStatus).toBe('UNAVAILABLE');
    expect(closedSnap.referenceSource).toBeNull();
    expect(closedSnap.unavailableReason).toBe('MARKET_CLOSED');

    const rthSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    const nonUsdSnap = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'ASML',
      xstockSymbol: 'ASMLx',
      dexPriceUsd1e8: 70_000_000_000n,
      nowUnixSeconds: rthSec,
      rawSnapshot: {
        xstocksAsset: makeAssetBody({
          ticker: 'ASML',
          period: 'market',
          underlyingCurrency: 'EUR',
          tradingCurrency: 'USD',
        }),
        xstocksSystemStatus: makeStatusBody('ASMLx'),
        xstocksPriceData: { quote: 700.0 },
      },
    });
    expect(nonUsdSnap.referenceStatus).toBe('UNAVAILABLE');
    expect(nonUsdSnap.unavailableReason).toBe('NON_USD_UNDERLYING');
  });

  it('skips DIA quotation for catalog misses like STRCx, honors nextChangeAt invalidation, and skips caching 503s', async () => {
    const t0 = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    let assetCalls = 0;
    let diaQuoteCalls = 0;
    let failPrice = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
          ]);
        }
        if (url.startsWith(`${DIA_LUMINA_BASE_URL}/quotation/`)) {
          diaQuoteCalls += 1;
          return jsonResponse({}, 404);
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/STRCx`) {
          assetCalls += 1;
          return jsonResponse(
            makeAssetBody({
              ticker: 'STRC',
              period: assetCalls === 1 ? 'market' : 'extended',
              nextChangeAt: new Date((t0 + 10) * 1000).toISOString(),
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/STRCx`) {
          return jsonResponse(makeStatusBody('STRCx'));
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/STRCx/price-data`) {
          return failPrice
            ? jsonResponse({ error: 'transient 503' }, 503)
            : jsonResponse({ quote: 100.25 });
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeIsolatedCaches();
    // 1. Transient 503 on /price-data -> UNAVAILABLE (not cached)
    const first = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'STRC' },
      10_025_000_000n,
      { ...caches, xstockSymbol: 'STRCx', nowUnixSeconds: t0 },
    );
    expect(diaQuoteCalls).toBe(0);
    expect(first.referenceStatus).toBe('UNAVAILABLE');
    expect(first.unavailableHttpStatus).toBe(503);
    expect(assetCalls).toBe(1);

    // 2. Advance past nextChangeAt (t0 + 15) + recover /price-data -> re-fetches asset & succeeds
    failPrice = false;
    const second = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'STRC' },
      10_025_000_000n,
      { ...caches, xstockSymbol: 'STRCx', nowUnixSeconds: t0 + 15 },
    );
    expect(assetCalls).toBe(2);
    expect(second.marketSession).toBe('EXTENDED');
    expect(second.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(second.referenceSource).toBe('XSTOCKS_ISSUER');
    expect(second.spreadBps).toBe(0);
  });

  it('fails closed on missing asset during EXTENDED, missing trading metadata, and halt-over-non-USD precedence', async () => {
    const extendedSec = Math.floor(Date.parse('2026-12-22T11:30:00Z') / 1000);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx`) {
          return jsonResponse({ error: 'down' }, 503);
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/TSLAx`) {
          return jsonResponse(makeStatusBody('TSLAx'));
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx/price-data`) {
          return jsonResponse({ quote: 400.0 });
        }
        return jsonResponse({}, 404);
      }),
    );

    const missingAsset = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'TSLAx',
        nowUnixSeconds: extendedSec,
      },
    );
    expect(missingAsset.referenceStatus).toBe('UNAVAILABLE');
    expect(missingAsset.unavailableReason).toBe('HALT_STATUS_UNVERIFIED');

    const rthSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    const smsngNoTrading = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'SMSNG',
      xstockSymbol: 'SMSNGx',
      dexPriceUsd1e8: 5_000_000_000n,
      nowUnixSeconds: rthSec,
      rawSnapshot: {
        xstocksAsset: {
          underlyingSymbol: '005930',
          underlying: { currency: 'KRW', exchange: { country: 'KR' } },
        },
        xstocksSystemStatus: makeStatusBody('SMSNGx'),
        xstocksPriceData: { quote: 50.0 },
      },
    });
    expect(smsngNoTrading.referenceStatus).toBe('UNAVAILABLE');
    expect(smsngNoTrading.unavailableReason).toBe('NON_USD_UNDERLYING');

    const smsngNullTrading = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'SMSNG',
      xstockSymbol: 'SMSNGx',
      dexPriceUsd1e8: 5_000_000_000n,
      nowUnixSeconds: rthSec,
      rawSnapshot: {
        xstocksAsset: {
          underlyingSymbol: '005930',
          isTradingHalted: false,
          underlying: { currency: 'KRW', exchange: { country: 'KR' } },
          trading: null,
        },
        xstocksSystemStatus: makeStatusBody('SMSNGx'),
        xstocksPriceData: { quote: 50.0 },
      },
    });
    expect(smsngNullTrading.referenceStatus).toBe('UNAVAILABLE');
    expect(smsngNullTrading.unavailableReason).toBe('NON_USD_UNDERLYING');

    const onlyNullTrading = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_000_000_000n,
      nowUnixSeconds: extendedSec,
      rawSnapshot: {
        xstocksAsset: { trading: null },
        xstocksSystemStatus: makeStatusBody('NVDAx'),
        xstocksPriceData: { quote: 140.0 },
      },
    });
    expect(onlyNullTrading.referenceStatus).toBe('UNAVAILABLE');
    expect(onlyNullTrading.unavailableReason).toBe('HALT_STATUS_UNVERIFIED');
    expect(onlyNullTrading.marketSession).toBe('EXTENDED');

    const usdNoTrading = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_000_000_000n,
      nowUnixSeconds: rthSec,
      rawSnapshot: {
        xstocksAsset: {
          underlyingSymbol: 'NVDA',
          underlying: { currency: 'USD', exchange: { country: 'US' } },
        },
        xstocksSystemStatus: makeStatusBody('NVDAx'),
        xstocksPriceData: { quote: 140.0 },
      },
    });
    expect(usdNoTrading.marketSession).toBe('CLOSED');
    expect(usdNoTrading.xstockTradingOpen).toBe(false);
    expect(usdNoTrading.referenceStatus).toBe('UNAVAILABLE');
    expect(usdNoTrading.unavailableReason).toBe('MARKET_CLOSED');

    const haltedNonUsd = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'ASML',
      xstockSymbol: 'ASMLx',
      dexPriceUsd1e8: 70_000_000_000n,
      nowUnixSeconds: rthSec,
      rawSnapshot: {
        xstocksAsset: makeAssetBody({
          ticker: 'ASML',
          period: 'market',
          isTradingHalted: true,
          underlyingCurrency: 'EUR',
        }),
        xstocksSystemStatus: makeStatusBody('ASMLx'),
        xstocksPriceData: { quote: 700.0 },
      },
    });
    expect(haltedNonUsd.isTradingHalted).toBe(true);
    expect(haltedNonUsd.unavailableReason).toBe('MARKET_CLOSED');
  });

  it('canonicalizes xStock symbol casing, rejects traversal identifiers with zero fetches, sets redirect error, and caps >2 MiB bodies', async () => {
    expect(canonicalizeXStockSymbol('nvdax')).toBe('NVDAx');
    expect(canonicalizeXStockSymbol('sndkx')).toBe('SNDKx');
    expect(canonicalizeXStockSymbol('brk.bx')).toBe('BRK.Bx');
    expect(canonicalizeXStockSymbol('NVDAX')).toBe('NVDAx');
    expect(canonicalizeXStockSymbol('..')).toBeNull();
    expect(canonicalizeXStockSymbol('.')).toBeNull();
    expect(canonicalizeXStockSymbol('NVDA..x')).toBeNull();
    expect(canonicalizeXStockSymbol('-BAD')).toBeNull();
    expect(canonicalizeXStockSymbol('BAD.')).toBeNull();

    const rthSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    const seenUrls: string[] = [];
    const seenRedirects: Array<RequestRedirect | undefined> = [];
    let largeMode: 'none' | 'header' | 'stream' = 'none';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        seenUrls.push(url);
        seenRedirects.push(init?.redirect);
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          if (largeMode === 'header') {
            return new Response('[]', {
              status: 200,
              headers: { 'content-length': String(3 * 1024 * 1024) },
            });
          }
          if (largeMode === 'stream') {
            const chunk = new Uint8Array(800 * 1024);
            let sent = 0;
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (sent >= 3) {
                  controller.close();
                  return;
                }
                sent += 1;
                controller.enqueue(chunk);
              },
            });
            return new Response(stream, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
          ]);
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`) {
          if (largeMode !== 'none') {
            return new Response('{}', {
              status: 200,
              headers: { 'content-length': String(3 * 1024 * 1024) },
            });
          }
          return jsonResponse({
            Symbol: 'NVDA',
            Price: 141.5,
            Time: new Date((rthSec - 15) * 1000).toISOString(),
            Quote: 'USD',
            Stale: false,
          });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'NVDA', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(makeStatusBody('NVDAx'));
        }
        return jsonResponse({}, 404);
      }),
    );

    // Traversal identifiers trigger zero fetches
    for (const bad of ['..', '.', 'NVDA..x']) {
      const res = await fetchXStockEquityPeg(
        { isXStock: true, underlyingTicker: bad },
        14_150_000_000n,
        {
          ...makeIsolatedCaches(),
          xstockSymbol: bad,
          nowUnixSeconds: rthSec,
        },
      );
      expect(res.referenceStatus).toBe('UNAVAILABLE');
    }
    expect(seenUrls).toHaveLength(0);

    // Lowercase 'nvdax' canonicalizes to 'NVDAx' and enforces redirect: 'error'
    const canonical = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'nvdax',
        nowUnixSeconds: rthSec,
      },
    );
    expect(canonical.referenceStatus).toBe('FRESH');
    expect(seenUrls).toContain(`${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`);
    expect(seenUrls).toContain(`${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`);
    expect(seenRedirects.every((r) => r === 'error')).toBe(true);

    // Oversized content-length and chunked streams fail gracefully
    largeMode = 'header';
    const oversizedHeader = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: rthSec,
      },
    );
    expect(oversizedHeader.referenceStatus).toBe('UNAVAILABLE');

    largeMode = 'stream';
    const oversizedStream = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: rthSec,
      },
    );
    expect(oversizedStream.referenceStatus).toBe('UNAVAILABLE');
  });

  it('discards Phase-1 DIA prefetch on non-US exchange or mismatched underlyingSymbol and refetches authoritative US ticker', async () => {
    const rthSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    const requestedQuotes: string[] = [];

    const quoteTimeIso = new Date((rthSec - 10) * 1000).toISOString();
    const responses = new Map<string, unknown>([
      [
        `${DIA_LUMINA_BASE_URL}/assets`,
        [
          { Group: 'stocks', Symbol: 'BRKB', Quote: 'USD' },
          { Group: 'stocks', Symbol: 'BRK.B', Quote: 'USD' },
          { Group: 'stocks', Symbol: 'FAKEUS', Quote: 'USD' },
        ],
      ],
      [
        `${DIA_LUMINA_BASE_URL}/quotation/stocks/BRKB`,
        {
          Symbol: 'BRKB',
          Price: 999.0,
          Time: quoteTimeIso,
          Quote: 'USD',
          Stale: false,
        },
      ],
      [
        `${DIA_LUMINA_BASE_URL}/quotation/stocks/BRK.B`,
        {
          Symbol: 'BRK.B',
          Price: 480.0,
          Time: quoteTimeIso,
          Quote: 'USD',
          Stale: false,
        },
      ],
      [
        `${DIA_LUMINA_BASE_URL}/quotation/stocks/FAKEUS`,
        {
          Symbol: 'FAKEUS',
          Price: 123.0,
          Time: quoteTimeIso,
          Quote: 'USD',
          Stale: false,
        },
      ],
      [
        `${XSTOCKS_PUBLIC_API_BASE_URL}/BRK.Bx`,
        makeAssetBody({ ticker: 'BRK.B', period: 'market' }),
      ],
      [`${XSTOCKS_SYSTEM_STATUS_BASE_URL}/BRK.Bx`, makeStatusBody('BRK.Bx')],
      [
        `${XSTOCKS_PUBLIC_API_BASE_URL}/FAKEUSx`,
        {
          underlyingSymbol: 'FAKEUS',
          isTradingHalted: false,
          underlying: { currency: 'USD', exchange: { country: 'KR' } },
          trading: {
            currency: 'USD',
            currentPeriod: 'market',
            openNow: true,
          },
        },
      ],
      [`${XSTOCKS_SYSTEM_STATUS_BASE_URL}/FAKEUSx`, makeStatusBody('FAKEUSx')],
      [`${XSTOCKS_PUBLIC_API_BASE_URL}/FAKEUSx/price-data`, { quote: 125.0 }],
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith(`${DIA_LUMINA_BASE_URL}/quotation/`)) {
          requestedQuotes.push(url);
        }
        const body = responses.get(url);
        return body !== undefined ? jsonResponse(body) : jsonResponse({}, 404);
      }),
    );

    const mismatched = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'BRKB' },
      48_000_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'brk.bx',
        nowUnixSeconds: rthSec,
      },
    );
    expect(mismatched.underlyingTicker).toBe('BRK.B');
    expect(mismatched.referenceSource).toBe('DIA_LUMINA');
    expect(mismatched.referencePriceUsd).toBe('480');
    expect(mismatched.spreadBps).toBe(0);
    expect(requestedQuotes).toContain(
      `${DIA_LUMINA_BASE_URL}/quotation/stocks/BRK.B`,
    );

    const nonUs = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'FAKEUS' },
      12_500_000_000n,
      {
        ...makeIsolatedCaches(),
        xstockSymbol: 'FAKEUSx',
        nowUnixSeconds: rthSec,
      },
    );
    expect(nonUs.referenceSource).toBe('XSTOCKS_ISSUER');
    expect(nonUs.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(nonUs.referencePriceUsd).toBe('125');
  });

  it('aborts quotation hits when /v2/assets returns 429 and serves still-fresh cached quotes while DIA breaker is open', async () => {
    const rthSec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    let assetsStatus = 429;
    let nvdaQuoteHits = 0;
    let tslaQuoteHits = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          if (assetsStatus === 429) {
            return jsonResponse({ error: 'rate limited' }, 429, {
              'retry-after': '120',
            });
          }
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
            { Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' },
          ]);
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`) {
          nvdaQuoteHits += 1;
          return jsonResponse({
            Symbol: 'NVDA',
            Price: 141.5,
            Time: new Date((rthSec - 10) * 1000).toISOString(),
            Quote: 'USD',
            Stale: false,
          });
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/TSLA`) {
          tslaQuoteHits += 1;
          return jsonResponse({ error: 'rate limited' }, 429, {
            'retry-after': '120',
          });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'NVDA', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(makeStatusBody('NVDAx'));
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'TSLA', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/TSLAx`) {
          return jsonResponse(makeStatusBody('TSLAx'));
        }
        return jsonResponse({}, 404);
      }),
    );

    const catalog429Caches = makeIsolatedCaches();
    const blocked = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...catalog429Caches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: rthSec,
      },
    );
    expect(nvdaQuoteHits).toBe(0);
    expect(blocked.referenceStatus).toBe('UNAVAILABLE');
    expect(blocked.unavailableReason).toBe('RATE_LIMITED');
    expect(blocked.unavailableHttpStatus).toBe(429);

    // Seed fresh NVDA quote, trip breaker via TSLA 429, then serve cached NVDA quote with zero network calls
    assetsStatus = 200;
    const nowMs = rthSec * 1000;
    const sharedCaches = {
      diaCatalogCache: new SwrCache<ReadonlyMap<string, DiaAssetGroup>>({
        now: () => nowMs,
      }),
      diaQuoteCache: new SwrCache<DiaQuotationSnapshot | null>({
        now: () => nowMs,
      }),
      xstockAssetCache: new SwrCache<XStockAssetSnapshot>({
        now: () => nowMs,
      }),
      xstockStatusCache: new SwrCache<XStockSystemStatus>({
        now: () => nowMs,
      }),
      xstockPriceCache: new SwrCache<XStockIssuerQuote | null>({
        now: () => nowMs,
      }),
      diaBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
      xstocksBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
    };

    const seeded = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...sharedCaches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        now: () => nowMs,
        nowUnixSeconds: rthSec,
      },
    );
    expect(seeded.referenceStatus).toBe('FRESH');
    expect(nvdaQuoteHits).toBe(1);

    await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      {
        ...sharedCaches,
        xstockSymbol: 'TSLAx',
        xstocksIssuerQuoteFallback: false,
        now: () => nowMs,
        nowUnixSeconds: rthSec,
      },
    );
    expect(tslaQuoteHits).toBe(1);
    expect(sharedCaches.diaBreaker.blockedUntilMs).toBe(nowMs + 120_000);

    const fetchSpy = vi.mocked(globalThis.fetch);
    const callsBeforeCachedRead = fetchSpy.mock.calls.length;
    const servedFromCache = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...sharedCaches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        now: () => nowMs,
        nowUnixSeconds: rthSec,
      },
    );
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeCachedRead);
    expect(servedFromCache.referenceStatus).toBe('FRESH');
    expect(servedFromCache.referenceSource).toBe('DIA_LUMINA');
    expect(nvdaQuoteHits).toBe(1);
  });

  it('syncs breaker expiry with injected clock and isolates tight caller deadline from shared singleflight', async () => {
    const t0Sec = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    let clockMs = t0Sec * 1000;
    const nowFn = () => clockMs;
    let nvdaQuoteCalls = 0;

    const syncedCaches = {
      diaCatalogCache: new SwrCache<ReadonlyMap<string, DiaAssetGroup>>({
        now: nowFn,
      }),
      diaQuoteCache: new SwrCache<DiaQuotationSnapshot | null>({
        now: nowFn,
      }),
      xstockAssetCache: new SwrCache<XStockAssetSnapshot>({
        now: nowFn,
      }),
      xstockStatusCache: new SwrCache<XStockSystemStatus>({
        now: nowFn,
      }),
      xstockPriceCache: new SwrCache<XStockIssuerQuote | null>({
        now: nowFn,
      }),
      diaBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
      xstocksBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse([
            { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
          ]);
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`) {
          nvdaQuoteCalls += 1;
          if (nvdaQuoteCalls === 1) {
            return jsonResponse({ error: 'slow down' }, 429, {
              'retry-after': '10',
            });
          }
          if (nvdaQuoteCalls === 2) {
            await new Promise((resolve) => setTimeout(resolve, 80));
          }
          return jsonResponse({
            Symbol: 'NVDA',
            Price: 142.0,
            Time: new Date(
              (Math.floor(clockMs / 1000) - 5) * 1000,
            ).toISOString(),
            Quote: 'USD',
            Stale: false,
          });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({ ticker: 'NVDA', period: 'market' }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(makeStatusBody('NVDAx'));
        }
        return jsonResponse({}, 404);
      }),
    );

    const tripped = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_200_000_000n,
      {
        ...syncedCaches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        now: nowFn,
        nowUnixSeconds: Math.floor(clockMs / 1000),
      },
    );
    expect(tripped.unavailableReason).toBe('RATE_LIMITED');
    expect(syncedCaches.diaBreaker.blockedUntilMs).toBe(clockMs + 10_000);

    // Still open at +9s
    clockMs += 9_000;
    const stillOpen = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_200_000_000n,
      {
        ...syncedCaches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        now: nowFn,
        nowUnixSeconds: Math.floor(clockMs / 1000),
      },
    );
    expect(stillOpen.unavailableReason).toBe('RATE_LIMITED');
    expect(nvdaQuoteCalls).toBe(1);

    // Expired at +11s: start slow Caller B (500ms) and tight Caller A (25ms) sharing singleflight
    clockMs += 2_000;
    const callerB = fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_200_000_000n,
      {
        ...syncedCaches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        timeoutMs: 500,
        now: nowFn,
        nowUnixSeconds: Math.floor(clockMs / 1000),
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    const callerA = fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_200_000_000n,
      {
        ...syncedCaches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        timeoutMs: 25,
        now: nowFn,
        nowUnixSeconds: Math.floor(clockMs / 1000),
      },
    );

    const [resA, resB] = await Promise.all([callerA, callerB]);
    expect(nvdaQuoteCalls).toBe(2);
    expect(resA.referenceStatus).toBe('UNAVAILABLE');
    expect(resA.unavailableReason).toBe('TIMEOUT_OR_NETWORK');
    expect(resB.referenceStatus).toBe('FRESH');
    expect(resB.referenceSource).toBe('DIA_LUMINA');
  });

  it('guards lagged nextChangeAt against cache thrashing, honors diaLuminaEnabled false, and reports xStocks URL on unavailable snapshots', async () => {
    const t0 = Math.floor(Date.parse('2026-12-22T15:30:00Z') / 1000);
    let assetFetches = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/STRCx`) {
          assetFetches += 1;
          return jsonResponse(
            makeAssetBody({
              ticker: 'STRC',
              period: 'market',
              nextChangeAt: new Date((t0 - 5) * 1000).toISOString(),
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/STRCx`) {
          return jsonResponse(makeStatusBody('STRCx'));
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeIsolatedCaches();
    await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'STRC' },
      10_000_000_000n,
      {
        ...caches,
        xstockSymbol: 'STRCx',
        diaLuminaEnabled: false,
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: t0,
      },
    );
    await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'STRC' },
      10_000_000_000n,
      {
        ...caches,
        xstockSymbol: 'STRCx',
        diaLuminaEnabled: false,
        xstocksIssuerQuoteFallback: false,
        nowUnixSeconds: t0 + 1,
      },
    );
    expect(assetFetches).toBe(1);

    const diaDisabledSnap = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'nvdax',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: t0,
      diaLuminaEnabled: false,
      issuerFallbackEnabled: false,
      rawSnapshot: {
        xstocksAsset: makeAssetBody({ ticker: 'NVDA', period: 'market' }),
        xstocksSystemStatus: makeStatusBody('NVDAx'),
        diaQuote: {
          Symbol: 'NVDA',
          Price: 141.5,
          Time: new Date((t0 - 10) * 1000).toISOString(),
          Quote: 'USD',
          Stale: false,
        },
      },
    });
    expect(diaDisabledSnap.referenceStatus).toBe('UNAVAILABLE');
    expect(diaDisabledSnap.referenceSource).toBeNull();

    const extendedUnavailable = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'nvdax',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: t0,
      unavailableReason: 'TIMEOUT_OR_NETWORK',
      rawSnapshot: {
        xstocksAsset: makeAssetBody({ ticker: 'NVDA', period: 'extended' }),
        xstocksSystemStatus: makeStatusBody('NVDAx'),
      },
    });
    expect(extendedUnavailable.referenceSourceUrl).toBe(
      `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx/price-data`,
    );

    const closedUnavailable = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'nvdax',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: t0,
      unavailableReason: 'TIMEOUT_OR_NETWORK',
      rawSnapshot: {
        xstocksAsset: makeAssetBody({ ticker: 'NVDA', period: 'closed' }),
        xstocksSystemStatus: makeStatusBody('NVDAx'),
      },
    });
    expect(closedUnavailable.referenceSourceUrl).toBe(
      `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx/price-data`,
    );

    const badMultiplier = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: t0,
      scaledUiAmountConfig: {
        authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
        multiplier: '0',
        newMultiplier: '0',
        newMultiplierEffectiveTimestamp: t0 - 86_400,
      },
      rawSnapshot: {
        xstocksAsset: makeAssetBody({ ticker: 'NVDA', period: 'market' }),
        xstocksSystemStatus: makeStatusBody('NVDAx'),
        diaQuote: {
          Symbol: 'NVDA',
          Price: 141.5,
          Time: new Date((t0 - 10) * 1000).toISOString(),
          Quote: 'USD',
          Stale: false,
        },
      },
    });
    expect(badMultiplier.rawDexPriceUsd).toBe('141.5');
    expect(badMultiplier.dexPriceUsd).toBeNull();
    expect(badMultiplier.spreadBps).toBeNull();
  });
});

describe('jupiter-v2 /order simulation, /build fees, and memo-receipt v0 serialization', () => {
  it('links to the exit pair for a SOL-funded round trip', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            inputMint: WSOL_MINT,
            outputMint: JUP_MINT,
            inAmount: '100000000',
            outAmount: '500000000',
            swapMode: 'ExactIn',
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            inputMint: JUP_MINT,
            outputMint: WSOL_MINT,
            inAmount: '500000000',
            outAmount: '99850000',
            swapMode: 'ExactIn',
          }),
        ),
    );
    const sim = await simulateRoundTripOrder({
      inputMint: WSOL_MINT,
      targetMint: JUP_MINT,
      amountAtomic: '100000000',
    });
    expect(sim.roundTripLossBps).toBe(15);
    expect(sim.sourceUrl).toBe(
      `https://jup.ag/swap?sell=${JUP_MINT}&buy=${WSOL_MINT}`,
    );
  });

  it('simulates read-only /order without taker and flags honeypot NO_EXIT_ROUTE', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes(`outputMint=${JUP_MINT}`)) {
        return jsonResponse({
          inputMint: USDC_MINT,
          outputMint: JUP_MINT,
          inAmount: '100000000',
          outAmount: '500000000',
          swapMode: 'ExactIn',
          errorCode: null,
          errorMessage: null,
          router: 'metis',
        });
      }
      return jsonResponse(
        { errorCode: 'NO_ROUTE', errorMessage: 'No sell route' },
        400,
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const sim = await simulateRoundTripOrder({
      inputMint: USDC_MINT,
      targetMint: JUP_MINT,
      amountAtomic: '100000000',
    });

    expect(requestedUrls[0]).not.toContain('taker=');
    expect(sim.sourceUrl).toBe(
      `https://jup.ag/swap?sell=${JUP_MINT}&buy=${USDC_MINT}`,
    );
    expect(sim.entryRouteAvailable).toBe(true);
    expect(sim.exitRouteAvailable).toBe(false);
    expect(sim.roundTripLossBps).toBeNull();
  });

  it('rejects /order entry routes with empty transaction field even when outAmount is present', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        inAmount: '100000000',
        outAmount: '500000000',
        transaction: '',
        router: 'metis',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const sim = await simulateRoundTripOrder({
      inputMint: USDC_MINT,
      targetMint: JUP_MINT,
      amountAtomic: '100000000',
    });
    expect(sim.entryRouteAvailable).toBe(false);
    expect(sim.exitRouteAvailable).toBe(false);
  });

  it('builds /swap/v2/build with resolveSafeRouteFee, never sends payer, and compiles v0 tx with number[] & string blockhash', async () => {
    const buildUrls: string[] = [];
    const blockhashBytes = Array.from(
      { length: 32 },
      (_, idx) => (idx + 7) % 256,
    );
    const memoIx = buildMemoInstruction('stub', TAKER_WALLET);
    const rawBuildPayload = {
      inAmount: '100000000',
      outAmount: '550000000',
      otherAmountThreshold: '544000000',
      priceImpactPct: '0.0002',
      router: 'Metis',
      slot: 481738500,
      computeBudgetInstructions: [],
      setupInstructions: [],
      otherInstructions: [],
      swapInstruction: {
        programId: MEMO_PROGRAM_ID,
        accounts: [
          { pubkey: TAKER_WALLET, isSigner: true, isWritable: false },
          { pubkey: WSOL_MINT, isSigner: false, isWritable: true },
          { pubkey: JUP_MINT, isSigner: false, isWritable: false },
        ],
        data: Buffer.from('swap-sim').toString('base64'),
      },
      cleanupInstruction: null,
      tipInstruction: null,
      addressesByLookupTableAddress: {
        [USDC_MINT]: [WSOL_MINT, JUP_MINT],
      },
      blockhashWithMetadata: {
        blockhash: blockhashBytes,
        lastValidBlockHeight: 481739000,
      },
    };
    expect(memoIx.programId.toBase58()).toBe(MEMO_PROGRAM_ID);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      buildUrls.push(url);
      return jsonResponse(rawBuildPayload);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Zero-fee override: 0 bps, no platformFeeBps, no feeAccount, no payer
    const zeroFeeRequest = {
      inputMint: USDC_MINT,
      outputMint: JUP_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 300,
      maxAllowedSlippageBps: 150,
      tier: 'CORE',
      feeConfig: {
        hackathonFeeZero: true,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: FEE_ATA,
        feeAccountInitialized: true,
      },
    } as const;
    const limited = () =>
      new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
    fetchMock.mockResolvedValueOnce(limited());
    const zeroFeePayload = await fetchJupiterBuildPayload(zeroFeeRequest);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toEqual(fetchMock.mock.calls[1]?.[0]);
    fetchMock.mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited());
    await expect(fetchJupiterBuildPayload(zeroFeeRequest)).rejects.toThrow(
      'JUPITER_BUILD_FAILED_429',
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(buildUrls[0]).toContain('slippageBps=150');
    expect(buildUrls[0]).toContain('maxBytes=820');
    expect(buildUrls[0]).not.toContain('platformFeeBps');
    expect(buildUrls[0]).not.toContain('feeAccount');
    expect(buildUrls[0]).not.toContain('payer=');

    // 2. Mainnet initialized ATA: attaches 10 bps + feeAccount
    const coreFeePayload = await fetchJupiterBuildPayload({
      inputMint: USDC_MINT,
      outputMint: JUP_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 100,
      maxAllowedSlippageBps: 150,
      tier: 'CORE',
      feeConfig: {
        hackathonFeeZero: false,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: FEE_ATA,
        feeAccountInitialized: true,
      },
    });
    expect(buildUrls[1]).toContain('platformFeeBps=10');
    expect(buildUrls[1]).toContain(`feeAccount=${FEE_ATA}`);
    expect(coreFeePayload.feeResolution.protocolFeeBps).toBe(10);

    // 3. Uninitialized ATA guard waives fee cleanly & includeMemoReceipt=false uses maxBytes=900
    const waivedPayload = await fetchJupiterBuildPayload({
      inputMint: USDC_MINT,
      outputMint: JUP_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 100,
      maxAllowedSlippageBps: 150,
      tier: 'LONGTAIL',
      includeMemoReceipt: false,
      feeConfig: {
        hackathonFeeZero: false,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: FEE_ATA,
        feeAccountInitialized: false,
      },
    });
    expect(waivedPayload.feeResolution.protocolFeeBps).toBe(0);
    expect(buildUrls[2]).toContain('maxBytes=900');
    expect(buildUrls[2]).not.toContain('platformFeeBps');

    // Assemble swap + Memo v2 with number[] blockhash & ALT
    const auditHash = computeAuditHash({ b: 2, a: 1 });
    expect(auditHash).toBe(computeAuditHash({ a: 1, b: 2 }));
    expect(canonicalizeJson({ z: 1, a: { d: 4, b: 2 } })).toBe(
      '{"a":{"b":2,"d":4},"z":1}',
    );

    const memoText = formatMemoReceipt('EXECUTE', auditHash, 481738500);
    const assembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: zeroFeePayload,
      memoText,
    });
    expect(assembled.memoAttached).toBe(true);
    expect(assembled.serializedBytes).toBeLessThanOrEqual(
      SOLANA_MAX_TRANSACTION_BYTES,
    );
    const decoded = VersionedTransaction.deserialize(
      Buffer.from(assembled.unsignedTransactionBase64, 'base64'),
    );
    expect(decoded.version).toBe(0);
    expect(decoded.message.addressTableLookups).toHaveLength(1);

    // String blockhash & memo-only on BLOCK_RISK
    const strBlockhash = new PublicKey(
      Uint8Array.from(blockhashBytes),
    ).toBase58();
    const memoOnly = assembleMemoOnlyTransaction({
      takerPublicKey: TAKER_WALLET,
      blockhash: strBlockhash,
      lastValidBlockHeight: 481739000,
      verdict: 'BLOCK_RISK',
      auditHash,
      slot: 481738500,
    });
    expect(memoOnly.memoText).toContain('carapace:v1|BLOCK_RISK|');
    expect(memoOnly.serializedBytes).toBeLessThanOrEqual(
      SOLANA_MAX_TRANSACTION_BYTES,
    );

    // Oversized memo graceful omission while base swap fits <= 1232 bytes
    const oversizedAssembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: zeroFeePayload,
      memoText: 'x'.repeat(1300),
    });
    expect(oversizedAssembled.memoAttached).toBe(false);
    expect(oversizedAssembled.memoText).toBeNull();
  });
});

describe('ATA derivation, idempotent output ATA guarantee, instruction order, and SOL rent preflight', () => {
  const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
  const BLOCKHASH = '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw';
  const FEE_RESOLUTION = {
    protocolFeeBps: 0,
    feeAccount: null,
    reason: 'HACKATHON_FEE_ZERO' as const,
    notice: '0 bps',
  };

  function makeStubIx(label: string) {
    return {
      programId: MEMO_PROGRAM_ID,
      accounts: [{ pubkey: TAKER_WALLET, isSigner: true, isWritable: false }],
      data: Buffer.from(label, 'utf8').toString('base64'),
    };
  }

  function makeBaseBuild(outputMint: string, setupInstructions: unknown[]) {
    return parseJupiterBuildPayload(
      {
        inputMint: USDC_MINT,
        outputMint,
        inAmount: '100000000',
        outAmount: '550000000',
        otherAmountThreshold: '544000000',
        priceImpactPct: '0.0002',
        router: 'Metis',
        slot: 481739999,
        computeBudgetInstructions: [
          {
            programId: COMPUTE_BUDGET_PROGRAM,
            accounts: [],
            data: Buffer.from([3, 1, 0, 0, 0, 0, 0, 0, 0]).toString('base64'),
          },
        ],
        setupInstructions,
        otherInstructions: [makeStubIx('other-ix')],
        swapInstruction: makeStubIx('swap-ix'),
        cleanupInstruction: makeStubIx('cleanup-ix'),
        tipInstruction: makeStubIx('tip-ix'),
        addressesByLookupTableAddress: {
          [USDC_MINT]: [WSOL_MINT, JUP_MINT, NVDAX_MINT],
        },
        blockhashWithMetadata: {
          blockhash: BLOCKHASH,
          lastValidBlockHeight: 481740500,
        },
      },
      FEE_RESOLUTION,
      150,
    );
  }

  function decodeInstructionSummaries(
    txBase64: string,
    lookupMap: Readonly<Record<string, readonly string[]>>,
  ) {
    const tx = VersionedTransaction.deserialize(
      Buffer.from(txBase64, 'base64'),
    );
    const alts = hydrateAddressLookupTables(lookupMap);
    const keys = tx.message.getAccountKeys({
      addressLookupTableAccounts: alts,
    });
    return {
      tx,
      instructions: tx.message.compiledInstructions.map((ix) => ({
        programId: keys.get(ix.programIdIndex)?.toBase58() ?? '',
        accountKeys: ix.accountKeyIndexes.map(
          (idx) => keys.get(idx)?.toBase58() ?? '',
        ),
        data: Buffer.from(ix.data),
      })),
    };
  }

  it('derives distinct SPL and Token-2022 ATAs and builds 6-account CreateIdempotent instructions', () => {
    const splAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      NVDAX_MINT,
      SPL_TOKEN_PROGRAM_ID,
    );
    const t22Ata = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      NVDAX_MINT,
      TOKEN_2022_PROGRAM_ID,
    );
    expect(splAta.toBase58()).not.toBe(t22Ata.toBase58());

    const ix = buildCreateAssociatedTokenAccountIdempotentInstruction({
      payer: TAKER_WALLET,
      owner: TAKER_WALLET,
      mint: NVDAX_MINT,
      tokenProgramId: TOKEN_2022_PROGRAM_ID,
    });
    expect(ix.programId.toBase58()).toBe(ASSOCIATED_TOKEN_PROGRAM_ID);
    expect(Array.from(ix.data)).toEqual([1]);
    expect(ix.keys).toHaveLength(6);
    expect(ix.keys[0]).toMatchObject({
      pubkey: new PublicKey(TAKER_WALLET),
      isSigner: true,
      isWritable: true,
    });
    expect(ix.keys[1]).toMatchObject({
      pubkey: t22Ata,
      isSigner: false,
      isWritable: true,
    });
    expect(ix.keys[4]?.pubkey.toBase58()).toBe(
      SystemProgram.programId.toBase58(),
    );
    expect(ix.keys[5]?.pubkey.toBase58()).toBe(TOKEN_2022_PROGRAM_ID);
  });

  it('injects CreateIdempotent in exact Jupiter order for missing SPL and Token-2022 ATAs while preserving ALTs and Memo v2', () => {
    const memoText = formatMemoReceipt('EXECUTE', 'a'.repeat(64), 481739999);

    for (const tc of [
      {
        mint: JUP_MINT,
        label: 'spl-token' as const,
        programId: SPL_TOKEN_PROGRAM_ID,
      },
      {
        mint: NVDAX_MINT,
        label: 'token-2022' as const,
        programId: TOKEN_2022_PROGRAM_ID,
      },
    ]) {
      const payload = makeBaseBuild(tc.mint, [makeStubIx('existing-setup')]);
      const assembled = assembleSwapWithMemoTransaction({
        takerPublicKey: TAKER_WALLET,
        buildPayload: payload,
        memoText,
        outputMint: tc.mint,
        outputTokenProgram: tc.label,
      });
      const expectedAta = deriveAssociatedTokenAddress(
        TAKER_WALLET,
        tc.mint,
        tc.programId,
      ).toBase58();

      expect(assembled.memoAttached).toBe(true);
      expect(assembled.outputAtaAddress).toBe(expectedAta);
      expect(assembled.outputAtaInstructionAdded).toBe(true);

      const decoded = decodeInstructionSummaries(
        assembled.unsignedTransactionBase64,
        payload.addressesByLookupTableAddress,
      );
      expect(decoded.tx.version).toBe(0);
      expect(decoded.tx.message.addressTableLookups).toHaveLength(1);
      // [computeBudget, existing-setup, CreateIdempotent, swap, cleanup, other, tip, Memo v2]
      expect(decoded.instructions).toHaveLength(8);
      expect(decoded.instructions[0]?.programId).toBe(COMPUTE_BUDGET_PROGRAM);
      expect(decoded.instructions[1]?.data.toString('utf8')).toBe(
        'existing-setup',
      );
      expect(decoded.instructions[2]?.programId).toBe(
        ASSOCIATED_TOKEN_PROGRAM_ID,
      );
      expect(Array.from(decoded.instructions[2]?.data ?? [])).toEqual([1]);
      expect(decoded.instructions[2]?.accountKeys[0]).toBe(TAKER_WALLET);
      expect(decoded.instructions[2]?.accountKeys[1]).toBe(expectedAta);
      expect(decoded.instructions[2]?.accountKeys[5]).toBe(tc.programId);
      expect(decoded.instructions[3]?.data.toString('utf8')).toBe('swap-ix');
      expect(decoded.instructions[4]?.data.toString('utf8')).toBe('cleanup-ix');
      expect(decoded.instructions[5]?.data.toString('utf8')).toBe('other-ix');
      expect(decoded.instructions[6]?.data.toString('utf8')).toBe('tip-ix');
      expect(decoded.instructions[7]?.programId).toBe(MEMO_PROGRAM_ID);
      expect(decoded.instructions[7]?.data.toString('utf8')).toBe(memoText);
    }
  });

  it('deduplicates idempotent ATA, upgrades non-idempotent Create in-place, and replaces wrong token program setup', () => {
    const t22Ata = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      NVDAX_MINT,
      TOKEN_2022_PROGRAM_ID,
    ).toBase58();
    const splAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      NVDAX_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();

    const makeAtaRawIx = (ata: string, programId: string, data: number[]) => ({
      programId: ASSOCIATED_TOKEN_PROGRAM_ID,
      accounts: [
        { pubkey: TAKER_WALLET, isSigner: true, isWritable: true },
        { pubkey: ata, isSigner: false, isWritable: true },
        { pubkey: TAKER_WALLET, isSigner: false, isWritable: false },
        { pubkey: NVDAX_MINT, isSigner: false, isWritable: false },
        {
          pubkey: SystemProgram.programId.toBase58(),
          isSigner: false,
          isWritable: false,
        },
        { pubkey: programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.from(data).toString('base64'),
    });

    // 1. Existing idempotent ATA -> no duplicate added, but outputAtaInstructionAdded reflects compiled tx
    const dedupPayload = makeBaseBuild(NVDAX_MINT, [
      makeAtaRawIx(t22Ata, TOKEN_2022_PROGRAM_ID, [1]),
    ]);
    const dedup = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: dedupPayload,
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(dedup.outputAtaInstructionAdded).toBe(true);
    expect(
      decodeInstructionSummaries(
        dedup.unsignedTransactionBase64,
        dedupPayload.addressesByLookupTableAddress,
      ).instructions.filter(
        (ix) => ix.programId === ASSOCIATED_TOKEN_PROGRAM_ID,
      ),
    ).toHaveLength(1);

    // 2. Non-idempotent Create (0x00 and empty) -> upgraded to [1] in-place; still present in compiled tx
    for (const rawData of [[0], []]) {
      const upgradePayload = makeBaseBuild(NVDAX_MINT, [
        makeAtaRawIx(t22Ata, TOKEN_2022_PROGRAM_ID, rawData),
      ]);
      const upgraded = assembleSwapWithMemoTransaction({
        takerPublicKey: TAKER_WALLET,
        buildPayload: upgradePayload,
        memoText: null,
        outputMint: NVDAX_MINT,
        outputTokenProgram: 'token-2022',
      });
      expect(upgraded.outputAtaInstructionAdded).toBe(true);
      const ataIxs = decodeInstructionSummaries(
        upgraded.unsignedTransactionBase64,
        upgradePayload.addressesByLookupTableAddress,
      ).instructions.filter(
        (ix) => ix.programId === ASSOCIATED_TOKEN_PROGRAM_ID,
      );
      expect(ataIxs).toHaveLength(1);
      expect(Array.from(ataIxs[0]?.data ?? [])).toEqual([1]);
    }

    // 3. Mismatched token program (SPL ATA for Token-2022 mint) -> injects correct Token-2022 CreateIdempotent
    const mismatchPayload = makeBaseBuild(NVDAX_MINT, [
      makeAtaRawIx(splAta, SPL_TOKEN_PROGRAM_ID, [1]),
    ]);
    const fixed = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: mismatchPayload,
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(fixed.outputAtaInstructionAdded).toBe(true);
    const mismatchAtaIxs = decodeInstructionSummaries(
      fixed.unsignedTransactionBase64,
      mismatchPayload.addressesByLookupTableAddress,
    ).instructions.filter((ix) => ix.programId === ASSOCIATED_TOKEN_PROGRAM_ID);
    expect(
      mismatchAtaIxs.some(
        (ix) =>
          ix.accountKeys[1] === t22Ata &&
          ix.accountKeys[5] === TOKEN_2022_PROGRAM_ID &&
          ix.data[0] === 1,
      ),
    ).toBe(true);
  });

  it('reports outputAtaInstructionAdded=false when compiled tx contains no output ATA creation instruction', () => {
    const wsolPayload = makeBaseBuild(WSOL_MINT, []);
    const wsolAssembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: wsolPayload,
      memoText: null,
      outputMint: WSOL_MINT,
      outputTokenProgram: 'spl-token',
    });
    expect(wsolAssembled.outputAtaInstructionAdded).toBe(false);
    expect(wsolAssembled.createdAtas).toHaveLength(0);

    const unknownPayload = makeBaseBuild(NVDAX_MINT, []);
    const unknownAssembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: unknownPayload,
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'unknown',
    });
    expect(unknownAssembled.outputAtaInstructionAdded).toBe(false);
  });

  it('resolves ALT-compressed ATA creations, CloseAccount refunds, and exact ComputeBudget fees', () => {
    const usdcAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      USDC_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();
    const nvdaxAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      NVDAX_MINT,
      TOKEN_2022_PROGRAM_ID,
    ).toBase58();
    const wsolAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      WSOL_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();

    const makeAtaIx = (ata: string, mint: string, tokenProgramId: string) => ({
      programId: ASSOCIATED_TOKEN_PROGRAM_ID,
      accounts: [
        { pubkey: TAKER_WALLET, isSigner: true, isWritable: true },
        { pubkey: ata, isSigner: false, isWritable: true },
        { pubkey: TAKER_WALLET, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        {
          pubkey: SystemProgram.programId.toBase58(),
          isSigner: false,
          isWritable: false,
        },
        { pubkey: tokenProgramId, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([1]).toString('base64'),
    });

    const cuLimitData = Buffer.alloc(5);
    cuLimitData.writeUInt8(2, 0);
    cuLimitData.writeUInt32LE(140_000, 1);

    const cuPriceData = Buffer.alloc(9);
    cuPriceData.writeUInt8(3, 0);
    cuPriceData.writeBigUInt64LE(50_000n, 1);

    const altTableKey = new PublicKey(
      Uint8Array.from({ length: 32 }, () => 0x77),
    ).toBase58();
    const payload = parseJupiterBuildPayload(
      {
        inputMint: WSOL_MINT,
        outputMint: NVDAX_MINT,
        inAmount: '17400000',
        outAmount: '100000',
        otherAmountThreshold: '98500',
        priceImpactPct: '0.0002',
        router: 'Metis',
        slot: 481739999,
        computeBudgetInstructions: [
          {
            programId: COMPUTE_BUDGET_PROGRAM,
            accounts: [],
            data: cuLimitData.toString('base64'),
          },
          {
            programId: COMPUTE_BUDGET_PROGRAM,
            accounts: [],
            data: cuPriceData.toString('base64'),
          },
        ],
        setupInstructions: [
          makeAtaIx(wsolAta, WSOL_MINT, SPL_TOKEN_PROGRAM_ID),
          makeAtaIx(usdcAta, USDC_MINT, SPL_TOKEN_PROGRAM_ID),
          makeAtaIx(nvdaxAta, NVDAX_MINT, TOKEN_2022_PROGRAM_ID),
        ],
        otherInstructions: [],
        swapInstruction: makeStubIx('swap-ix'),
        cleanupInstruction: {
          programId: SPL_TOKEN_PROGRAM_ID,
          accounts: [
            { pubkey: wsolAta, isSigner: false, isWritable: true },
            { pubkey: TAKER_WALLET, isSigner: false, isWritable: true },
            { pubkey: TAKER_WALLET, isSigner: true, isWritable: false },
          ],
          data: Buffer.from([9]).toString('base64'),
        },
        addressesByLookupTableAddress: {
          [altTableKey]: [
            wsolAta,
            usdcAta,
            nvdaxAta,
            WSOL_MINT,
            USDC_MINT,
            NVDAX_MINT,
          ],
        },
        blockhashWithMetadata: {
          blockhash: BLOCKHASH,
          lastValidBlockHeight: 481740500,
        },
      },
      FEE_RESOLUTION,
      150,
    );

    const assembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: payload,
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(assembled.outputAtaInstructionAdded).toBe(true);
    const compiled = VersionedTransaction.deserialize(
      Buffer.from(assembled.unsignedTransactionBase64, 'base64'),
    );
    expect(
      compiled.message.compiledInstructions.some((ix) =>
        Buffer.from(ix.data).equals(cuPriceData),
      ),
    ).toBe(true);
    expect(assembled.estimatedNetworkFeeLamports).toBe(14_500n);
    expect(assembled.closedAccountAddresses).toEqual([wsolAta]);
    expect(assembled.createdAtas.map((a) => a.associatedToken)).toEqual([
      wsolAta,
      usdcAta,
      nvdaxAta,
    ]);

    const reinspected = inspectCompiledSwapTransaction({
      unsignedTransactionBase64: assembled.unsignedTransactionBase64,
      addressesByLookupTableAddress: payload.addressesByLookupTableAddress,
      takerPublicKey: TAKER_WALLET,
      outputAtaAddress: nvdaxAta,
    });
    expect(reinspected).toEqual({
      outputAtaInstructionAdded: true,
      createdAtas: assembled.createdAtas,
      closedAccountAddresses: [wsolAta],
      estimatedNetworkFeeLamports: 14_500n,
    });

    // Ceiling rounding for priority fee + base-only fallback when SetComputeUnitPrice is absent
    const ceilLimit = Buffer.alloc(5);
    ceilLimit.writeUInt8(2, 0);
    ceilLimit.writeUInt32LE(100_001, 1);
    const ceilPrice = Buffer.alloc(9);
    ceilPrice.writeUInt8(3, 0);
    ceilPrice.writeBigUInt64LE(1n, 1);
    const ceilPayload = makeBaseBuild(NVDAX_MINT, []);
    const ceilAssembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: {
        ...ceilPayload,
        computeBudgetInstructions: [
          {
            programId: COMPUTE_BUDGET_PROGRAM,
            accounts: [],
            data: ceilLimit.toString('base64'),
          },
          {
            programId: COMPUTE_BUDGET_PROGRAM,
            accounts: [],
            data: ceilPrice.toString('base64'),
          },
        ],
      },
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(ceilAssembled.estimatedNetworkFeeLamports).toBe(5_001n);

    const noPriorityAssembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: {
        ...makeBaseBuild(NVDAX_MINT, []),
        computeBudgetInstructions: [],
      },
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(noPriorityAssembled.estimatedNetworkFeeLamports).toBe(
      BASE_SIGNATURE_FEE_LAMPORTS,
    );
  });

  it('applies Lighthouse, injected ATA, and Memo v2 ComputeBudget headroom with clamping and leaves absent limits untouched', () => {
    expect(LIGHTHOUSE_TARGET_MAX_TX_BYTES).toBe(
      SOLANA_MAX_TRANSACTION_BYTES - LIGHTHOUSE_BYTE_HEADROOM,
    );
    const baseBuild = makeBaseBuild(NVDAX_MINT, []);
    const readComputeBudget = (base64: string) => {
      const decoded = decodeInstructionSummaries(
        base64,
        baseBuild.addressesByLookupTableAddress,
      );
      let cuLimit: number | null = null;
      let cuPrice: bigint | null = null;
      let loadedDataLimit: number | null = null;
      let budgetIxCount = 0;
      for (const ix of decoded.instructions) {
        if (ix.programId !== COMPUTE_BUDGET_PROGRAM) {
          continue;
        }
        budgetIxCount++;
        const buf = ix.data;
        if (buf.length === 5 && buf[0] === 2) cuLimit = buf.readUInt32LE(1);
        if (buf.length === 9 && buf[0] === 3) cuPrice = buf.readBigUInt64LE(1);
        if (buf.length === 5 && buf[0] === 4) {
          loadedDataLimit = buf.readUInt32LE(1);
        }
      }
      return { cuLimit, cuPrice, loadedDataLimit, budgetIxCount };
    };

    const makeLimitIx = (discriminator: number, value: number) => {
      const buf = Buffer.alloc(5);
      buf.writeUInt8(discriminator, 0);
      buf.writeUInt32LE(value, 1);
      return {
        programId: COMPUTE_BUDGET_PROGRAM,
        accounts: [],
        data: buf.toString('base64'),
      };
    };
    const cuPriceBuf = Buffer.alloc(9);
    cuPriceBuf.writeUInt8(3, 0);
    cuPriceBuf.writeBigUInt64LE(42_000n, 1);
    const cuPriceIx = {
      programId: COMPUTE_BUDGET_PROGRAM,
      accounts: [],
      data: cuPriceBuf.toString('base64'),
    };

    // 1. Both injected ATA and Memo v2 attached -> +50k +30k +20k CU & +65536 loaded account data bytes
    const full = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: {
        ...baseBuild,
        computeBudgetInstructions: [
          makeLimitIx(2, 200_000),
          cuPriceIx,
          makeLimitIx(4, 1_000_000),
        ],
      },
      memoText: formatMemoReceipt('EXECUTE', 'a'.repeat(64), 481739999),
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    const fullBudget = readComputeBudget(full.unsignedTransactionBase64);
    expect(fullBudget.cuLimit).toBe(
      200_000 +
        Number(
          LIGHTHOUSE_CU_HEADROOM + INJECTED_ATA_CU_HEADROOM + MEMO_CU_HEADROOM,
        ),
    );
    expect(fullBudget.cuPrice).toBe(42_000n);
    expect(fullBudget.loadedDataLimit).toBe(
      1_000_000 + LOADED_ACCOUNTS_DATA_SIZE_HEADROOM,
    );

    // 2. Clamps SetComputeUnitLimit at 1_400_000 and SetLoadedAccountsDataSizeLimit at 64 MiB
    const maxLoaded = 64 * 1024 * 1024;
    const clamped = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: {
        ...baseBuild,
        computeBudgetInstructions: [
          makeLimitIx(2, 1_380_000),
          makeLimitIx(4, maxLoaded - 1024),
        ],
      },
      memoText: formatMemoReceipt('EXECUTE', 'b'.repeat(64), 481739999),
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    const clampedBudget = readComputeBudget(clamped.unsignedTransactionBase64);
    expect(clampedBudget.cuLimit).toBe(1_400_000);
    expect(clampedBudget.loadedDataLimit).toBe(maxLoaded);

    // 3. Does not inject ComputeBudget instructions when Jupiter omitted them
    const omitted = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: {
        ...baseBuild,
        computeBudgetInstructions: [],
      },
      memoText: null,
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(
      readComputeBudget(omitted.unsignedTransactionBase64).budgetIxCount,
    ).toBe(0);
  });

  it('keeps ATA, setup, cleanup, otherInstructions, and ALTs intact when oversized memo is omitted', () => {
    const payload = makeBaseBuild(NVDAX_MINT, [makeStubIx('existing-setup')]);
    const assembled = assembleSwapWithMemoTransaction({
      takerPublicKey: TAKER_WALLET,
      buildPayload: payload,
      memoText: 'm'.repeat(1300),
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
    });
    expect(assembled.memoAttached).toBe(false);
    expect(assembled.outputAtaInstructionAdded).toBe(true);
    const decoded = decodeInstructionSummaries(
      assembled.unsignedTransactionBase64,
      payload.addressesByLookupTableAddress,
    );
    expect(decoded.tx.message.addressTableLookups).toHaveLength(1);
    expect(decoded.instructions).toHaveLength(7);
    expect(decoded.instructions[2]?.programId).toBe(
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );
    expect(decoded.instructions[4]?.data.toString('utf8')).toBe('cleanup-ix');
    expect(decoded.instructions[5]?.data.toString('utf8')).toBe('other-ix');
  });

  it('computes exact BigInt ATA sizes, SIMD-0437 fallback rent, and multi-hop SOL preflight thresholds', () => {
    expect(calculateAtaDataLengthBytes('spl-token')).toBe(165);
    expect(estimateAtaRentExemptLamports('spl-token')).toBe(
      SPL_ATA_RENT_EXEMPT_LAMPORTS,
    );
    expect(SPL_ATA_RENT_EXEMPT_LAMPORTS).toBe(754_475n);
    expect(estimateAtaRentExemptLamports('token-2022')).toBe(
      TOKEN_2022_BASE_ATA_RENT_EXEMPT_LAMPORTS,
    );
    expect(TOKEN_2022_BASE_ATA_RENT_EXEMPT_LAMPORTS).toBe(767_350n);

    // Real xStock (TSLAx/NVDAx) extensions: pausableConfig (4) + transferHook (5) = 179 bytes;
    // confidentialTransferMint adds 0 bytes at ATA creation.
    const xstockExtensions = [
      { type: 'metadataPointer', risk: 'INFO' as const, details: {} },
      { type: 'permanentDelegate', risk: 'INFO' as const, details: {} },
      { type: 'defaultAccountState', risk: 'INFO' as const, details: {} },
      { type: 'scaledUiAmountConfig', risk: 'INFO' as const, details: {} },
      { type: 'pausableConfig', risk: 'MEDIUM' as const, details: {} },
      {
        type: 'confidentialTransferMint',
        risk: 'MEDIUM' as const,
        details: {},
      },
      { type: 'transferHook', risk: 'INFO' as const, details: {} },
      { type: 'tokenMetadata', risk: 'INFO' as const, details: {} },
    ];
    expect(calculateAtaDataLengthBytes('token-2022', xstockExtensions)).toBe(
      179,
    );
    expect(estimateAtaRentExemptLamports('token-2022', xstockExtensions)).toBe(
      790_525n,
    );

    expect(
      calculateAtaDataLengthBytes('token-2022', [
        { type: 'transferFeeConfig', risk: 'MEDIUM', details: {} },
        { type: 'transferFeeConfig', risk: 'MEDIUM', details: {} },
      ]),
    ).toBe(182);
    expect(
      estimateAtaRentExemptLamports('token-2022', [
        { type: 'transferFeeConfig', risk: 'MEDIUM', details: {} },
      ]),
    ).toBe(798_250n);

    expect(
      calculateAtaDataLengthBytes('token-2022', [
        { type: 'nonTransferable', risk: 'CRITICAL', details: {} },
      ]),
    ).toBe(174);
    expect(
      calculateAtaDataLengthBytes('token-2022', [
        { type: 'pausable', risk: 'MEDIUM', details: {} },
        { type: 'pausableConfig', risk: 'MEDIUM', details: {} },
      ]),
    ).toBe(174);

    // Multi-hop SOL -> USDC -> TSLAx with temporary WSOL close
    const multiHop = evaluateWalletSolPreflight({
      inputMint: WSOL_MINT,
      inputAmountAtomic: '17400000',
      outputMint: NVDAX_MINT,
      outputTokenProgram: 'token-2022',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: false,
      outputAtaInstructionAdded: true,
      walletSolLamports: 58_666_922n,
      estimatedNetworkFeeLamports: 12_000n,
      systemAccountRentExemptLamports: estimateRentExemptLamportsFallback(0),
      createdAtas: [
        {
          associatedToken: WSOL_MINT,
          mint: WSOL_MINT,
          tokenProgram: 'spl-token',
          dataLengthBytes: 165,
          rentExemptLamports: 754_475n,
          exists: false,
          takerOwned: true,
          closedInTx: true,
        },
        {
          associatedToken: USDC_MINT,
          mint: USDC_MINT,
          tokenProgram: 'spl-token',
          dataLengthBytes: 165,
          rentExemptLamports: 754_475n,
          exists: false,
          takerOwned: true,
          closedInTx: false,
        },
        {
          associatedToken: FEE_ATA,
          mint: NVDAX_MINT,
          tokenProgram: 'token-2022',
          dataLengthBytes: 179,
          rentExemptLamports: 790_525n,
          exists: false,
          takerOwned: true,
          closedInTx: false,
        },
      ],
    });
    expect(multiHop.intermediateAtasCreated).toEqual([
      { address: USDC_MINT, mint: USDC_MINT, rentLamports: '754475' },
    ]);
    expect(multiHop.estimatedIntermediateAtaRentLamports).toBe('754475');
    expect(multiHop.estimatedAtaRentLamports).toBe('1545000');
    expect(multiHop.estimatedNetworkFeeLamports).toBe('12000');
    expect(multiHop.minimumRequiredLamports).toBe('20041075');
    expect(multiHop.hasSufficientSol).toBe(true);
    expect(multiHop.inputAtaAddress).toBeNull();
    expect(multiHop.walletInputBalanceAtomic).toBe('58666922');
    expect(multiHop.requiredInputAmountAtomic).toBe('17400000');
    expect(multiHop.hasSufficientInputBalance).toBe(true);

    // Legacy fallback (without createdAtas) uses SIMD-0437 Step 3 fallback constants
    const lowSol = evaluateWalletSolPreflight({
      inputMint: USDC_MINT,
      inputAmountAtomic: '100000000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: false,
      outputAtaInstructionAdded: true,
      walletSolLamports: 500_000n,
    });
    expect(lowSol.minimumRequiredLamports).toBe('1089075');
    expect(lowSol.hasSufficientSol).toBe(false);
    expect(lowSol.walletInputBalanceAtomic).toBeNull();
    expect(lowSol.requiredInputAmountAtomic).toBe('100000000');
    expect(lowSol.hasSufficientInputBalance).toBeNull();

    const wsolBuy = evaluateWalletSolPreflight({
      inputMint: WSOL_MINT,
      inputAmountAtomic: '100000000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 100_000_000n,
    });
    expect(wsolBuy.estimatedAtaRentLamports).toBe('0');
    expect(wsolBuy.hasSufficientSol).toBe(false);
    expect(wsolBuy.inputAtaAddress).toBeNull();
    expect(wsolBuy.walletInputBalanceAtomic).toBe('100000000');
    expect(wsolBuy.requiredInputAmountAtomic).toBe('100000000');
    expect(wsolBuy.hasSufficientInputBalance).toBe(true);

    const wsolLow = evaluateWalletSolPreflight({
      inputMint: WSOL_MINT,
      inputAmountAtomic: '100000001',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 100_000_000n,
    });
    expect(wsolLow.hasSufficientInputBalance).toBe(false);

    const usdcAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      USDC_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();
    const splSufficient = evaluateWalletSolPreflight({
      inputMint: USDC_MINT,
      inputAmountAtomic: '17400000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 10_000_000n,
      inputAtaAddress: usdcAta,
      walletInputTokenBalanceAtomic: 17_400_000n,
      inputAtaFrozen: false,
    });
    expect(splSufficient.inputAtaAddress).toBe(usdcAta);
    expect(splSufficient.walletInputBalanceAtomic).toBe('17400000');
    expect(splSufficient.requiredInputAmountAtomic).toBe('17400000');
    expect(splSufficient.hasSufficientInputBalance).toBe(true);

    const splInsufficient = evaluateWalletSolPreflight({
      inputMint: USDC_MINT,
      inputAmountAtomic: '17400000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 10_000_000n,
      inputAtaAddress: usdcAta,
      walletInputTokenBalanceAtomic: 5_000_000n,
      inputAtaFrozen: false,
    });
    expect(splInsufficient.hasSufficientInputBalance).toBe(false);
    expect(splInsufficient.walletInputBalanceAtomic).toBe('5000000');

    const splMissingAta = evaluateWalletSolPreflight({
      inputMint: USDC_MINT,
      inputAmountAtomic: '17400000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 10_000_000n,
      inputAtaAddress: usdcAta,
      walletInputTokenBalanceAtomic: 0n,
      inputAtaFrozen: false,
    });
    expect(splMissingAta.walletInputBalanceAtomic).toBe('0');
    expect(splMissingAta.hasSufficientInputBalance).toBe(false);

    const splFrozen = evaluateWalletSolPreflight({
      inputMint: USDC_MINT,
      inputAmountAtomic: '17400000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 10_000_000n,
      inputAtaAddress: usdcAta,
      walletInputTokenBalanceAtomic: 500_000_000n,
      inputAtaFrozen: true,
    });
    expect(splFrozen.walletInputBalanceAtomic).toBe('500000000');
    expect(splFrozen.hasSufficientInputBalance).toBe(false);

    const splUnknown = evaluateWalletSolPreflight({
      inputMint: USDC_MINT,
      inputAmountAtomic: '17400000',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      outputAtaAddress: FEE_ATA,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      walletSolLamports: 10_000_000n,
      inputAtaAddress: usdcAta,
      walletInputTokenBalanceAtomic: null,
    });
    expect(splUnknown.walletInputBalanceAtomic).toBeNull();
    expect(splUnknown.hasSufficientInputBalance).toBeNull();
  });
});

it('lists only missing taker-owned intermediate accounts remaining open', () => {
  const base = {
    mint: USDC_MINT,
    takerOwned: true,
    tokenProgram: 'spl-token' as const,
    dataLengthBytes: 165,
    rentExemptLamports: 754475n,
    exists: false,
    closedInTx: false,
  };
  const result = evaluateWalletSolPreflight({
    inputMint: WSOL_MINT,
    outputMint: NVDAX_MINT,
    inputAmountAtomic: '17400000',
    outputTokenProgram: 'token-2022',
    outputAtaAddress: FEE_ATA,
    outputAtaExists: true,
    outputAtaInstructionAdded: false,
    walletSolLamports: null,
    createdAtas: [
      { ...base, associatedToken: 'one' },
      { ...base, associatedToken: 'two', mint: JUP_MINT },
      {
        ...base,
        associatedToken: 'three',
        mint: FEE_ATA,
        tokenProgram: 'token-2022',
      },
      { ...base, associatedToken: 'existing', exists: true },
      { ...base, associatedToken: 'unknown', exists: null },
      { ...base, associatedToken: 'other', takerOwned: false },
      { ...base, associatedToken: 'temporary', closedInTx: true },
      { ...base, associatedToken: 'input', mint: WSOL_MINT },
    ],
  });
  expect(result.intermediateAtasCreated?.map((a) => a.address)).toEqual([
    'one',
    'two',
    'three',
  ]);
  expect(result.estimatedIntermediateAtaRentLamports).toBe('2263425');
});
