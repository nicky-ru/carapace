import {
  MEMO_PROGRAM_ID,
  type SafeRouteFeeResolution,
  USDC_MINT,
  WSOL_MINT,
} from '@carapace/schemas';
import { describe, expect, it, vi } from 'vitest';
import {
  type JupiterBuildPayload,
  fetchJupiterBuildPayload,
  parseJupiterBuildPayload,
  parseJupiterRoundTripRaw,
  simulateRoundTripOrder,
} from './jupiter-v2.js';
import { USDT_MINT } from './rwa-registry.js';
import {
  resolveEquityPriceCheckReason,
  validateFinalSwapBuildTerms,
} from './swap-terms.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const SPYX_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
const SNDKX_MINT = 'Xswbpc8UqU6e1j9QZEWCjBMjyvz4twqD7PCy6j2e7jj';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const BLOCKHASH = '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw';

const ZERO_FEE: SafeRouteFeeResolution = {
  protocolFeeBps: 0,
  feeAccount: null,
  reason: 'HACKATHON_FEE_ZERO',
  notice: '0 bps',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    inputMint: USDC_MINT,
    outputMint: NVDAX_MINT,
    inAmount: '100000000',
    outAmount: '100000000',
    swapMode: 'ExactIn',
    router: 'metis',
    ...overrides,
  };
}

function makeReverseOrder(overrides: Record<string, unknown> = {}) {
  return {
    inputMint: NVDAX_MINT,
    outputMint: USDC_MINT,
    inAmount: '100000000',
    outAmount: '99850000',
    swapMode: 'ExactIn',
    router: 'metis',
    ...overrides,
  };
}

function makeRawBuild(overrides: Record<string, unknown> = {}) {
  return {
    inputMint: USDC_MINT,
    outputMint: NVDAX_MINT,
    inAmount: '100000000',
    outAmount: '100000000',
    otherAmountThreshold: '99500000',
    priceImpactPct: '0.0001',
    router: 'Metis',
    slot: 481739999,
    transactionVersion: 0,
    computeBudgetInstructions: [],
    setupInstructions: [],
    otherInstructions: [],
    swapInstruction: {
      programId: MEMO_PROGRAM_ID,
      accounts: [{ pubkey: TAKER_WALLET, isSigner: true, isWritable: false }],
      data: Buffer.from('swap-ix').toString('base64'),
    },
    addressesByLookupTableAddress: {},
    blockhashWithMetadata: {
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 481740500,
    },
    ...overrides,
  };
}

function makeTermsPayload(
  overrides: Partial<
    Pick<
      JupiterBuildPayload,
      | 'inputMint'
      | 'outputMint'
      | 'inAmount'
      | 'outAmount'
      | 'minOutAmount'
      | 'effectiveSlippageBps'
    >
  > = {},
) {
  return {
    inputMint: USDC_MINT,
    outputMint: NVDAX_MINT,
    inAmount: '100000000',
    outAmount: '100000000',
    minOutAmount: '99500000',
    effectiveSlippageBps: 150,
    ...overrides,
  };
}

describe('jupiter-v2 round-trip reverse-order validation (#79)', () => {
  it('accepts a valid reverse exit order and computes roundTripLossBps', () => {
    const result = parseJupiterRoundTripRaw({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      inputAmountAtomic: '100000000',
      entryRaw: makeOrder(),
      exitRaw: makeReverseOrder(),
    });
    expect(result.entryStatus).toBe('VALID');
    expect(result.exitStatus).toBe('VALID');
    expect(result.entryMatchesRequest).toBe(true);
    expect(result.exitMatchesRequest).toBe(true);
    expect(result.entryRouteAvailable).toBe(true);
    expect(result.exitRouteAvailable).toBe(true);
    expect(result.exitOutAmountAtomic).toBe('99850000');
    expect(result.roundTripLossBps).toBe(15);
    expect(result.degraded).toBe(false);
  });

  it.each([
    {
      label: 'wrong inputMint',
      exitRaw: makeReverseOrder({ inputMint: WSOL_MINT }),
    },
    {
      label: 'wrong outputMint',
      exitRaw: makeReverseOrder({ outputMint: USDT_MINT }),
    },
    {
      label: 'wrong inAmount',
      exitRaw: makeReverseOrder({ inAmount: '99999999' }),
    },
    {
      label: 'numeric inAmount',
      exitRaw: makeReverseOrder({ inAmount: 100000000 }),
    },
    {
      label: 'numeric outAmount',
      exitRaw: makeReverseOrder({ outAmount: 99850000 }),
    },
    { label: 'zero outAmount', exitRaw: makeReverseOrder({ outAmount: '0' }) },
    {
      label: 'negative outAmount',
      exitRaw: makeReverseOrder({ outAmount: '-1' }),
    },
    {
      label: 'swapMode ExactOut',
      exitRaw: makeReverseOrder({ swapMode: 'ExactOut' }),
    },
    { label: 'empty swapMode', exitRaw: makeReverseOrder({ swapMode: '' }) },
    { label: 'null swapMode', exitRaw: makeReverseOrder({ swapMode: null }) },
    {
      label: 'missing inputMint',
      exitRaw: (() => {
        const { inputMint: _, ...rest } = makeReverseOrder();
        return rest;
      })(),
    },
    {
      label: 'missing outputMint',
      exitRaw: (() => {
        const { outputMint: _, ...rest } = makeReverseOrder();
        return rest;
      })(),
    },
    {
      label: 'missing inAmount',
      exitRaw: (() => {
        const { inAmount: _, ...rest } = makeReverseOrder();
        return rest;
      })(),
    },
    {
      label: 'missing outAmount',
      exitRaw: (() => {
        const { outAmount: _, ...rest } = makeReverseOrder();
        return rest;
      })(),
    },
    { label: 'non-object string', exitRaw: 'invalid' },
    { label: 'array payload', exitRaw: [] },
  ])('marks exit INVALID_RESPONSE for $label', ({ exitRaw }) => {
    const result = parseJupiterRoundTripRaw({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      inputAmountAtomic: '100000000',
      entryRaw: makeOrder(),
      exitRaw,
    });
    expect(result.entryStatus).toBe('VALID');
    expect(result.exitStatus).toBe('INVALID_RESPONSE');
    expect(result.exitMatchesRequest).toBe(false);
    expect(result.entryRouteAvailable).toBe(true);
    expect(result.exitRouteAvailable).toBe(false);
    expect(result.exitOutAmountAtomic).toBeNull();
    expect(result.roundTripLossBps).toBeNull();
    expect(result.degraded).toBe(false);
  });

  it('distinguishes NO_ROUTE from TIMEOUT_OR_DEGRADED on exit', () => {
    const noRoute = parseJupiterRoundTripRaw({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      inputAmountAtomic: '100000000',
      entryRaw: makeOrder(),
      exitRaw: { errorCode: 'NO_ROUTE', errorMessage: 'No sell route' },
    });
    expect(noRoute.exitStatus).toBe('NO_ROUTE');
    expect(noRoute.exitMatchesRequest).toBe(false);
    expect(noRoute.exitRouteAvailable).toBe(false);
    expect(noRoute.roundTripLossBps).toBeNull();
    expect(noRoute.degraded).toBe(false);

    const degradedLegacy = parseJupiterRoundTripRaw({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      inputAmountAtomic: '100000000',
      entryRaw: makeOrder(),
      exitRaw: null,
      degraded: true,
    });
    expect(degradedLegacy.entryStatus).toBe('VALID');
    expect(degradedLegacy.exitStatus).toBe('TIMEOUT_OR_DEGRADED');
    expect(degradedLegacy.exitMatchesRequest).toBe(false);
    expect(degradedLegacy.exitRouteAvailable).toBe(false);
    expect(degradedLegacy.roundTripLossBps).toBeNull();
    expect(degradedLegacy.degraded).toBe(true);

    const entryDegraded = parseJupiterRoundTripRaw({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      inputAmountAtomic: '100000000',
      entryRaw: null,
      exitRaw: null,
      degraded: true,
    });
    expect(entryDegraded.entryStatus).toBe('TIMEOUT_OR_DEGRADED');
    expect(entryDegraded.entryRouteAvailable).toBe(false);
    expect(entryDegraded.exitRouteAvailable).toBe(false);
    expect(entryDegraded.degraded).toBe(true);
  });

  it('short-circuits simulateRoundTripOrder without calling exit on entry failure and classifies exit HTTP errors', async () => {
    const entry500 = vi.fn(async () =>
      jsonResponse({ error: 'Upstream unavailable' }, 500),
    );
    vi.stubGlobal('fetch', entry500);
    const degradedEntry = await simulateRoundTripOrder({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      amountAtomic: '100000000',
    });
    expect(entry500).toHaveBeenCalledTimes(1);
    expect(degradedEntry.entryStatus).toBe('TIMEOUT_OR_DEGRADED');
    expect(degradedEntry.degraded).toBe(true);

    const entry400NoError = vi.fn(async () => jsonResponse(makeOrder(), 400));
    vi.stubGlobal('fetch', entry400NoError);
    const rejectedEntry = await simulateRoundTripOrder({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      amountAtomic: '100000000',
    });
    expect(entry400NoError).toHaveBeenCalledTimes(1);
    expect(rejectedEntry.entryStatus).toBe('NO_ROUTE');
    expect(rejectedEntry.entryRouteAvailable).toBe(false);
    expect(rejectedEntry.degraded).toBe(false);

    const entryInvalid = vi.fn(async () =>
      jsonResponse(makeOrder({ outAmount: '0' }), 200),
    );
    vi.stubGlobal('fetch', entryInvalid);
    const invalidEntry = await simulateRoundTripOrder({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      amountAtomic: '100000000',
    });
    expect(entryInvalid).toHaveBeenCalledTimes(1);
    expect(invalidEntry.entryStatus).toBe('INVALID_RESPONSE');
    expect(invalidEntry.entryRouteAvailable).toBe(false);
    expect(invalidEntry.degraded).toBe(false);

    const exit503 = vi.fn(async (input: RequestInfo | URL) => {
      const parsed = new URL(
        typeof input === 'string' ? input : input.toString(),
      );
      if (parsed.searchParams.get('outputMint') === NVDAX_MINT) {
        return jsonResponse(makeOrder());
      }
      return jsonResponse({ error: 'rate limit' }, 503);
    });
    vi.stubGlobal('fetch', exit503);
    const degradedExit = await simulateRoundTripOrder({
      inputMint: USDC_MINT,
      targetMint: NVDAX_MINT,
      amountAtomic: '100000000',
    });
    expect(exit503).toHaveBeenCalledTimes(2);
    expect(degradedExit.entryStatus).toBe('VALID');
    expect(degradedExit.exitStatus).toBe('TIMEOUT_OR_DEGRADED');
    expect(degradedExit.exitMatchesRequest).toBe(false);
    expect(degradedExit.roundTripLossBps).toBeNull();
    expect(degradedExit.degraded).toBe(true);
  });
});

describe('jupiter-v2 /build parsing without fabrication (#78)', () => {
  it('returns minOutAmount: null when otherAmountThreshold is absent and preserves missing mints on fetch', async () => {
    const { otherAmountThreshold: _omitMin, ...noMinRaw } = makeRawBuild();
    const parsedV0 = parseJupiterBuildPayload(noMinRaw, ZERO_FEE, 150, 0);
    expect(parsedV0.minOutAmount).toBeNull();
    expect(parsedV0.transactionVersion).toBe(0);

    const {
      inputMint: _i,
      outputMint: _o,
      otherAmountThreshold: _m,
      ...missingMintsV1
    } = makeRawBuild({ transactionVersion: 1 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(missingMintsV1)),
    );
    const fetchedV1 = await fetchJupiterBuildPayload({
      inputMint: USDC_MINT,
      outputMint: NVDAX_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 150,
      maxAllowedSlippageBps: 150,
      tier: 'CORE',
      feeConfig: { hackathonFeeZero: true },
      transactionVersion: 1,
    });
    expect(fetchedV1.transactionVersion).toBe(1);
    expect(fetchedV1.inputMint).toBeNull();
    expect(fetchedV1.outputMint).toBeNull();
    expect(fetchedV1.minOutAmount).toBeNull();
  });
});

describe('validateFinalSwapBuildTerms (#78)', () => {
  const baseRequest = {
    inputMint: USDC_MINT,
    outputMint: NVDAX_MINT,
    amountAtomic: '100000000',
  };

  const baseExecuteInput = {
    request: baseRequest,
    direction: 'BUY' as const,
    guardVerdict: 'EXECUTE' as const,
    referenceStatus: 'FRESH' as const,
    referencePriceUsd1e8: 10_000_000_000n,
    securityDecimals: 8,
    settlementDecimals: 6,
    settlementUsdPrice1e8: 100_000_000n,
    scaledUiActiveMultiplier: null,
  };

  it.each([
    {
      label: 'missing inputMint',
      payload: makeTermsPayload({ inputMint: null }),
    },
    {
      label: 'wrong inputMint',
      payload: makeTermsPayload({ inputMint: WSOL_MINT }),
    },
    {
      label: 'missing outputMint',
      payload: makeTermsPayload({ outputMint: null }),
    },
    {
      label: 'wrong outputMint',
      payload: makeTermsPayload({ outputMint: USDT_MINT }),
    },
    {
      label: 'wrong inAmount',
      payload: makeTermsPayload({ inAmount: '99999999' }),
    },
    { label: 'zero outAmount', payload: makeTermsPayload({ outAmount: '0' }) },
    {
      label: 'missing minOutAmount',
      payload: makeTermsPayload({ minOutAmount: null }),
    },
    {
      label: 'zero minOutAmount',
      payload: makeTermsPayload({ minOutAmount: '0' }),
    },
    {
      label: 'minOutAmount > outAmount',
      payload: makeTermsPayload({ minOutAmount: '100000001' }),
    },
    {
      label: 'slippage violation',
      payload: makeTermsPayload({
        minOutAmount: '98499999',
        effectiveSlippageBps: 150,
      }),
    },
    {
      label: 'zero slippage',
      payload: makeTermsPayload({ effectiveSlippageBps: 0 }),
    },
    {
      label: 'excessive slippage',
      payload: makeTermsPayload({ effectiveSlippageBps: 10_001 }),
    },
  ])(
    'rejects $label as non-overridable INVALID_TERMS even on CAUTION verdict',
    ({ payload }) => {
      const result = validateFinalSwapBuildTerms({
        ...baseExecuteInput,
        guardVerdict: 'CAUTION',
        payload,
      });
      expect(result.status).toBe('INVALID_TERMS');
      expect(result.reasonCode).toBe('SWAP_BUILD_TERMS_INVALID');
      expect(result.verdict).toBe('CAUTION');
      expect(result.requiresCautionAck).toBe(false);
      expect(result.quoteSpreadBand).toBeNull();
      expect(result.adverseSpreadBand).toBeNull();
      expect(result.equityPriceChecked).toBe(false);
    },
  );

  it('passes valid structural checks for non-EXECUTE verdicts without requiring equity bounds', () => {
    const result = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      guardVerdict: 'CAUTION',
      referenceStatus: 'UNAVAILABLE',
      referencePriceUsd1e8: null,
      settlementUsdPrice1e8: null,
      payload: makeTermsPayload(),
    });
    expect(result).toMatchObject({
      status: 'VALID',
      reasonCode: null,
      verdict: null,
      requiresCautionAck: false,
      minOutAmountAtomic: '99500000',
      quoteSpreadBand: null,
      adverseSpreadBand: null,
      equityPriceChecked: false,
    });
  });

  it('maps non-fresh guard telemetry to canonical equity price check reasons', () => {
    const makeGuard = (
      referenceStatus:
        | 'STALE'
        | 'UNVERIFIED_AGE'
        | 'UNAVAILABLE'
        | 'NOT_APPLICABLE'
        | 'FRESH',
      marketSession: 'REGULAR' | 'EXTENDED' | 'OVERNIGHT' | 'CLOSED' | null,
      reasonCodes: string[] = [],
    ) => ({
      reasonCodes,
      telemetry: {
        xstockPeg: {
          isXStock: true,
          underlyingTicker: 'TSLA',
          referenceStatus,
          referenceSource: null,
          marketSession,
          xstockTradingOpen: null,
          referenceAgeSeconds: null,
          dexPriceUsd: null,
          referencePriceUsd: null,
          spreadBps: null,
          spreadLabel: null,
          scaledUiMultiplier: null,
          referencePublishedAt: null,
          referenceSourceUrl: null,
        },
      },
    });
    expect(
      resolveEquityPriceCheckReason(makeGuard('STALE', 'CLOSED', [])),
    ).toBe('EQUITY_REFERENCE_STALE');
    expect(
      resolveEquityPriceCheckReason(
        makeGuard('UNVERIFIED_AGE', 'EXTENDED', [
          'ISSUER_QUOTE_UNVERIFIED_AGE',
        ]),
      ),
    ).toBe('ISSUER_QUOTE_UNVERIFIED_AGE');
    expect(
      resolveEquityPriceCheckReason(makeGuard('UNAVAILABLE', 'CLOSED', [])),
    ).toBe('EQUITY_MARKET_CLOSED');
    expect(
      resolveEquityPriceCheckReason(
        makeGuard('UNAVAILABLE', null, ['EQUITY_MARKET_CLOSED']),
      ),
    ).toBe('EQUITY_MARKET_CLOSED');
    expect(
      resolveEquityPriceCheckReason(
        makeGuard('UNAVAILABLE', 'REGULAR', ['EQUITY_REFERENCE_UNAVAILABLE']),
      ),
    ).toBe('EQUITY_REFERENCE_UNAVAILABLE');
  });

  it('passes clean USDC BUY and SELL and verifiable WSOL SELL on EXECUTE', () => {
    const buy = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      payload: makeTermsPayload(),
    });
    expect(buy).toMatchObject({
      status: 'VALID',
      reasonCode: null,
      verdict: null,
      requiresCautionAck: false,
      quoteSpreadBand: 'CLEAN',
      adverseSpreadBand: 'CLEAN',
      equityPriceChecked: true,
    });

    const sellUsdc = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      direction: 'SELL',
      request: {
        inputMint: NVDAX_MINT,
        outputMint: USDC_MINT,
        amountAtomic: '100000000',
      },
      payload: makeTermsPayload({
        inputMint: NVDAX_MINT,
        outputMint: USDC_MINT,
        inAmount: '100000000',
        outAmount: '100000000',
        minOutAmount: '99500000',
        effectiveSlippageBps: 75,
      }),
    });
    expect(sellUsdc.status).toBe('VALID');
    expect(sellUsdc.quoteSpreadBand).toBe('CLEAN');
    expect(sellUsdc.adverseSpreadBand).toBe('CLEAN');

    // WSOL at $200.00 (9 dec): 0.5 WSOL = $100.00 for 1.0 NVDAx share
    const sellWsol = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      direction: 'SELL',
      settlementDecimals: 9,
      settlementUsdPrice1e8: 20_000_000_000n,
      request: {
        inputMint: NVDAX_MINT,
        outputMint: WSOL_MINT,
        amountAtomic: '100000000',
      },
      payload: makeTermsPayload({
        inputMint: NVDAX_MINT,
        outputMint: WSOL_MINT,
        inAmount: '100000000',
        outAmount: '500000000',
        minOutAmount: '497500000',
        effectiveSlippageBps: 75,
      }),
    });
    expect(sellWsol.status).toBe('VALID');
    expect(sellWsol.quoteSpreadBand).toBe('CLEAN');
    expect(sellWsol.adverseSpreadBand).toBe('CLEAN');
  });

  it('returns UNVERIFIABLE_BOUNDS when WSOL/USDT USD price or fresh reference is missing', () => {
    const missingSolPrice = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      request: {
        inputMint: WSOL_MINT,
        outputMint: NVDAX_MINT,
        amountAtomic: '500000000',
      },
      settlementDecimals: 9,
      settlementUsdPrice1e8: null,
      payload: makeTermsPayload({
        inputMint: WSOL_MINT,
        outputMint: NVDAX_MINT,
        inAmount: '500000000',
      }),
    });
    expect(missingSolPrice).toMatchObject({
      status: 'UNVERIFIABLE_BOUNDS',
      reasonCode: 'EQUITY_REFERENCE_UNAVAILABLE',
      verdict: 'CAUTION',
      requiresCautionAck: false,
    });

    const missingUsdtPrice = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      request: {
        inputMint: USDT_MINT,
        outputMint: NVDAX_MINT,
        amountAtomic: '100000000',
      },
      settlementUsdPrice1e8: null,
      payload: makeTermsPayload({
        inputMint: USDT_MINT,
        outputMint: NVDAX_MINT,
      }),
    });
    expect(missingUsdtPrice.status).toBe('UNVERIFIABLE_BOUNDS');

    const badMultiplier = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      scaledUiActiveMultiplier: '0',
      payload: makeTermsPayload(),
    });
    expect(badMultiplier.status).toBe('UNVERIFIABLE_BOUNDS');
  });

  it('catches divergent quote builds and good quotes with unsafe adverse minimum fills on BUY and SELL', () => {
    // BUY: quote aligned at 0 bps ($100.00), minOutAmount implies +76 bps / +151 bps worse fill
    const buyDriftMin = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      payload: makeTermsPayload({
        outAmount: '100000000',
        minOutAmount: '99245726', // 100 / 0.99245726 = 100.76 (> 75 bps)
        effectiveSlippageBps: 150,
      }),
    });
    expect(buyDriftMin).toMatchObject({
      status: 'VALID',
      reasonCode: null,
      verdict: null,
      requiresCautionAck: false,
      quoteSpreadBand: 'CLEAN',
      adverseSpreadBand: 'DRIFT',
    });

    const buyDislocationMin = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      payload: makeTermsPayload({
        outAmount: '100000000',
        minOutAmount: '98512462', // 100 / 0.98512462 = 101.51 (> 150 bps)
        effectiveSlippageBps: 200,
      }),
    });
    expect(buyDislocationMin).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DISLOCATION',
      verdict: 'WAIT_STALE_NAV',
      requiresCautionAck: false,
      quoteSpreadBand: 'CLEAN',
      adverseSpreadBand: 'DISLOCATION',
    });

    // SELL: quote aligned at 0 bps ($100.00), minOutAmount implies -76 bps / -151 bps proceeds
    const sellDriftMin = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      direction: 'SELL',
      request: {
        inputMint: NVDAX_MINT,
        outputMint: USDC_MINT,
        amountAtomic: '100000000',
      },
      payload: makeTermsPayload({
        inputMint: NVDAX_MINT,
        outputMint: USDC_MINT,
        outAmount: '100000000',
        minOutAmount: '99240000', // -76 bps
        effectiveSlippageBps: 150,
      }),
    });
    expect(sellDriftMin).toMatchObject({
      status: 'VALID',
      reasonCode: null,
      verdict: null,
      requiresCautionAck: false,
      quoteSpreadBand: 'CLEAN',
      adverseSpreadBand: 'DRIFT',
    });

    const sellDislocationQuote = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      direction: 'SELL',
      request: {
        inputMint: NVDAX_MINT,
        outputMint: USDC_MINT,
        amountAtomic: '100000000',
      },
      payload: makeTermsPayload({
        inputMint: NVDAX_MINT,
        outputMint: USDC_MINT,
        outAmount: '98490000', // -151 bps divergent build quote
        minOutAmount: '98400000',
        effectiveSlippageBps: 150,
      }),
    });
    expect(sellDislocationQuote).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DISLOCATION',
      verdict: 'WAIT_STALE_NAV',
      requiresCautionAck: false,
      quoteSpreadBand: 'DISLOCATION',
      adverseSpreadBand: 'DISLOCATION',
    });

    // BUY divergent build quote (+80 bps)
    const buyDriftQuote = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      request: { ...baseRequest, amountAtomic: '100800000' },
      payload: makeTermsPayload({
        inAmount: '100800000',
        outAmount: '100000000',
        minOutAmount: '100000000',
        effectiveSlippageBps: 50,
      }),
    });
    expect(buyDriftQuote).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DRIFT',
      verdict: 'CAUTION',
      quoteSpreadBand: 'DRIFT',
    });
  });

  it('enforces exact cross-multiplied 75.0000 / 75.0001 and -75.0000 / -75.0001 bps boundaries', () => {
    const checkBuyAmount = (inAmount: string) =>
      validateFinalSwapBuildTerms({
        ...baseExecuteInput,
        request: { ...baseRequest, amountAtomic: inAmount },
        payload: makeTermsPayload({
          inAmount,
          outAmount: '100000000',
          minOutAmount: '100000000',
          effectiveSlippageBps: 50,
        }),
      });

    // +75.0000 bps -> CLEAN; +75.0001 bps -> DRIFT (would truncate to 75 under integer division)
    expect(checkBuyAmount('100750000').status).toBe('VALID');
    expect(checkBuyAmount('100750001')).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DRIFT',
      quoteSpreadBand: 'DRIFT',
    });

    // -75.0000 bps -> CLEAN; -75.0001 bps -> DRIFT
    expect(checkBuyAmount('99250000').status).toBe('VALID');
    expect(checkBuyAmount('99249999')).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DRIFT',
      quoteSpreadBand: 'DRIFT',
    });

    // +150.0000 bps -> DRIFT; +150.0001 bps -> DISLOCATION
    expect(checkBuyAmount('101500000')).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DRIFT',
      quoteSpreadBand: 'DRIFT',
    });
    expect(checkBuyAmount('101500001')).toMatchObject({
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DISLOCATION',
      quoteSpreadBand: 'DISLOCATION',
    });
  });

  it('normalizes Token-2022 scaledUiAmountConfig multipliers (8x SNDKx, 1.0097654634480615x SPYx)', () => {
    // SNDKx: 700.00 USDC for 1.0 raw token (8 shares) -> $87.50/share vs $87.50 ref
    const sndkx = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      request: {
        inputMint: USDC_MINT,
        outputMint: SNDKX_MINT,
        amountAtomic: '700000000',
      },
      referencePriceUsd1e8: 8_750_000_000n,
      scaledUiActiveMultiplier: '8',
      payload: makeTermsPayload({
        inputMint: USDC_MINT,
        outputMint: SNDKX_MINT,
        inAmount: '700000000',
        outAmount: '100000000',
        minOutAmount: '99500000',
        effectiveSlippageBps: 75,
      }),
    });
    expect(sndkx.status).toBe('VALID');
    expect(sndkx.quoteSpreadBand).toBe('CLEAN');
    expect(sndkx.adverseSpreadBand).toBe('CLEAN');

    // SPYx: 744.0504 USDC for 1.0 raw token (1.0097654634480615 shares) -> $736.8547 vs $736.855 ref
    const spyx = validateFinalSwapBuildTerms({
      ...baseExecuteInput,
      request: {
        inputMint: USDC_MINT,
        outputMint: SPYX_MINT,
        amountAtomic: '744050400',
      },
      referencePriceUsd1e8: 73_685_500_000n,
      scaledUiActiveMultiplier: '1.0097654634480615',
      payload: makeTermsPayload({
        inputMint: USDC_MINT,
        outputMint: SPYX_MINT,
        inAmount: '744050400',
        outAmount: '100000000',
        minOutAmount: '99500000',
        effectiveSlippageBps: 75,
      }),
    });
    expect(spyx.status).toBe('VALID');
    expect(spyx.quoteSpreadBand).toBe('CLEAN');
    expect(spyx.adverseSpreadBand).toBe('CLEAN');
  });
});
