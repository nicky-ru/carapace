import { SwrCache } from '@carapace/agent-core';
import { describe, expect, it, vi } from 'vitest';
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
  evaluateXStockEquitySnapshot,
  fetchXStockEquityPeg,
  isDiaQuotationValidForTicker,
  reconfirmXStockIssuerStatus,
} from './xstock-equity.js';

const RTH_ISO = '2026-12-22T15:30:00.000Z';
const RTH_SEC = Math.floor(Date.parse(RTH_ISO) / 1000);
const RTH_MS = RTH_SEC * 1000;
const EXTENDED_SEC = Math.floor(Date.parse('2026-12-22T11:30:00.000Z') / 1000);
const SATURDAY_SEC = Math.floor(Date.parse('2026-12-26T15:00:00.000Z') / 1000);
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';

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

function makeCaches(nowFn: () => number = () => RTH_MS) {
  return {
    diaCatalogCache: new SwrCache<ReadonlyMap<string, DiaAssetGroup>>({
      now: nowFn,
    }),
    diaQuoteCache: new SwrCache<DiaQuotationSnapshot | null>({ now: nowFn }),
    xstockAssetCache: new SwrCache<XStockAssetSnapshot>({ now: nowFn }),
    xstockStatusCache: new SwrCache<XStockSystemStatus>({ now: nowFn }),
    xstockPriceCache: new SwrCache<XStockIssuerQuote | null>({ now: nowFn }),
    diaBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
    xstocksBreaker: { blockedUntilMs: 0 } satisfies RateLimitBreaker,
  };
}

function makeDiaCatalog() {
  return [
    { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
    { Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' },
    { Group: 'etfs', Symbol: 'SPY', Quote: 'USD' },
    { Group: 'etfs', Symbol: 'QQQ', Quote: 'USD' },
  ];
}

function makeDiaQuoteBody(params: {
  symbol?: string;
  price?: number;
  timeIso: string;
  stale?: boolean;
}) {
  return {
    ...(params.symbol !== undefined ? { Symbol: params.symbol } : {}),
    Price: params.price ?? 141.5,
    Time: params.timeIso,
    Quote: 'USD',
    Stale: params.stale ?? false,
  };
}

function makeAssetBody(params: {
  ticker: string;
  period?: 'market' | 'extended' | 'overnight' | 'closed';
  openNow?: boolean | null;
  topHalted?: boolean | null;
  tradingHalted?: boolean | null;
  nextChangeAt?: string | null;
}) {
  const trading: Record<string, unknown> = {
    currency: 'USD',
    tradingHoursMode: 'TwentyFourFive',
    currentPeriod: params.period ?? 'market',
  };
  if (params.openNow !== undefined) {
    trading.openNow = params.openNow;
  }
  if (params.tradingHalted !== undefined) {
    trading.isTradingHalted = params.tradingHalted;
  }
  if (params.nextChangeAt !== undefined) {
    trading.nextChangeAt = params.nextChangeAt;
  }
  return {
    underlyingSymbol: params.ticker,
    ...(params.topHalted !== undefined
      ? { isTradingHalted: params.topHalted }
      : {}),
    underlying: { currency: 'USD', exchange: { country: 'US' } },
    trading,
  };
}

function makeStatusBody(params: {
  symbol: string;
  marketHalted?: boolean | null;
  atomicHalted?: boolean | null;
}) {
  return {
    symbol: params.symbol,
    ...(params.marketHalted !== undefined
      ? { isMarketTradingHalted: params.marketHalted }
      : {}),
    ...(params.atomicHalted !== undefined
      ? { isAtomicTradingHalted: params.atomicHalted }
      : {}),
  };
}

function makeSnapshot(
  ticker: string,
  price: number,
  timeIso: string,
  stale = false,
) {
  return {
    diaQuote: makeDiaQuoteBody({ symbol: ticker, price, timeIso, stale }),
    xstocksAsset: makeAssetBody({
      ticker,
      period: 'market',
      openNow: true,
      topHalted: false,
      tradingHalted: false,
    }),
    xstocksSystemStatus: makeStatusBody({
      symbol: `${ticker}x`,
      marketHalted: false,
      atomicHalted: false,
    }),
  };
}

describe('xstock-equity integrity — DIA identity & timestamp checks (#80)', () => {
  it('validates canonical stocks and ETFs while rejecting mismatch, empty symbol, and future timestamps', () => {
    const valid = (symbol: string, publishedAtMs = RTH_MS - 10_000) => ({
      symbol,
      price1e8: 14_150_000_000n,
      publishedAtMs,
      publishedAtUnixSec: Math.floor(publishedAtMs / 1000),
      staleFlag: false,
      sourceUrl: `${DIA_LUMINA_BASE_URL}/quotation/stocks/${symbol}`,
    });

    expect(isDiaQuotationValidForTicker(valid('NVDA'), 'nvda', RTH_MS)).toBe(
      true,
    );
    expect(isDiaQuotationValidForTicker(valid(' tsla '), 'TSLA', RTH_MS)).toBe(
      true,
    );
    expect(isDiaQuotationValidForTicker(valid('SPY'), 'SPY', RTH_MS)).toBe(
      true,
    );
    expect(isDiaQuotationValidForTicker(valid('QQQ'), 'qqq', RTH_MS)).toBe(
      true,
    );

    expect(isDiaQuotationValidForTicker(valid('NVDA'), 'TSLA', RTH_MS)).toBe(
      false,
    );
    expect(isDiaQuotationValidForTicker(valid(''), 'NVDA', RTH_MS)).toBe(false);
    expect(isDiaQuotationValidForTicker(valid('   '), 'NVDA', RTH_MS)).toBe(
      false,
    );
    expect(
      isDiaQuotationValidForTicker(valid('NVDA', RTH_MS + 1), 'NVDA', RTH_MS),
    ).toBe(false);
    expect(
      isDiaQuotationValidForTicker(
        valid('NVDA', RTH_MS + 1_000),
        'NVDA',
        RTH_MS,
      ),
    ).toBe(false);
    expect(
      isDiaQuotationValidForTicker(
        valid('NVDA', RTH_MS + 3_600_000),
        'NVDA',
        RTH_MS,
      ),
    ).toBe(false);
    expect(isDiaQuotationValidForTicker(valid('NVDA', 0), 'NVDA', RTH_MS)).toBe(
      false,
    );
    expect(
      isDiaQuotationValidForTicker(valid('NVDA', Number.NaN), 'NVDA', RTH_MS),
    ).toBe(false);
    expect(
      isDiaQuotationValidForTicker(
        {
          ...valid('NVDA', RTH_MS - 1_000),
          publishedAtUnixSec: RTH_SEC + 1,
        },
        'NVDA',
        RTH_MS,
      ),
    ).toBe(false);
  });

  it('accepts valid stock (NVDA, TSLA) and ETF (SPY, QQQ) DIA quotes with exact executionEvidence', async () => {
    const cases: ReadonlyArray<{
      ticker: string;
      symbol: string;
      group: 'stocks' | 'etfs';
      price: number;
    }> = [
      { ticker: 'NVDA', symbol: 'NVDAx', group: 'stocks', price: 141.5 },
      { ticker: 'TSLA', symbol: 'TSLAx', group: 'stocks', price: 420.0 },
      { ticker: 'SPY', symbol: 'SPYx', group: 'etfs', price: 610.25 },
      { ticker: 'QQQ', symbol: 'QQQx', group: 'etfs', price: 525.75 },
    ];
    const nextChangeIso = new Date(RTH_MS + 1_800_000).toISOString();
    const publishedIso = new Date(RTH_MS - 20_000).toISOString();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse(makeDiaCatalog());
        }
        for (const item of cases) {
          if (
            url ===
            `${DIA_LUMINA_BASE_URL}/quotation/${item.group}/${item.ticker}`
          ) {
            return jsonResponse(
              makeDiaQuoteBody({
                symbol: item.ticker,
                price: item.price,
                timeIso: publishedIso,
              }),
            );
          }
          if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/${item.symbol}`) {
            return jsonResponse(
              makeAssetBody({
                ticker: item.ticker,
                period: 'market',
                openNow: true,
                topHalted: false,
                tradingHalted: false,
                nextChangeAt: nextChangeIso,
              }),
            );
          }
          if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/${item.symbol}`) {
            return jsonResponse(
              makeStatusBody({
                symbol: item.symbol,
                marketHalted: false,
                atomicHalted: false,
              }),
            );
          }
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeCaches();
    for (const item of cases) {
      const res = await fetchXStockEquityPeg(
        { isXStock: true, underlyingTicker: item.ticker },
        BigInt(Math.round(item.price * 1e8)),
        {
          ...caches,
          xstockSymbol: item.symbol,
          securityMint: item.ticker === 'NVDA' ? NVDAX_MINT : null,
          now: () => RTH_MS,
          nowUnixSeconds: RTH_SEC,
        },
      );
      expect(res.referenceStatus).toBe('FRESH');
      expect(res.referenceSource).toBe('DIA_LUMINA');
      expect(res.spreadBps).toBe(0);
      expect(res.ageSeconds).toBe(20);
      expect(res.executionEvidence).toEqual({
        underlyingTicker: item.ticker,
        securityMint: item.ticker === 'NVDA' ? NVDAX_MINT : null,
        referenceSource: 'DIA_LUMINA',
        referencePublishedAtMs: RTH_MS - 20_000,
        referenceStaleFlag: false,
        issuerSession: 'REGULAR',
        hasAuthoritativeSession: true,
        issuerOpenNow: true,
        assetTradingHalted: false,
        marketTradingHalted: false,
        atomicTradingHalted: false,
        assetObservedAtMs: RTH_MS,
        statusObservedAtMs: RTH_MS,
        nextSessionChangeAtMs: RTH_MS + 1_800_000,
        tradingStatus: 'CONFIRMED_OPEN_UNHALTED',
        confirmedHalted: false,
        eligibleForAutoExecute: true,
      });
    }
  });

  it('rejects symbol mismatch, missing symbol, invalid dates, and future timestamps without caching', async () => {
    const scenarios: ReadonlyArray<{
      label: string;
      body: Record<string, unknown>;
    }> = [
      {
        label: 'mismatch',
        body: makeDiaQuoteBody({
          symbol: 'NVDA',
          price: 141.5,
          timeIso: new Date(RTH_MS - 10_000).toISOString(),
        }),
      },
      {
        label: 'missing-symbol',
        body: makeDiaQuoteBody({
          price: 420.0,
          timeIso: new Date(RTH_MS - 10_000).toISOString(),
        }),
      },
      {
        label: 'invalid-date',
        body: makeDiaQuoteBody({
          symbol: 'TSLA',
          price: 420.0,
          timeIso: 'not-a-date',
        }),
      },
      {
        label: 'numeric-date',
        body: makeDiaQuoteBody({
          symbol: 'TSLA',
          price: 420.0,
          timeIso: '123',
        }),
      },
      {
        label: 'future-1s',
        body: makeDiaQuoteBody({
          symbol: 'TSLA',
          price: 420.0,
          timeIso: new Date(RTH_MS + 1_000).toISOString(),
        }),
      },
      {
        label: 'future-3600s',
        body: makeDiaQuoteBody({
          symbol: 'TSLA',
          price: 420.0,
          timeIso: new Date(RTH_MS + 3_600_000).toISOString(),
        }),
      },
    ];

    let activeBody: Record<string, unknown> = scenarios[0]?.body ?? {};
    let diaQuoteHits = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse(makeDiaCatalog());
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/TSLA`) {
          diaQuoteHits += 1;
          return jsonResponse(activeBody);
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeAssetBody({
              ticker: 'TSLA',
              period: 'market',
              openNow: true,
              topHalted: false,
              tradingHalted: false,
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeStatusBody({
              symbol: 'TSLAx',
              marketHalted: false,
              atomicHalted: false,
            }),
          );
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeCaches();
    for (const [idx, scenario] of scenarios.entries()) {
      activeBody = scenario.body;
      const res = await fetchXStockEquityPeg(
        { isXStock: true, underlyingTicker: 'TSLA' },
        42_000_000_000n,
        {
          ...caches,
          xstockSymbol: 'TSLAx',
          xstocksIssuerQuoteFallback: false,
          now: () => RTH_MS,
          nowUnixSeconds: RTH_SEC,
        },
      );
      expect(res.referenceStatus, scenario.label).toBe('UNAVAILABLE');
      expect(res.unavailableReason, scenario.label).toBe('INVALID_PRICE');
      expect(res.referencePriceUsd, scenario.label).toBeNull();
      expect(res.ageSeconds, scenario.label).toBeNull();
      expect(caches.diaQuoteCache.size, scenario.label).toBe(0);
      expect(diaQuoteHits, scenario.label).toBe(idx + 1);

      const snap = evaluateXStockEquitySnapshot({
        isXStock: true,
        underlyingTicker: 'TSLA',
        xstockSymbol: 'TSLAx',
        dexPriceUsd1e8: 42_000_000_000n,
        nowUnixSeconds: RTH_SEC,
        issuerFallbackEnabled: false,
        rawSnapshot: {
          diaQuote: scenario.body,
          xstocksAsset: makeAssetBody({
            ticker: 'TSLA',
            period: 'market',
            openNow: true,
            topHalted: false,
            tradingHalted: false,
          }),
          xstocksSystemStatus: makeStatusBody({
            symbol: 'TSLAx',
            marketHalted: false,
            atomicHalted: false,
          }),
        },
      });
      expect(snap.referenceStatus, `snap:${scenario.label}`).toBe(
        'UNAVAILABLE',
      );
      expect(snap.unavailableReason, `snap:${scenario.label}`).toBe(
        'INVALID_PRICE',
      );
    }
  });

  it('enforces exact 900s FRESH vs 901s STALE boundaries and explicit Stale flag', () => {
    const at900 = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: RTH_SEC,
      rawSnapshot: makeSnapshot(
        'NVDA',
        141.5,
        new Date(RTH_MS - 900_000).toISOString(),
      ),
    });
    expect(at900.referenceStatus).toBe('FRESH');
    expect(at900.ageSeconds).toBe(900);

    const at901 = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: RTH_SEC,
      rawSnapshot: makeSnapshot(
        'NVDA',
        141.5,
        new Date(RTH_MS - 901_000).toISOString(),
      ),
    });
    expect(at901.referenceStatus).toBe('STALE');
    expect(at901.ageSeconds).toBe(901);

    const explicitStale = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: RTH_SEC,
      rawSnapshot: makeSnapshot(
        'NVDA',
        141.5,
        new Date(RTH_MS - 10_000).toISOString(),
        true,
      ),
    });
    expect(explicitStale.referenceStatus).toBe('STALE');
    expect(explicitStale.ageSeconds).toBe(10);
    expect(explicitStale.executionEvidence?.referenceStaleFlag).toBe(true);
  });

  it('evicts cached invalid or future DIA quotes and never returns FRESH on issuer fallback', async () => {
    const caches = makeCaches();
    caches.diaBreaker.blockedUntilMs = RTH_MS + 60_000;
    caches.diaQuoteCache.set(
      'dia:v2:quote:stocks:TSLA',
      {
        symbol: 'NVDA',
        price1e8: 14_150_000_000n,
        publishedAtMs: RTH_MS - 10_000,
        publishedAtUnixSec: RTH_SEC - 10,
        staleFlag: false,
        sourceUrl: `${DIA_LUMINA_BASE_URL}/quotation/stocks/TSLA`,
      },
      30_000,
      30_000,
    );
    caches.diaQuoteCache.set(
      'dia:v2:quote:stocks:NVDA',
      {
        symbol: 'NVDA',
        price1e8: 14_150_000_000n,
        publishedAtMs: RTH_MS + 5_000,
        publishedAtUnixSec: RTH_SEC + 5,
        staleFlag: false,
        sourceUrl: `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`,
      },
      30_000,
      30_000,
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeAssetBody({
              ticker: 'TSLA',
              period: 'market',
              openNow: true,
              topHalted: false,
              tradingHalted: false,
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeStatusBody({
              symbol: 'TSLAx',
              marketHalted: false,
              atomicHalted: false,
            }),
          );
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx/price-data`) {
          return jsonResponse({ quote: 420.0 });
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({
              ticker: 'NVDA',
              period: 'market',
              openNow: true,
              topHalted: false,
              tradingHalted: false,
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeStatusBody({
              symbol: 'NVDAx',
              marketHalted: false,
              atomicHalted: false,
            }),
          );
        }
        return jsonResponse({}, 404);
      }),
    );

    // Mismatched cached quote is evicted; fallback only yields UNVERIFIED_AGE (never FRESH)
    const fallback = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      42_000_000_000n,
      {
        ...caches,
        xstockSymbol: 'TSLAx',
        now: () => RTH_MS,
        nowUnixSeconds: RTH_SEC,
      },
    );
    expect(
      caches.diaQuoteCache.get('dia:v2:quote:stocks:TSLA'),
    ).toBeUndefined();
    expect(fallback.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(fallback.referenceSource).toBe('XSTOCKS_ISSUER');

    // Future cached quote is evicted and rejected
    const futureRejected = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...caches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        now: () => RTH_MS,
        nowUnixSeconds: RTH_SEC,
      },
    );
    expect(
      caches.diaQuoteCache.get('dia:v2:quote:stocks:NVDA'),
    ).toBeUndefined();
    expect(futureRejected.referenceStatus).toBe('UNAVAILABLE');
    expect(futureRejected.unavailableReason).toBe('RATE_LIMITED');
  });

  it('rejects a prefetched DIA quote whose symbol mismatches authoritative asset ticker', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse(makeDiaCatalog());
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/TSLA`) {
          return jsonResponse(
            makeDiaQuoteBody({
              symbol: 'NVDA',
              price: 141.5,
              timeIso: new Date(RTH_MS - 10_000).toISOString(),
            }),
          );
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeAssetBody({
              ticker: 'TSLA',
              period: 'market',
              openNow: true,
              topHalted: false,
              tradingHalted: false,
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/TSLAx`) {
          return jsonResponse(
            makeStatusBody({
              symbol: 'TSLAx',
              marketHalted: false,
              atomicHalted: false,
            }),
          );
        }
        return jsonResponse({}, 404);
      }),
    );

    const res = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      42_000_000_000n,
      {
        ...makeCaches(),
        xstockSymbol: 'TSLAx',
        xstocksIssuerQuoteFallback: false,
        now: () => RTH_MS,
        nowUnixSeconds: RTH_SEC,
      },
    );
    expect(res.referenceStatus).toBe('UNAVAILABLE');
    expect(res.unavailableReason).toBe('INVALID_PRICE');
  });
});

describe('xstock-equity integrity — affirmative issuer status & hard halt (#77)', () => {
  it('treats missing /assets and missing or partial /system/status as UNVERIFIED while keeping DIA prices visible', async () => {
    const freshTimeIso = new Date(RTH_MS - 15_000).toISOString();
    const cases: ReadonlyArray<{
      label: string;
      asset: unknown;
      status: unknown;
      expectedTradingOpen: boolean | null;
      expectedMarketHalted: boolean | null;
      expectedAtomicHalted: boolean | null;
    }> = [
      {
        label: 'missing-assets',
        asset: undefined,
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
        expectedTradingOpen: null,
        expectedMarketHalted: false,
        expectedAtomicHalted: false,
      },
      {
        label: 'missing-status',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        status: undefined,
        expectedTradingOpen: null,
        expectedMarketHalted: null,
        expectedAtomicHalted: null,
      },
      {
        label: 'status-omits-atomic',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({ symbol: 'NVDAx', marketHalted: false }),
        expectedTradingOpen: null,
        expectedMarketHalted: false,
        expectedAtomicHalted: null,
      },
      {
        label: 'status-omits-market',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({ symbol: 'NVDAx', atomicHalted: false }),
        expectedTradingOpen: null,
        expectedMarketHalted: null,
        expectedAtomicHalted: false,
      },
      {
        label: 'openNow-false-during-market',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: false,
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
        expectedTradingOpen: false,
        expectedMarketHalted: false,
        expectedAtomicHalted: false,
      },
      {
        label: 'missing-openNow',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
        expectedTradingOpen: null,
        expectedMarketHalted: false,
        expectedAtomicHalted: false,
      },
    ];

    for (const item of cases) {
      // With fresh DIA quote: price/spread remain visible, but tradingStatus is UNVERIFIED and auto-execute is false
      const withDia = evaluateXStockEquitySnapshot({
        isXStock: true,
        underlyingTicker: 'NVDA',
        xstockSymbol: 'NVDAx',
        dexPriceUsd1e8: 14_150_000_000n,
        nowUnixSeconds: RTH_SEC,
        rawSnapshot: {
          diaQuote: makeDiaQuoteBody({
            symbol: 'NVDA',
            price: 141.5,
            timeIso: freshTimeIso,
          }),
          xstocksAsset: item.asset,
          xstocksSystemStatus: item.status,
          xstocksPriceData: { quote: 141.5 },
        },
      });
      expect(withDia.referenceStatus, item.label).toBe('FRESH');
      expect(withDia.referencePriceUsd, item.label).toBe('141.5');
      expect(withDia.spreadBps, item.label).toBe(0);
      expect(withDia.xstockTradingOpen, item.label).toBe(
        item.expectedTradingOpen,
      );
      expect(withDia.executionEvidence?.tradingStatus, item.label).toBe(
        'UNVERIFIED',
      );
      expect(withDia.executionEvidence?.confirmedHalted, item.label).toBe(
        false,
      );
      expect(
        withDia.executionEvidence?.eligibleForAutoExecute,
        item.label,
      ).toBe(false);
      expect(withDia.executionEvidence?.marketTradingHalted, item.label).toBe(
        item.expectedMarketHalted,
      );
      expect(withDia.executionEvidence?.atomicTradingHalted, item.label).toBe(
        item.expectedAtomicHalted,
      );

      // Without DIA quote: issuer /price-data fallback MUST fail closed to HALT_STATUS_UNVERIFIED
      const withoutDia = evaluateXStockEquitySnapshot({
        isXStock: true,
        underlyingTicker: 'NVDA',
        xstockSymbol: 'NVDAx',
        dexPriceUsd1e8: 14_150_000_000n,
        nowUnixSeconds: RTH_SEC,
        rawSnapshot: {
          xstocksAsset: item.asset,
          xstocksSystemStatus: item.status,
          xstocksPriceData: { quote: 141.5 },
        },
      });
      expect(withoutDia.referenceStatus, `noDia:${item.label}`).toBe(
        'UNAVAILABLE',
      );
      expect(withoutDia.unavailableReason, `noDia:${item.label}`).toBe(
        'HALT_STATUS_UNVERIFIED',
      );
      expect(
        withoutDia.executionEvidence?.eligibleForAutoExecute,
        `noDia:${item.label}`,
      ).toBe(false);
    }
  });

  it('gives halts absolute precedence over contradictory openNow/session sources including null siblings', () => {
    const freshTimeIso = new Date(RTH_MS - 15_000).toISOString();
    const cases: ReadonlyArray<{
      label: string;
      asset: Record<string, unknown>;
      status: Record<string, unknown>;
    }> = [
      {
        label: 'market-halted',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: true,
          atomicHalted: false,
        }),
      },
      {
        label: 'atomic-halted',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: true,
        }),
      },
      {
        label: 'atomic-halted-with-null-market',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: null,
          atomicHalted: true,
        }),
      },
      {
        label: 'asset-halted',
        asset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
          topHalted: true,
          tradingHalted: false,
        }),
        status: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
      },
    ];

    for (const item of cases) {
      const res = evaluateXStockEquitySnapshot({
        isXStock: true,
        underlyingTicker: 'NVDA',
        xstockSymbol: 'NVDAx',
        dexPriceUsd1e8: 14_150_000_000n,
        nowUnixSeconds: RTH_SEC,
        rawSnapshot: {
          diaQuote: makeDiaQuoteBody({
            symbol: 'NVDA',
            price: 141.5,
            timeIso: freshTimeIso,
          }),
          xstocksAsset: item.asset,
          xstocksSystemStatus: item.status,
        },
      });
      expect(res.isTradingHalted, item.label).toBe(true);
      expect(res.marketSession, item.label).toBe('CLOSED');
      expect(res.xstockTradingOpen, item.label).toBe(false);
      expect(res.referenceStatus, item.label).toBe('UNAVAILABLE');
      expect(res.unavailableReason, item.label).toBe('MARKET_CLOSED');
      expect(res.executionEvidence?.tradingStatus, item.label).toBe(
        'CONFIRMED_HALTED',
      );
      expect(res.executionEvidence?.confirmedHalted, item.label).toBe(true);
      expect(res.executionEvidence?.eligibleForAutoExecute, item.label).toBe(
        false,
      );
    }
  });

  it('distinguishes CONFIRMED_CLOSED, EXTENDED open, and omitted asset halt flag', () => {
    const closedAsset = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: RTH_SEC,
      rawSnapshot: {
        xstocksAsset: makeAssetBody({
          ticker: 'NVDA',
          period: 'closed',
          openNow: false,
        }),
        xstocksSystemStatus: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
      },
    });
    expect(closedAsset.executionEvidence?.tradingStatus).toBe(
      'CONFIRMED_CLOSED',
    );
    expect(closedAsset.executionEvidence?.confirmedHalted).toBe(false);
    expect(closedAsset.xstockTradingOpen).toBe(false);

    const weekendFallback = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: SATURDAY_SEC,
      rawSnapshot: {},
    });
    expect(weekendFallback.executionEvidence?.tradingStatus).toBe(
      'CONFIRMED_CLOSED',
    );
    expect(weekendFallback.xstockTradingOpen).toBe(false);

    const extendedOpen = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: EXTENDED_SEC,
      rawSnapshot: {
        xstocksAsset: makeAssetBody({
          ticker: 'NVDA',
          period: 'extended',
          openNow: true,
          topHalted: false,
          tradingHalted: false,
        }),
        xstocksSystemStatus: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
        xstocksPriceData: { quote: 141.5 },
      },
    });
    expect(extendedOpen.executionEvidence?.tradingStatus).toBe(
      'CONFIRMED_OPEN_UNHALTED',
    );
    expect(extendedOpen.executionEvidence?.eligibleForAutoExecute).toBe(false);
    expect(extendedOpen.xstockTradingOpen).toBe(true);

    const omittedAssetHalt = evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      xstockSymbol: 'NVDAx',
      dexPriceUsd1e8: 14_150_000_000n,
      nowUnixSeconds: RTH_SEC,
      rawSnapshot: {
        diaQuote: makeDiaQuoteBody({
          symbol: 'NVDA',
          price: 141.5,
          timeIso: new Date(RTH_MS - 10_000).toISOString(),
        }),
        xstocksAsset: makeAssetBody({
          ticker: 'NVDA',
          period: 'market',
          openNow: true,
        }),
        xstocksSystemStatus: makeStatusBody({
          symbol: 'NVDAx',
          marketHalted: false,
          atomicHalted: false,
        }),
      },
    });
    expect(omittedAssetHalt.executionEvidence?.assetTradingHalted).toBeNull();
    expect(omittedAssetHalt.executionEvidence?.tradingStatus).toBe(
      'CONFIRMED_OPEN_UNHALTED',
    );
    expect(omittedAssetHalt.executionEvidence?.eligibleForAutoExecute).toBe(
      true,
    );
  });
});

describe('xstock-equity integrity — bypass caches & reconfirmXStockIssuerStatus', () => {
  it('bypasses warm DIA quote cache while preserving singleflight and skipping expired reuse on open breaker', async () => {
    let clockMs = RTH_MS;
    const nowFn = () => clockMs;
    let diaQuoteHits = 0;
    let quotePrice = 141.5;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${DIA_LUMINA_BASE_URL}/assets`) {
          return jsonResponse(makeDiaCatalog());
        }
        if (url === `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`) {
          diaQuoteHits += 1;
          await new Promise((resolve) => setTimeout(resolve, 25));
          return jsonResponse(
            makeDiaQuoteBody({
              symbol: 'NVDA',
              price: quotePrice,
              timeIso: new Date(clockMs - 5_000).toISOString(),
            }),
          );
        }
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeAssetBody({
              ticker: 'NVDA',
              period: 'market',
              openNow: true,
              topHalted: false,
              tradingHalted: false,
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          return jsonResponse(
            makeStatusBody({
              symbol: 'NVDAx',
              marketHalted: false,
              atomicHalted: false,
            }),
          );
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeCaches(nowFn);
    const first = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_150_000_000n,
      {
        ...caches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        now: nowFn,
        nowUnixSeconds: Math.floor(clockMs / 1000),
      },
    );
    expect(first.referencePriceUsd).toBe('141.5');
    expect(diaQuoteHits).toBe(1);

    // Concurrent bypass callers share one singleflight fetch and observe updated price
    quotePrice = 143.0;
    const [b1, b2] = await Promise.all([
      fetchXStockEquityPeg(
        { isXStock: true, underlyingTicker: 'NVDA' },
        14_300_000_000n,
        {
          ...caches,
          xstockSymbol: 'NVDAx',
          xstocksIssuerQuoteFallback: false,
          bypassDiaQuoteCache: true,
          now: nowFn,
          nowUnixSeconds: Math.floor(clockMs / 1000),
        },
      ),
      fetchXStockEquityPeg(
        { isXStock: true, underlyingTicker: 'NVDA' },
        14_300_000_000n,
        {
          ...caches,
          xstockSymbol: 'NVDAx',
          xstocksIssuerQuoteFallback: false,
          bypassDiaQuoteCache: true,
          now: nowFn,
          nowUnixSeconds: Math.floor(clockMs / 1000),
        },
      ),
    ]);
    expect(diaQuoteHits).toBe(2);
    expect(b1.referencePriceUsd).toBe('143');
    expect(b2.referencePriceUsd).toBe('143');

    // Open breaker + expired quote (>900s old) + bypassDiaQuoteCache skips stale reuse
    caches.diaQuoteCache.set(
      'dia:v2:quote:stocks:NVDA',
      {
        symbol: 'NVDA',
        price1e8: 14_300_000_000n,
        publishedAtMs: clockMs - 901_000,
        publishedAtUnixSec: Math.floor((clockMs - 901_000) / 1000),
        staleFlag: false,
        sourceUrl: `${DIA_LUMINA_BASE_URL}/quotation/stocks/NVDA`,
      },
      30_000,
      30_000,
    );
    caches.diaBreaker.blockedUntilMs = clockMs + 60_000;
    clockMs += 1_000;
    const skipped = await fetchXStockEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      14_300_000_000n,
      {
        ...caches,
        xstockSymbol: 'NVDAx',
        xstocksIssuerQuoteFallback: false,
        bypassDiaQuoteCache: true,
        now: nowFn,
        nowUnixSeconds: Math.floor(clockMs / 1000),
      },
    );
    expect(skipped.referenceStatus).toBe('UNAVAILABLE');
    expect(skipped.unavailableReason).toBe('RATE_LIMITED');
  });

  it('reconfirms issuer status bypassing warm cache while preserving singleflight', async () => {
    let clockMs = RTH_MS;
    const nowFn = () => clockMs;
    let assetHits = 0;
    let statusHits = 0;
    let haltedNow = false;
    const nextChangeMs = RTH_MS + 600_000;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${XSTOCKS_PUBLIC_API_BASE_URL}/NVDAx`) {
          assetHits += 1;
          await new Promise((resolve) => setTimeout(resolve, 25));
          return jsonResponse(
            makeAssetBody({
              ticker: 'NVDA',
              period: 'market',
              openNow: true,
              topHalted: false,
              tradingHalted: false,
              nextChangeAt: new Date(nextChangeMs).toISOString(),
            }),
          );
        }
        if (url === `${XSTOCKS_SYSTEM_STATUS_BASE_URL}/NVDAx`) {
          statusHits += 1;
          await new Promise((resolve) => setTimeout(resolve, 25));
          return jsonResponse(
            makeStatusBody({
              symbol: 'NVDAx',
              marketHalted: haltedNow,
              atomicHalted: false,
            }),
          );
        }
        return jsonResponse({}, 404);
      }),
    );

    const caches = makeCaches(nowFn);
    const initial = await reconfirmXStockIssuerStatus({
      xstockSymbol: 'NVDAx',
      now: nowFn,
      xstockAssetCache: caches.xstockAssetCache,
      xstockStatusCache: caches.xstockStatusCache,
      xstocksBreaker: caches.xstocksBreaker,
    });
    expect(initial.tradingStatus).toBe('CONFIRMED_OPEN_UNHALTED');
    expect(initial.confirmedHalted).toBe(false);
    expect(initial.openNow).toBe(true);
    expect(initial.nextSessionChangeAtMs).toBe(nextChangeMs);
    expect(initial.assetObservedAtMs).toBe(RTH_MS);
    expect(initial.statusObservedAtMs).toBe(RTH_MS);
    expect(assetHits).toBe(1);
    expect(statusHits).toBe(1);

    // Warm cache now holds unhalted status; concurrent reconfirmations bypass cache with singleflight
    clockMs = RTH_MS + 5_000;
    haltedNow = true;
    const [r1, r2] = await Promise.all([
      reconfirmXStockIssuerStatus({
        xstockSymbol: 'NVDAx',
        now: nowFn,
        xstockAssetCache: caches.xstockAssetCache,
        xstockStatusCache: caches.xstockStatusCache,
        xstocksBreaker: caches.xstocksBreaker,
      }),
      reconfirmXStockIssuerStatus({
        xstockSymbol: 'NVDAx',
        now: nowFn,
        xstockAssetCache: caches.xstockAssetCache,
        xstockStatusCache: caches.xstockStatusCache,
        xstocksBreaker: caches.xstocksBreaker,
      }),
    ]);
    expect(assetHits).toBe(2);
    expect(statusHits).toBe(2);
    expect(r1.tradingStatus).toBe('CONFIRMED_HALTED');
    expect(r1.confirmedHalted).toBe(true);
    expect(r1.marketSession).toBe('CLOSED');
    expect(r1.assetObservedAtMs).toBe(RTH_MS + 5_000);
    expect(r1.statusObservedAtMs).toBe(RTH_MS + 5_000);
    expect(r2.tradingStatus).toBe('CONFIRMED_HALTED');
  });
});
