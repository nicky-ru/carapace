import { SwrCache } from '@carapace/agent-core';
import {
  MEMO_PROGRAM_ID,
  USDC_MINT,
  WSOL_MINT,
  formatMemoReceipt,
} from '@carapace/schemas';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchJupiterBuildPayload,
  simulateRoundTripOrder,
} from './jupiter-v2.js';
import {
  SOLANA_MAX_TRANSACTION_BYTES,
  assembleMemoOnlyTransaction,
  assembleSwapWithMemoTransaction,
  buildMemoInstruction,
  canonicalizeJson,
  computeAuditHash,
} from './memo-receipt.js';
import {
  detectXStock,
  evaluatePythEquitySnapshot,
  fetchPythEquityPeg,
  resolveScaledUiMultiplier,
} from './pyth-equity.js';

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

  it('distinguishes FRESH, STALE_OFF_HOURS, wide confidence, peg dislocation, and HTTP 401 UNAVAILABLE', async () => {
    const nowSec = 1_765_800_000;
    const baseFeed = {
      id: 'b1073854',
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
    expect(staleAge.referenceStatus).toBe('STALE_OFF_HOURS');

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
    expect(wideConf.referenceStatus).toBe('STALE_OFF_HOURS');

    const offHours = evaluatePythEquitySnapshot({
      isXStock: true,
      underlyingTicker: 'NVDA',
      dexPriceUsd1e8: 12_800_000_000n, // +240 bps
      rawSnapshot: {
        feed: { ...baseFeed, market_hours: { is_open: false } },
        latest: {
          parsed: [
            {
              price: {
                price: '12500000',
                conf: '10000',
                expo: -5,
                publish_time: nowSec - 10,
              },
            },
          ],
        },
      },
      nowUnixSeconds: nowSec,
    });
    expect(offHours.referenceStatus).toBe('STALE_OFF_HOURS');
    expect(offHours.spreadBps).toBe(240);

    // HTTP 401 live fallback must degrade cleanly without throwing
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/price_feeds')) {
          return jsonResponse([baseFeed]);
        }
        const headers = (init?.headers ?? {}) as Record<string, string>;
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
        feedCache: new SwrCache(),
        latestCache: new SwrCache(),
        nowUnixSeconds: nowSec,
      },
    );
    expect(unavailable.referenceStatus).toBe('UNAVAILABLE');
    expect(unavailable.spreadBps).toBeNull();

    // Option A: HTTP 401 on /latest while market_hours.is_open === false -> STALE_OFF_HOURS
    const offHours401Fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/price_feeds')) {
        return jsonResponse([
          { ...baseFeed, market_hours: { is_open: false } },
        ]);
      }
      return jsonResponse({ error: 'unauthorized' }, 401);
    });
    vi.stubGlobal('fetch', offHours401Fetch);
    const offHours401 = await fetchPythEquityPeg(
      { isXStock: true, underlyingTicker: 'NVDA' },
      12_500_000_000n,
      {
        feedCache: new SwrCache(),
        latestCache: new SwrCache(),
        nowUnixSeconds: nowSec,
      },
    );
    expect(offHours401.referenceStatus).toBe('STALE_OFF_HOURS');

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

  it('resolves a TSLA equity feed from Hermes price_feeds and computes BigInt spread', async () => {
    const nowSec = 1_765_800_000;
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
        latestCache: new SwrCache(),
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
    expect(peg.referenceStatus).toBe('STALE_OFF_HOURS');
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
        latestCache: new SwrCache(),
        nowUnixSeconds: 1_765_800_000,
      },
    );

    expect(peg.isXStock).toBe(true);
    expect(peg.underlyingTicker).toBe('SPCX');
    expect(peg.referenceStatus).toBe('UNAVAILABLE');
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
        latestCache: new SwrCache(),
        nowUnixSeconds: nowSec,
      },
    );

    expect(peg.referenceStatus).toBe('FRESH');
    expect(peg.spreadBps).toBe(50);
    expect(peg.referenceSourceUrl).toContain(usFeedId);
    expect(peg.referenceSourceUrl).not.toContain(indexFeedId);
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

    // 1. Hackathon mode: 0 bps, no platformFeeBps, no feeAccount, no payer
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
    expect(buildUrls[0]).toContain('maxBytes=1020');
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

    // 3. Uninitialized ATA guard waives fee cleanly & includeMemoReceipt=false uses maxBytes=1080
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
    expect(buildUrls[2]).toContain('maxBytes=1080');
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
