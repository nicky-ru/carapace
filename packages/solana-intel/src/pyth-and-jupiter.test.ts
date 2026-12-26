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
import {
  type PythFeedMetadata,
  type PythMarketHoursSnapshot,
  type XStockTradingSession,
  detectXStock,
  evaluatePythEquitySnapshot,
  fetchPythEquityPeg,
  resolveScaledUiMultiplier,
} from './pyth-equity.js';
import { SPL_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './solana-rpc.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const FEE_ATA = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('pyth-equity xStocks detection and Hermes v2 peg evaluation', () => {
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
        gtVerified: true,
        categories: [],
        isRwaCatalogMatch: false,
        metadataUri: null,
      }),
    ).toEqual({ isXStock: true, underlyingTicker: 'TSLA' });

    // Vanity Xs... mint with spoofed backed.fi metadataUri must NOT bypass strict RWA pinning
    expect(
      detectXStock({
        mint: 'XsDo1111111111111111111111111111111111111111',
        symbol: 'AAPLx',
        gtVerified: true,
        categories: ['Tokenized Stocks'],
        isRwaCatalogMatch: false,
        metadataUri: 'https://xstocks-metadata.backed.fi/AAPLx.json',
      }),
    ).toEqual({ isXStock: false, underlyingTicker: null });

    // Exact CoinGecko RWA catalog contract match is accepted
    expect(
      detectXStock({
        mint: 'XsDo1111111111111111111111111111111111111111',
        symbol: 'AAPLx',
        gtVerified: true,
        categories: [],
        isRwaCatalogMatch: true,
        metadataUri: null,
      }),
    ).toEqual({ isXStock: true, underlyingTicker: 'AAPL' });

    // Unverified scam token calling itself AAPLx without RWA provenance must NOT bypass trap rules
    expect(
      detectXStock({
        mint: 'Scam1111111111111111111111111111111111111111',
        symbol: 'AAPLx',
        gtVerified: false,
        categories: [],
        isRwaCatalogMatch: false,
        metadataUri: null,
      }),
    ).toEqual({ isXStock: false, underlyingTicker: null });
  });

  it('distinguishes FRESH, STALE, wide confidence, UNAVAILABLE, and HTTP 401 without masking null prices', async () => {
    const nowSec = 1_765_800_000;
    const baseFeed = {
      id: 'b1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593',
      market_hours: { is_open: true },
      attributes: {
        symbol: 'Equity.US.NVDA/USD',
        display_symbol: 'NVDA',
        asset_type: 'Equity',
        base: null,
        quote_currency: 'USD',
      },
    };

    const fresh = evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      dexPriceUsd1e8: 12_510_000_000n, // $125.10 (+8 bps vs $125.00)
      rawSnapshot: {
        feed: baseFeed,
        latest: {
          parsed: [
            {
              id: 'b1073854',
              price: {
                price: '12500000',
                conf: '10000', // 8 bps
                expo: -5,
                publish_time: nowSec - 15,
              },
            },
          ],
        },
      },
      nowUnixSeconds: nowSec,
    });
    expect(fresh.referenceStatus).toBe('FRESH');
    expect(fresh.marketSession).toBe('REGULAR');
    expect(fresh.xstockTradingOpen).toBe(true);
    expect(fresh.ageSeconds).toBe(15);
    expect(fresh.spreadBps).toBe(8);
    expect(fresh.spreadLabel).toBe('COMPUTED');

    const staleAge = evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      dexPriceUsd1e8: 12_500_000_000n,
      rawSnapshot: {
        feed: baseFeed,
        latest: {
          parsed: [
            {
              price: {
                price: '12500000',
                conf: '10000',
                expo: -5,
                publish_time: nowSec - 1200,
              },
            },
          ],
        },
      },
      nowUnixSeconds: nowSec,
    });
    expect(staleAge.referenceStatus).toBe('STALE');
    expect(staleAge.ageSeconds).toBe(1200);

    const wideConf = evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      dexPriceUsd1e8: 12_500_000_000n,
      rawSnapshot: {
        feed: baseFeed,
        latest: {
          parsed: [
            {
              price: {
                price: '12500000',
                conf: '100000', // 80 bps > 50 bps
                expo: -5,
                publish_time: nowSec - 10,
              },
            },
          ],
        },
      },
      nowUnixSeconds: nowSec,
    });
    expect(wideConf.referenceStatus).toBe('STALE');
    expect(wideConf.confidenceRatioBps).toBe(80n);

    // Pre-market TSLAx: regular hours closed, 24/5 extended open, fresh Pyth price -> FRESH + EXTENDED
    const preMarketUnix = Math.floor(
      Date.parse('2026-12-22T11:49:11.484Z') / 1000,
    );
    const freshExtended = evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'TSLA',
      dexPriceUsd1e8: 38_893_930_435n,
      rawSnapshot: {
        feed: { ...baseFeed, market_hours: { is_open: false } },
        latest: {
          parsed: [
            {
              price: {
                price: '38832303',
                conf: '10000',
                expo: -5,
                publish_time: preMarketUnix,
              },
            },
          ],
        },
      },
      xstockSession: {
        marketSession: 'EXTENDED',
        xstockTradingOpen: true,
        isTradingHalted: false,
        tradingHoursMode: 'TwentyFourFive',
        sourceUrl: 'https://api.xstocks.fi/api/v2/public/assets/TSLAx',
      },
      nowUnixSeconds: preMarketUnix,
    });
    expect(freshExtended.referenceStatus).toBe('FRESH');
    expect(freshExtended.marketSession).toBe('EXTENDED');
    expect(freshExtended.xstockTradingOpen).toBe(true);
    expect(freshExtended.ageSeconds).toBe(0);
    expect(freshExtended.spreadBps).toBe(15);

    // HTTP 401 live fallback must degrade cleanly to UNAVAILABLE (never STALE) and never send PYTH_API_KEY to xstocks.fi
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          const headers = (init?.headers ?? {}) as Record<string, string>;
          if (url.startsWith('https://api.xstocks.fi/')) {
            expect(headers.Authorization).toBeUndefined();
            return jsonResponse({
              isTradingHalted: false,
              trading: {
                tradingHoursMode: 'TwentyFourFive',
                isTradingHalted: false,
                currentPeriod: 'extended',
                openNow: true,
              },
            });
          }
          if (url.includes('/price_feeds')) {
            return jsonResponse([
              { ...baseFeed, market_hours: { is_open: false } },
            ]);
          }
          expect(headers.Authorization).toBe('Bearer pyth-test-token');
          return jsonResponse({ error: 'unauthorized' }, 401);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      const unavailable = await fetchPythEquityPeg(
        { isXStock: true, underlyingTicker: 'NVDA' },
        12_500_000_000n,
        {
          pythApiKey: 'pyth-test-token',
          xstockSymbol: 'NVDAx',
          feedCache: new SwrCache(),
          marketHoursCache: new SwrCache(),
          latestCache: new SwrCache(),
          xstockSessionCache: new SwrCache(),
          nowUnixSeconds: preMarketUnix,
        },
      );
      expect(unavailable.referenceStatus).toBe('UNAVAILABLE');
      expect(unavailable.marketSession).toBe('EXTENDED');
      expect(unavailable.xstockTradingOpen).toBe(true);
      expect(unavailable.unavailableReason).toBe('AUTH_REQUIRED');
      expect(unavailable.unavailableHttpStatus).toBe(401);
      expect(unavailable.spreadBps).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).not.toContain(
        'pyth-test-token',
      );
    } finally {
      warnSpy.mockRestore();
    }

    // Recorded HTTP 401 snapshot with is_open === false -> UNAVAILABLE (never masked as STALE)
    const recorded401 = evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      dexPriceUsd1e8: 12_500_000_000n,
      rawSnapshot: {
        feed: { ...baseFeed, market_hours: { is_open: false } },
        latest: { httpStatus: 401, error: { rawText: 'unauthorized' } },
      },
      nowUnixSeconds: preMarketUnix,
    });
    expect(recorded401.referenceStatus).toBe('UNAVAILABLE');
    expect(recorded401.marketSession).toBe('EXTENDED');
    expect(recorded401.unavailableReason).toBe('AUTH_REQUIRED');
    expect(recorded401.unavailableHttpStatus).toBe(401);

    expect(
      evaluatePythEquitySnapshot({
        isXStock: true,
        underlyingTicker: 'NVDA',
        dexPriceUsd1e8: 12_500_000_000n,
        rawSnapshot: {
          feed: { id: 'b1073854', market_hours: null },
          latest: null,
        },
        nowUnixSeconds: nowSec,
      }).referenceStatus,
    ).toBe('UNAVAILABLE');
  });

  it('derives deterministic America/New_York 24/5 fallback sessions and honors xStocks trading halts', async () => {
    const schedule =
      'America/New_York;0930-1600,0930-1600,0930-1600,0930-1600,0930-1600,C,C;1225/C';
    const evalAt = (iso: string, isOpen: boolean) =>
      evaluatePythEquitySnapshot({
        isXStock: true,
        underlyingTicker: 'TSLA',
        dexPriceUsd1e8: 38_800_000_000n,
        rawSnapshot: {
          feed: {
            id: '16dad506',
            market_hours: { is_open: isOpen },
            attributes: { schedule },
          },
          latest: {
            parsed: [
              {
                price: {
                  price: '38800000',
                  conf: '10000',
                  expo: -5,
                  publish_time: Math.floor(Date.parse(iso) / 1000),
                },
              },
            ],
          },
        },
        nowUnixSeconds: Math.floor(Date.parse(iso) / 1000),
      });

    // Tuesday 06:49 EST -> EXTENDED
    expect(evalAt('2026-12-22T11:49:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'EXTENDED',
      xstockTradingOpen: true,
    });
    // Tuesday 03:20 EST -> OVERNIGHT
    expect(evalAt('2026-12-15T08:20:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'OVERNIGHT',
      xstockTradingOpen: true,
    });
    // Saturday 10:00 EST -> CLOSED
    expect(evalAt('2026-12-19T15:00:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'CLOSED',
      xstockTradingOpen: false,
    });
    // Sunday 10:00 EST -> CLOSED
    expect(evalAt('2026-12-20T15:00:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'CLOSED',
      xstockTradingOpen: false,
    });
    // Sunday 20:30 EST -> OVERNIGHT
    expect(evalAt('2026-12-21T01:30:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'OVERNIGHT',
      xstockTradingOpen: true,
    });
    // Christmas holiday 1225/C (Friday) -> CLOSED
    expect(evalAt('2026-12-25T15:00:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'CLOSED',
      xstockTradingOpen: false,
    });
    // Weekday regular hours with is_open: false -> CLOSED
    expect(evalAt('2026-12-22T16:00:00Z', false)).toMatchObject({
      referenceStatus: 'FRESH',
      marketSession: 'CLOSED',
      xstockTradingOpen: false,
    });

    // Halted xStock via api.xstocks.fi -> CLOSED + isTradingHalted: true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.xstocks.fi/')) {
          return jsonResponse({
            isTradingHalted: true,
            trading: {
              tradingHoursMode: 'TwentyFourFive',
              isTradingHalted: true,
              currentPeriod: 'market',
              openNow: false,
            },
          });
        }
        return jsonResponse([], 500);
      }),
    );
    const halted = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      12_500_000_000n,
      {
        xstockSymbol: 'NVDAx',
        feedCache: new SwrCache(),
        marketHoursCache: new SwrCache(),
        latestCache: new SwrCache(),
        xstockSessionCache: new SwrCache(),
        nowUnixSeconds: Math.floor(Date.parse('2026-12-22T16:00:00Z') / 1000),
      },
    );
    expect(halted.marketSession).toBe('CLOSED');
    expect(halted.isTradingHalted).toBe(true);
    expect(halted.xstockTradingOpen).toBe(false);
    expect(halted.referenceStatus).toBe('UNAVAILABLE');
  });

  it('does not negatively cache failed Pyth price fetches, stays resilient for pinned feeds, and refreshes market_hours after boundary', async () => {
    const nowSec = Math.floor(Date.parse('2026-12-22T11:49:11Z') / 1000);
    const nvdaFeedId =
      'b1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593';
    const feedCache = new SwrCache<never>();
    const marketHoursCache = new SwrCache<never>();
    const latestCache = new SwrCache<unknown>();
    const xstockSessionCache = new SwrCache<never>();

    let latestCalls = 0;
    let feedCalls = 0;
    let isOpenFlag = false;
    const nextOpenUnix = nowSec + 100;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/price_feeds')) {
        feedCalls++;
        if (feedCalls === 1) {
          return jsonResponse({ error: 'timeout' }, 503);
        }
        return jsonResponse([
          {
            id: nvdaFeedId,
            market_hours: {
              is_open: isOpenFlag,
              next_open: isOpenFlag ? null : nextOpenUnix,
              next_close: isOpenFlag ? nextOpenUnix + 23_400 : null,
            },
            attributes: {
              asset_type: 'Equity',
              base: null,
              quote_currency: 'USD',
              symbol: 'Equity.US.NVDA/USD',
            },
          },
        ]);
      }
      if (url.includes('/updates/price/latest')) {
        latestCalls++;
        if (latestCalls === 1 || latestCalls === 2) {
          return jsonResponse({ error: 'upstream error' }, 500);
        }
        return jsonResponse({
          parsed: [
            {
              id: nvdaFeedId,
              price: {
                price: '12500000',
                conf: '10000',
                expo: -5,
                publish_time: nowSec,
              },
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 1st call: /price_feeds fails AND /latest fails (primary + mirror)
      const first = await fetchPythEquityPeg(
        { isXStock: true, underlyingTicker: 'NVDA' },
        12_510_000_000n,
        {
          feedCache,
          marketHoursCache,
          latestCache,
          xstockSessionCache,
          nowUnixSeconds: nowSec,
        },
      );
      expect(first.referenceStatus).toBe('UNAVAILABLE');
      expect(first.unavailableReason).toBe('HTTP_ERROR');

      // 2nd immediate call: NOT negatively cached, returns FRESH with pinned feed
      const second = await fetchPythEquityPeg(
        { isXStock: true, underlyingTicker: 'NVDA' },
        12_510_000_000n,
        {
          feedCache,
          marketHoursCache,
          latestCache,
          xstockSessionCache,
          nowUnixSeconds: nowSec,
        },
      );
      expect(second.referenceStatus).toBe('FRESH');
      expect(second.marketSession).toBe('EXTENDED');
      expect(second.spreadBps).toBe(8);

      // 3rd call after next_open boundary: market_hours refreshes without waiting 24h
      isOpenFlag = true;
      const third = await fetchPythEquityPeg(
        { isXStock: true, underlyingTicker: 'NVDA' },
        12_510_000_000n,
        {
          feedCache,
          marketHoursCache,
          latestCache,
          xstockSessionCache,
          nowUnixSeconds: nextOpenUnix + 1,
        },
      );
      expect(third.referenceStatus).toBe('FRESH');
      expect(third.marketSession).toBe('REGULAR');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('resolves a TSLA equity feed from Hermes price_feeds and computes BigInt spread', async () => {
    const nowSec = Math.floor(Date.parse('2026-12-22T11:49:11Z') / 1000);
    const tslaFeedId =
      '16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v2/price_feeds?query=TSLA&asset_type=equity')) {
        return jsonResponse([
          {
            id: 'e6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0',
            market_hours: { is_open: false },
            attributes: {
              asset_type: 'Equity',
              base: null,
              quote_currency: 'USD',
              symbol: 'Equity.Index.TSLA/USD',
              display_symbol: 'TSLA',
            },
          },
          {
            id: tslaFeedId,
            market_hours: { is_open: false },
            attributes: {
              asset_type: 'Equity',
              base: 'TSLA',
              quote_currency: 'USD',
              symbol: 'Equity.US.TSLA/USD',
              display_symbol: 'TSLA',
            },
          },
        ]);
      }
      if (url.includes('/updates/price/latest')) {
        expect(url).toContain(tslaFeedId);
        return jsonResponse({
          parsed: [
            {
              id: tslaFeedId,
              price: {
                price: '12500000',
                conf: '10000',
                expo: -5,
                publish_time: nowSec - 15,
              },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    const peg = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      12_510_000_000n,
      {
        feedCache: new SwrCache(),
        marketHoursCache: new SwrCache(),
        latestCache: new SwrCache(),
        xstockSessionCache: new SwrCache(),
        nowUnixSeconds: nowSec,
        timeoutMs: 3_000,
      },
    );

    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).includes(
          '/v2/price_feeds?query=TSLA&asset_type=equity',
        ),
      ),
    ).toBe(true);
    expect(peg.referenceStatus).toBe('FRESH');
    expect(peg.marketSession).toBe('EXTENDED');
    expect(peg.spreadBps).toBe(8);
    expect(peg.spreadLabel).toBe('COMPUTED');
    expect(peg.referenceSourceUrl).toContain(tslaFeedId);
    expect(peg.underlyingTicker).toBe('TSLA');
  });

  it('returns UNAVAILABLE gracefully when Hermes has no equity feed for a pre-IPO xStock like SPCX', async () => {
    const fetchMock = vi.fn(async () => jsonResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    const peg = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'SPCX' },
      15_071_000_000n,
      {
        feedCache: new SwrCache(),
        marketHoursCache: new SwrCache(),
        latestCache: new SwrCache(),
        xstockSessionCache: new SwrCache(),
        nowUnixSeconds: 1_765_800_000,
      },
    );

    expect(peg.isXStock).toBe(true);
    expect(peg.underlyingTicker).toBe('SPCX');
    expect(peg.referenceStatus).toBe('UNAVAILABLE');
    expect(peg.unavailableReason).toBe('NO_FEED');
    expect(peg.spreadBps).toBeNull();
    expect(peg.spreadLabel).toBeNull();
    expect(peg.referenceSourceUrl).toBe(
      'https://hermes.pyth.network/v2/price_feeds',
    );
  });

  it('prefers Equity.US.{TICKER}/USD over Equity.Index.{TICKER}/USD for non-seeded tickers', async () => {
    const nowSec = 1_765_800_000;
    const usFeedId =
      '8a593d6edde7a3095213c88116d8840d01e93c2ddeb800bc891772eb8b93bb94';
    const indexFeedId =
      '2dbfb1791e75725227a90dbd23c6bdd83b80cc9d13011973c948b6aeacdf17b9';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v2/price_feeds?query=SPCX&asset_type=equity')) {
        return jsonResponse([
          {
            id: indexFeedId,
            market_hours: { is_open: false },
            attributes: {
              asset_type: 'Equity',
              base: null,
              quote_currency: 'USD',
              symbol: 'Equity.Index.SPCX/USD',
            },
          },
          {
            id: usFeedId,
            market_hours: { is_open: true },
            attributes: {
              asset_type: 'Equity',
              base: null,
              quote_currency: 'USD',
              symbol: 'Equity.US.SPCX/USD',
            },
          },
        ]);
      }
      if (url.includes('/updates/price/latest')) {
        expect(url).toContain(usFeedId);
        return jsonResponse({
          parsed: [
            {
              id: usFeedId,
              price: {
                price: '15000000',
                conf: '10000',
                expo: -5,
                publish_time: nowSec - 10,
              },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    const peg = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'SPCX' },
      15_075_000_000n, // $150.75 vs $150.00 = +50 bps
      {
        feedCache: new SwrCache(),
        marketHoursCache: new SwrCache(),
        latestCache: new SwrCache(),
        xstockSessionCache: new SwrCache(),
        nowUnixSeconds: nowSec,
      },
    );

    expect(peg.referenceStatus).toBe('FRESH');
    expect(peg.marketSession).toBe('REGULAR');
    expect(peg.spreadBps).toBe(50);
    expect(peg.referenceSourceUrl).toContain(usFeedId);
    expect(peg.referenceSourceUrl).not.toContain(indexFeedId);
  });

  it('does not cache transient Pyth Hermes HTTP 503 failures in feedCache or latestCache', async () => {
    const nowSec = 1_765_800_000;
    const feedId =
      '16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1';
    const feedCache = new SwrCache<PythFeedMetadata | null>();
    const marketHoursCache = new SwrCache<PythMarketHoursSnapshot>();
    const latestCache = new SwrCache<unknown>();
    const xstockSessionCache = new SwrCache<XStockTradingSession>();

    let failFeed = true;
    let failLatest = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/price_feeds')) {
          return failFeed
            ? jsonResponse({ error: 'service unavailable' }, 503)
            : jsonResponse([
                {
                  id: feedId,
                  market_hours: { is_open: true },
                  attributes: {
                    asset_type: 'Equity',
                    base: null,
                    quote_currency: 'USD',
                    symbol: 'Equity.US.TSLA/USD',
                  },
                },
              ]);
        }
        if (url.includes('/updates/price/latest')) {
          return failLatest
            ? jsonResponse({ error: 'service unavailable' }, 503)
            : jsonResponse({
                parsed: [
                  {
                    id: feedId,
                    price: {
                      price: '40000000',
                      conf: '10000',
                      expo: -5,
                      publish_time: nowSec - 5,
                    },
                  },
                ],
              });
        }
        return jsonResponse({}, 404);
      }),
    );

    const cacheOpts = {
      feedCache,
      marketHoursCache,
      latestCache,
      xstockSessionCache,
      nowUnixSeconds: nowSec,
    };

    // 1. Feed outage -> UNAVAILABLE, NOT cached in feedCache
    const first = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      cacheOpts,
    );
    expect(first.referenceStatus).toBe('UNAVAILABLE');

    // 2. Feed recovers, latest price still 503 -> UNAVAILABLE, NOT cached in latestCache
    failFeed = false;
    const second = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      cacheOpts,
    );
    expect(second.referenceStatus).toBe('UNAVAILABLE');

    // 3. Latest price recovers -> immediately returns FRESH
    failLatest = false;
    const third = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'TSLA' },
      40_000_000_000n,
      cacheOpts,
    );
    expect(third.referenceStatus).toBe('FRESH');
    expect(third.spreadBps).toBe(0);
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
});

describe('jupiter-v2 /order simulation, /build fees, and memo-receipt v0 serialization', () => {
  it('links to the exit pair for a SOL-funded round trip', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ outAmount: '500000000' }))
        .mockResolvedValueOnce(jsonResponse({ outAmount: '99850000' })),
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
          inAmount: '100000000',
          outAmount: '500000000',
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
    const zeroFeePayload = await fetchJupiterBuildPayload({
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
    });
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
