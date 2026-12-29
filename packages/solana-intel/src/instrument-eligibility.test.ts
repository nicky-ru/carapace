import { readFileSync } from 'node:fs';
import {
  SolanaGuardRequestSchema,
  type SolanaGuardResponse,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
} from '@carapace/schemas';
import { describe, expect, it, vi } from 'vitest';
import {
  GuardUpstreamDegradedError,
  PolicyGateBlockedError,
  createSolanaGuardService,
} from './guard-service.js';
import {
  APPROVED_SETTLEMENT_MINTS,
  APPROVED_SETTLEMENT_MINT_LIST,
  UnsupportedInstrumentError,
  resolveTradePairShape,
} from './index.js';
import {
  type EligibleTradePair,
  assertGuardResponseVerifiedIdentity,
  evaluateInstrumentEligibility,
  hasXStockImitationSignals,
} from './instrument-eligibility.js';
import { lookupStockDetailed } from './inventory.js';
import {
  NO_POOL_PRESET_MINT,
  ReplayFixtureNotFoundError,
} from './replay-loader.js';
import {
  BACKED_XSTOCKS_DELEGATE,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  BACKED_XSTOCKS_MINT_AUTHORITY,
  XSTOCKS_ISSUER_ID,
} from './rwa-registry.js';
import {
  type ParsedSolanaMintAccount,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from './solana-rpc.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
const AAPLX_MINT = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp';
const SPYX_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const BERN_MINT = 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo';
const ORDILINK_MINT = '5yRkPBvmENw8xZ8ckW2PhTsc4i9PDq1Qn9cwMJksETCH';
const FAKE_NVDAX_MINT = 'XsFake1111111111111111111111111111111111111';
const TAKER_WALLET = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const REPLAY_DELEGATE = '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq';
const REPLAY_FREEZE = 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs';

const VALID_XSTOCK_RAW_ACCOUNT = {
  owner: TOKEN_2022_PROGRAM_ID,
  data: {
    parsed: {
      type: 'mint',
      info: {
        isInitialized: true,
        decimals: 8,
        supply: '100000000000',
        mintAuthority: BACKED_XSTOCKS_MINT_AUTHORITY,
        freezeAuthority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
        extensions: [
          {
            extension: 'permanentDelegate',
            state: { delegate: BACKED_XSTOCKS_DELEGATE },
          },
        ],
      },
    },
  },
};

const PLAIN_SPL_RAW_ACCOUNT = {
  owner: SPL_TOKEN_PROGRAM_ID,
  data: {
    parsed: {
      type: 'mint',
      info: {
        isInitialized: true,
        decimals: 6,
        supply: '1000000000000',
        mintAuthority: null,
        freezeAuthority: null,
      },
    },
  },
};

function makeMintAccount(
  overrides: Partial<ParsedSolanaMintAccount> = {},
): ParsedSolanaMintAccount {
  return {
    exists: true,
    isMint: true,
    degraded: false,
    slot: 100,
    accountOwner: TOKEN_2022_PROGRAM_ID,
    accountType: 'mint',
    tokenProgram: 'token-2022',
    decimals: 8,
    supplyAtomic: '100000000000',
    supplyBigInt: 100_000_000_000n,
    mintAuthority: BACKED_XSTOCKS_MINT_AUTHORITY,
    mintAuthorityActive: true,
    freezeAuthority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
    freezeAuthorityActive: true,
    token2022Extensions: [
      {
        type: 'permanentDelegate',
        risk: 'CRITICAL',
        details: { delegate: BACKED_XSTOCKS_DELEGATE },
      },
    ],
    scaledUiAmountConfig: null,
    metadataUri: null,
    sourceUrl: `https://solscan.io/token/${NVDAX_MINT}`,
    ...overrides,
  };
}

function makePlainMintAccount(
  overrides: Partial<ParsedSolanaMintAccount> = {},
): ParsedSolanaMintAccount {
  return makeMintAccount({
    accountOwner: SPL_TOKEN_PROGRAM_ID,
    tokenProgram: 'spl-token',
    decimals: 6,
    mintAuthority: null,
    mintAuthorityActive: false,
    freezeAuthority: null,
    freezeAuthorityActive: false,
    token2022Extensions: [],
    sourceUrl: `https://solscan.io/token/${JUP_MINT}`,
    ...overrides,
  });
}

function makeBuyPair(
  securityMint = NVDAX_MINT,
  settlementMint = USDC_MINT,
): EligibleTradePair {
  return {
    eligibleShape: true,
    direction: 'BUY',
    inputMint: settlementMint,
    mint: securityMint,
    settlementMint,
    securityMint,
  };
}

function makeSellPair(
  securityMint = NVDAX_MINT,
  settlementMint = WSOL_MINT,
): EligibleTradePair {
  return {
    eligibleShape: true,
    direction: 'SELL',
    inputMint: securityMint,
    mint: settlementMint,
    settlementMint,
    securityMint,
  };
}

function loadNvdaxGuardFixture(
  overrides: Partial<SolanaGuardResponse> = {},
): SolanaGuardResponse {
  const { sources } = JSON.parse(
    readFileSync(
      new URL('../../../fixtures/replay/nvdax-xstock.json', import.meta.url),
      'utf8',
    ),
  );
  return {
    schemaVersion: '2.0.0',
    chain: 'solana',
    mint: NVDAX_MINT,
    symbol: 'NVDAx',
    dataMode: 'LIVE',
    recordedAt: null,
    evaluatedAt: '2026-12-29T12:00:00.000Z',
    auditHash: '0'.repeat(64),
    verdict: 'EXECUTE',
    riskScore: 0,
    reasonCodes: ['CLEAN_PASS'],
    flags: [],
    telemetry: {
      tokenProgram: 'token-2022',
      decimals: 8,
      supplyAtomic: '100000000000',
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
      token2022Extensions: [],
      top10ConcentrationBps: 5000,
      issuerVerification: {
        issuer: XSTOCKS_ISSUER_ID,
        source: 'PINNED',
        status: 'VERIFIED',
      },
      market: {
        status: 'AVAILABLE',
        available: true,
        priceUsd: '140',
        liquidityUsd: '1000000',
        volume24hUsd: '500000',
        fdvUsd: '10000000',
        gtScore: 90,
        gtVerified: true,
        poolAgeHours: 720,
        attribution: null,
        sourceUrl: `https://solscan.io/token/${NVDAX_MINT}`,
      },
      jupiterSimulation: {
        inputMint: USDC_MINT,
        inputMintSymbol: 'USDC',
        inputMintDecimals: 6,
        inputMintDefaulted: false,
        inputAmountAtomic: '100000000',
        entryOutAmountAtomic: sources.jupiterEntryOrder.outAmount ?? '70000000',
        exitOutAmountAtomic: sources.jupiterExitOrder.outAmount ?? '99900000',
        roundTripLossBps: 10,
        spotDivergenceBps: 5,
        router: 'metis',
        exitRouteAvailable: true,
        sourceUrl: `https://jup.ag/swap?sell=${USDC_MINT}&buy=${NVDAX_MINT}`,
      },
      xstockPeg: {
        isXStock: true,
        underlyingTicker: 'NVDA',
        referenceStatus: 'FRESH',
        referenceSource: 'DIA_LUMINA',
        marketSession: 'REGULAR',
        xstockTradingOpen: true,
        referenceAgeSeconds: 10,
        dexPriceUsd: '140',
        referencePriceUsd: '140',
        spreadBps: 0,
        spreadLabel: 'COMPUTED',
        scaledUiMultiplier: null,
        referencePublishedAt: '2026-12-29T11:59:50.000Z',
        referenceSourceUrl: 'https://api.diadata.org/v2/assets',
      },
    },
    narrative: {
      status: 'SHORT_CIRCUITED',
      summary: '',
      invalidationTriggers: [],
      citations: [],
      droppedMalformedCards: 0,
      metadataQuarantined: false,
      llmTelemetry: {
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
      },
    },
    safeRoute: {
      allowed: true,
      requiresCautionAck: false,
      protocolFeeBps: 0,
      protocolFeeNotice: '0 bps',
      buildEndpoint: '/api/v1/swap/build',
    },
    ...overrides,
  };
}

describe('instrument eligibility Stage 1: resolveTradePairShape', () => {
  it('exports the pinned settlement mint universe', () => {
    expect([...APPROVED_SETTLEMENT_MINT_LIST]).toEqual([
      USDC_MINT,
      USDT_MINT,
      WSOL_MINT,
    ]);
    expect(APPROVED_SETTLEMENT_MINTS.has(USDC_MINT)).toBe(true);
    expect(APPROVED_SETTLEMENT_MINTS.has(USDT_MINT)).toBe(true);
    expect(APPROVED_SETTLEMENT_MINTS.has(WSOL_MINT)).toBe(true);
    expect(APPROVED_SETTLEMENT_MINTS.has(JUP_MINT)).toBe(false);
  });

  it.each([
    ['USDC -> NVDAx', USDC_MINT, NVDAX_MINT, 'BUY', USDC_MINT, NVDAX_MINT],
    ['USDT -> TSLAx', USDT_MINT, TSLAX_MINT, 'BUY', USDT_MINT, TSLAX_MINT],
    ['SOL -> AAPLx', WSOL_MINT, AAPLX_MINT, 'BUY', WSOL_MINT, AAPLX_MINT],
    ['SPYx -> USDC', SPYX_MINT, USDC_MINT, 'SELL', USDC_MINT, SPYX_MINT],
    ['NVDAx -> SOL', NVDAX_MINT, WSOL_MINT, 'SELL', WSOL_MINT, NVDAX_MINT],
    ['TSLAx -> USDT', TSLAX_MINT, USDT_MINT, 'SELL', USDT_MINT, TSLAX_MINT],
    [
      'USDC -> JUP (passes Stage 1 shape, rejected at Stage 2)',
      USDC_MINT,
      JUP_MINT,
      'BUY',
      USDC_MINT,
      JUP_MINT,
    ],
    [
      'BERN -> USDC (passes Stage 1 shape, rejected at Stage 2)',
      BERN_MINT,
      USDC_MINT,
      'SELL',
      USDC_MINT,
      BERN_MINT,
    ],
    [
      'USDC -> FakeNVDAx (passes Stage 1 shape, blocked at Stage 2)',
      USDC_MINT,
      FAKE_NVDAX_MINT,
      'BUY',
      USDC_MINT,
      FAKE_NVDAX_MINT,
    ],
  ] as const)(
    'resolves eligible pair shape for %s',
    (_label, inputMint, mint, direction, settlementMint, securityMint) => {
      expect(resolveTradePairShape(inputMint, mint)).toEqual({
        eligibleShape: true,
        direction,
        inputMint,
        mint,
        settlementMint,
        securityMint,
      });
    },
  );

  it.each([
    ['USDC -> USDT', USDC_MINT, USDT_MINT, 'SETTLEMENT_TO_SETTLEMENT_PAIR'],
    ['USDC -> USDC', USDC_MINT, USDC_MINT, 'SAME_MINT_PAIR'],
    ['NVDAx -> NVDAx', NVDAX_MINT, NVDAX_MINT, 'SAME_MINT_PAIR'],
    ['JUP -> NVDAx', JUP_MINT, NVDAX_MINT, 'UNSUPPORTED_SETTLEMENT_ASSET'],
    ['NVDAx -> JUP', NVDAX_MINT, JUP_MINT, 'UNSUPPORTED_SETTLEMENT_ASSET'],
    ['NVDAx -> TSLAx', NVDAX_MINT, TSLAX_MINT, 'UNSUPPORTED_SETTLEMENT_ASSET'],
  ] as const)(
    'rejects ineligible pair shape %s with %s',
    (_label, inputMint, mint, reasonCode) => {
      const shape = resolveTradePairShape(inputMint, mint);
      expect(shape.eligibleShape).toBe(false);
      if (!shape.eligibleShape) {
        expect(shape.reasonCode).toBe(reasonCode);
        if (inputMint === NVDAX_MINT && mint === TSLAX_MINT) {
          expect(shape.message).toMatch(/stock-to-stock/i);
        }
      }
    },
  );

  it('defaults omitted inputMint to USDC for guard requests', () => {
    const buyParsed = SolanaGuardRequestSchema.parse({ mint: NVDAX_MINT });
    expect(buyParsed.inputMint).toBe(USDC_MINT);
    expect(resolveTradePairShape(buyParsed.inputMint, buyParsed.mint)).toEqual({
      eligibleShape: true,
      direction: 'BUY',
      inputMint: USDC_MINT,
      mint: NVDAX_MINT,
      settlementMint: USDC_MINT,
      securityMint: NVDAX_MINT,
    });

    const usdcParsed = SolanaGuardRequestSchema.parse({ mint: USDC_MINT });
    expect(
      resolveTradePairShape(usdcParsed.inputMint, usdcParsed.mint),
    ).toMatchObject({
      eligibleShape: false,
      reasonCode: 'SAME_MINT_PAIR',
    });
  });
});

describe('hasXStockImitationSignals', () => {
  it('detects Token-2022 symbol collisions case-insensitively', () => {
    const acct = makePlainMintAccount({
      tokenProgram: 'token-2022',
      accountOwner: TOKEN_2022_PROGRAM_ID,
      token2022Extensions: [
        {
          type: 'tokenMetadata',
          risk: 'INFO',
          details: { symbol: 'nvdax', uri: 'https://example.com/meta.json' },
        },
      ],
    });
    expect(hasXStockImitationSignals(acct)).toBe(true);
  });

  it('detects backed.fi and xstocks metadata URIs (including malformed strings)', () => {
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          metadataUri:
            'https://xstocks-metadata.backed.fi/tokens/Solana/NVDAx/metadata.json',
        }),
      ),
    ).toBe(true);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          token2022Extensions: [
            {
              type: 'tokenMetadata',
              risk: 'INFO',
              details: {
                symbol: 'FAKE',
                uri: 'https://evil.example/xstocks/meta.json',
              },
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          metadataUri: 'not a valid url but mentions backed.fi',
        }),
      ),
    ).toBe(true);
  });

  it('detects active and pre-rotation Backed authority/delegate pubkeys', () => {
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          mintAuthority: BACKED_XSTOCKS_MINT_AUTHORITY,
          mintAuthorityActive: true,
        }),
      ),
    ).toBe(true);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          freezeAuthority: REPLAY_FREEZE,
          freezeAuthorityActive: true,
        }),
      ),
    ).toBe(true);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          tokenProgram: 'token-2022',
          token2022Extensions: [
            {
              type: 'permanentDelegate',
              risk: 'CRITICAL',
              details: { delegate: REPLAY_DELEGATE },
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          tokenProgram: 'token-2022',
          token2022Extensions: [
            {
              type: 'pausableConfig',
              risk: 'INFO',
              details: { authority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY },
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          tokenProgram: 'token-2022',
          token2022Extensions: [
            {
              type: 'confidentialTransferMint',
              risk: 'INFO',
              details: { authority: BACKED_XSTOCKS_DELEGATE },
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it('detects scaledUiAmountConfig presence', () => {
    const acct = makePlainMintAccount({
      tokenProgram: 'token-2022',
      scaledUiAmountConfig: {
        authority: null,
        multiplier: '1',
        newMultiplier: null,
        newMultiplierEffectiveTimestamp: null,
      },
    });
    expect(hasXStockImitationSignals(acct)).toBe(true);
  });

  it('returns false for plain SPL/Token-2022, degraded, or non-mint accounts', () => {
    expect(hasXStockImitationSignals(makePlainMintAccount())).toBe(false);
    expect(
      hasXStockImitationSignals(
        makePlainMintAccount({
          tokenProgram: 'token-2022',
          token2022Extensions: [
            {
              type: 'tokenMetadata',
              risk: 'INFO',
              details: { symbol: 'JUP', uri: 'https://jup.ag/meta.json' },
            },
          ],
        }),
      ),
    ).toBe(false);
    expect(hasXStockImitationSignals(makeMintAccount({ degraded: true }))).toBe(
      false,
    );
    expect(hasXStockImitationSignals(makeMintAccount({ exists: false }))).toBe(
      false,
    );
    expect(hasXStockImitationSignals(makeMintAccount({ isMint: false }))).toBe(
      false,
    );
  });
});

describe('instrument eligibility Stage 2: evaluateInstrumentEligibility', () => {
  const pair = makeBuyPair();
  const listed = {
    status: 'LISTED' as const,
    entry: { mint: NVDAX_MINT, symbol: 'NVDAx', underlyingTicker: 'NVDA' },
    source: 'XSTOCKS_V2' as const,
  };

  it('accepts LISTED + valid roles in live and replay modes', () => {
    expect(
      evaluateInstrumentEligibility({
        pair,
        securityAccount: makeMintAccount(),
        membership: listed,
        replay: false,
      }),
    ).toMatchObject({
      status: 'ELIGIBLE',
      issuerId: XSTOCKS_ISSUER_ID,
      source: 'XSTOCKS_V2',
    });

    expect(
      evaluateInstrumentEligibility({
        pair,
        securityAccount: makeMintAccount({
          freezeAuthority: REPLAY_FREEZE,
          token2022Extensions: [
            {
              type: 'permanentDelegate',
              risk: 'CRITICAL',
              details: { delegate: REPLAY_DELEGATE },
            },
          ],
        }),
        membership: listed,
        replay: true,
      }),
    ).toMatchObject({ status: 'ELIGIBLE', source: 'REPLAY' });
  });

  it('returns UNVERIFIED_IDENTITY (ISSUER_AUTHORITY_MISMATCH) for LISTED with tampered roles', () => {
    expect(
      evaluateInstrumentEligibility({
        pair,
        securityAccount: makeMintAccount({ mintAuthority: null }),
        membership: listed,
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'ISSUER_AUTHORITY_MISMATCH',
    });
  });

  it('returns UNVERIFIED_IDENTITY (UNVERIFIED_INSTRUMENT_IDENTITY) on MINT_MISMATCH', () => {
    expect(
      evaluateInstrumentEligibility({
        pair: makeBuyPair(FAKE_NVDAX_MINT),
        securityAccount: makePlainMintAccount(),
        membership: {
          status: 'MINT_MISMATCH',
          symbol: 'NVDAx',
          expectedMint: NVDAX_MINT,
        },
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'UNVERIFIED_INSTRUMENT_IDENTITY',
    });
  });

  it('distinguishes UNLISTED plain mints from imitation signals', () => {
    expect(
      evaluateInstrumentEligibility({
        pair: makeBuyPair(JUP_MINT),
        securityAccount: makePlainMintAccount(),
        membership: { status: 'UNLISTED' },
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNSUPPORTED',
      reasonCode: 'UNSUPPORTED_INSTRUMENT',
    });

    expect(
      evaluateInstrumentEligibility({
        pair: makeBuyPair(FAKE_NVDAX_MINT),
        securityAccount: makeMintAccount(),
        membership: { status: 'UNLISTED' },
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'UNVERIFIED_INSTRUMENT_IDENTITY',
    });
  });

  it('does not turn UNAVAILABLE issuer catalog into false 503 for JUP/BERN or spoofs', () => {
    expect(
      evaluateInstrumentEligibility({
        pair,
        securityAccount: makeMintAccount(),
        membership: { status: 'UNAVAILABLE' },
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNAVAILABLE',
      degradedReasonCodes: ['ISSUER_VERIFICATION_UNAVAILABLE'],
    });

    expect(
      evaluateInstrumentEligibility({
        pair: makeBuyPair(JUP_MINT),
        securityAccount: makePlainMintAccount(),
        membership: { status: 'UNAVAILABLE' },
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNSUPPORTED',
      reasonCode: 'UNSUPPORTED_INSTRUMENT',
    });

    expect(
      evaluateInstrumentEligibility({
        pair: makeBuyPair(FAKE_NVDAX_MINT),
        securityAccount: makePlainMintAccount({
          metadataUri:
            'https://xstocks-metadata.backed.fi/tokens/Solana/NVDAx/metadata.json',
        }),
        membership: { status: 'UNAVAILABLE' },
        replay: false,
      }),
    ).toMatchObject({
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'UNVERIFIED_INSTRUMENT_IDENTITY',
    });
  });

  it('returns UNAVAILABLE with SOLANA_RPC_DEGRADED + ISSUER_VERIFICATION_UNAVAILABLE when account is degraded', () => {
    expect(
      evaluateInstrumentEligibility({
        pair,
        securityAccount: makeMintAccount({ degraded: true }),
        membership: listed,
        replay: false,
      }),
    ).toEqual({
      status: 'UNAVAILABLE',
      degradedReasonCodes: [
        'SOLANA_RPC_DEGRADED',
        'ISSUER_VERIFICATION_UNAVAILABLE',
      ],
      message: expect.any(String),
      direction: 'BUY',
      securityMint: NVDAX_MINT,
      settlementMint: USDC_MINT,
    });
  });
});

describe('lookupStockDetailed', () => {
  const uri =
    'https://xstocks-metadata.backed.fi/tokens/Solana/NVDAx/metadata.json';

  it('returns UNLISTED without fetching when URI does not match xStocks metadata', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(await lookupStockDetailed(JUP_MINT, null)).toEqual({
      status: 'UNLISTED',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('distinguishes HTTP 404 (UNLISTED) from 5xx/429/timeout (UNAVAILABLE)', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
    expect(await lookupStockDetailed(NVDAX_MINT, uri)).toEqual({
      status: 'UNLISTED',
    });

    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
    expect(await lookupStockDetailed(NVDAX_MINT, uri)).toEqual({
      status: 'UNAVAILABLE',
    });

    vi.stubGlobal('fetch', async () => new Response(null, { status: 429 }));
    expect(await lookupStockDetailed(NVDAX_MINT, uri)).toEqual({
      status: 'UNAVAILABLE',
    });

    vi.stubGlobal('fetch', async () => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    expect(await lookupStockDetailed(NVDAX_MINT, uri)).toEqual({
      status: 'UNAVAILABLE',
    });
  });

  it('returns LISTED on exact mint match and MINT_MISMATCH on mismatched deployment', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        symbol: 'NVDAx',
        deployments: [{ network: 'Solana', address: NVDAX_MINT }],
      }),
    );
    expect(await lookupStockDetailed(NVDAX_MINT, uri)).toEqual({
      status: 'LISTED',
      entry: { mint: NVDAX_MINT, symbol: 'NVDAx', underlyingTicker: 'NVDA' },
      source: 'XSTOCKS_V2',
    });
    expect(await lookupStockDetailed(FAKE_NVDAX_MINT, uri)).toEqual({
      status: 'MINT_MISMATCH',
      symbol: 'NVDAx',
      expectedMint: NVDAX_MINT,
    });
  });
});

describe('assertGuardResponseVerifiedIdentity', () => {
  const callbacks = {
    onUnavailable: (codes: readonly string[], message: string): never => {
      throw new Error(`UNAVAILABLE:${codes.join(',')}:${message}`);
    },
    onBlocked: (
      failure: { readonly code: string; readonly mint: string },
      auditHash: string,
    ): never => {
      throw new Error(`BLOCKED:${failure.code}:${failure.mint}:${auditHash}`);
    },
  };

  it('accepts verified BUY and handles UNAVAILABLE, REJECTED, UNLISTED, and non-isXStock', () => {
    const buyPair = makeBuyPair();
    expect(() =>
      assertGuardResponseVerifiedIdentity(
        buyPair,
        loadNvdaxGuardFixture(),
        callbacks,
      ),
    ).not.toThrow();

    const base = loadNvdaxGuardFixture();
    expect(() =>
      assertGuardResponseVerifiedIdentity(
        buyPair,
        {
          ...base,
          telemetry: {
            ...base.telemetry,
            issuerVerification: {
              issuer: XSTOCKS_ISSUER_ID,
              source: 'PINNED',
              status: 'UNAVAILABLE',
            },
          },
        },
        callbacks,
      ),
    ).toThrow(/^UNAVAILABLE:ISSUER_VERIFICATION_UNAVAILABLE:/);

    expect(() =>
      assertGuardResponseVerifiedIdentity(
        buyPair,
        {
          ...base,
          telemetry: {
            ...base.telemetry,
            issuerVerification: {
              issuer: XSTOCKS_ISSUER_ID,
              source: 'PINNED',
              status: 'REJECTED',
            },
          },
        },
        callbacks,
      ),
    ).toThrow(/^BLOCKED:ISSUER_AUTHORITY_MISMATCH:/);

    expect(() =>
      assertGuardResponseVerifiedIdentity(
        buyPair,
        {
          ...base,
          telemetry: {
            ...base.telemetry,
            issuerVerification: {
              issuer: null,
              source: null,
              status: 'UNLISTED',
            },
          },
        },
        callbacks,
      ),
    ).toThrow(/^BLOCKED:UNVERIFIED_INSTRUMENT_IDENTITY:/);

    expect(() =>
      assertGuardResponseVerifiedIdentity(
        buyPair,
        {
          ...base,
          telemetry: {
            ...base.telemetry,
            xstockPeg: { ...base.telemetry.xstockPeg, isXStock: false },
          },
        },
        callbacks,
      ),
    ).toThrow(/^BLOCKED:UNVERIFIED_INSTRUMENT_IDENTITY:/);
  });

  it('checks heldToken on SELL NVDAx -> SOL while output issuerVerification is UNLISTED', () => {
    const sellPair = makeSellPair(NVDAX_MINT, WSOL_MINT);
    const base = loadNvdaxGuardFixture({ mint: WSOL_MINT });
    const sellGuard = (
      issuerStatus: 'VERIFIED' | 'UNAVAILABLE' | 'REJECTED' | 'UNLISTED',
      heldMint = NVDAX_MINT,
    ): SolanaGuardResponse => ({
      ...base,
      telemetry: {
        ...base.telemetry,
        issuerVerification: {
          issuer: null,
          source: null,
          status: 'UNLISTED',
        },
        heldToken: {
          mint: heldMint,
          symbol: 'NVDAx',
          issuerStatus,
          mintAuthorityActive: true,
          freezeAuthorityActive: true,
          extensions: [],
        },
      },
    });

    expect(() =>
      assertGuardResponseVerifiedIdentity(
        sellPair,
        sellGuard('VERIFIED'),
        callbacks,
      ),
    ).not.toThrow();
    expect(() =>
      assertGuardResponseVerifiedIdentity(
        sellPair,
        sellGuard('UNAVAILABLE'),
        callbacks,
      ),
    ).toThrow(/^UNAVAILABLE:ISSUER_VERIFICATION_UNAVAILABLE:/);
    expect(() =>
      assertGuardResponseVerifiedIdentity(
        sellPair,
        sellGuard('REJECTED'),
        callbacks,
      ),
    ).toThrow(/^BLOCKED:ISSUER_AUTHORITY_MISMATCH:/);
    expect(() =>
      assertGuardResponseVerifiedIdentity(
        sellPair,
        sellGuard('UNLISTED'),
        callbacks,
      ),
    ).toThrow(/^BLOCKED:UNVERIFIED_INSTRUMENT_IDENTITY:/);
    expect(() =>
      assertGuardResponseVerifiedIdentity(
        sellPair,
        sellGuard('VERIFIED', FAKE_NVDAX_MINT),
        callbacks,
      ),
    ).toThrow(/^BLOCKED:UNVERIFIED_INSTRUMENT_IDENTITY:/);
  });
});

describe('SolanaGuardService equity eligibility integration', () => {
  it('isolates unrelated rejectedRows in issuerCache so JUP returns 422 instead of 503', async () => {
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.xstocks.fi') {
        return Response.json([
          { symbol: 'GOODx', solanaMint: AAPLX_MINT },
          { symbol: 'BADx', solanaMint: 'not-a-valid-mint' },
        ]);
      }
      if (url.hostname === 'api.mainnet-beta.solana.com') {
        const method = JSON.parse(String(init?.body)).method;
        if (method === 'getMultipleAccounts') {
          const keys = JSON.parse(String(init?.body)).params[0] as string[];
          return Response.json({
            result: {
              context: { slot: 50 },
              value: keys.map(() => VALID_XSTOCK_RAW_ACCOUNT),
            },
          });
        }
        if (method === 'getAccountInfo') {
          return Response.json({
            result: { context: { slot: 51 }, value: PLAIN_SPL_RAW_ACCOUNT },
          });
        }
      }
      throw new Error(`Unexpected fetch: ${input}`);
    });

    const service = createSolanaGuardService({});
    const stocks = await service.listStocks();
    expect(stocks.partial).toBe(true);

    await expect(
      service.evaluateSolanaGuard({ mint: JUP_MINT }),
    ).rejects.toBeInstanceOf(UnsupportedInstrumentError);
  });

  it('rejects non-equity replay fixtures and mismatched replay inputMint while serving NVDAx replay', async () => {
    const service = createSolanaGuardService({ coingeckoMode: 'replay' });
    const nvdax = await service.evaluateSolanaGuard({
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      mode: 'replay',
    });
    expect(nvdax.dataMode).toBe('RECORDED_REPLAY');
    expect(nvdax.verdict).toBe('CAUTION');
    expect(nvdax.telemetry.issuerVerification?.status).toBe('VERIFIED');

    for (const mint of [
      JUP_MINT,
      BERN_MINT,
      ORDILINK_MINT,
      NO_POOL_PRESET_MINT,
    ]) {
      await expect(
        service.evaluateSolanaGuard({ mint, mode: 'replay' }),
      ).rejects.toBeInstanceOf(UnsupportedInstrumentError);
    }

    await expect(
      service.evaluateSolanaGuard({
        mint: NVDAX_MINT,
        inputMint: USDT_MINT,
        mode: 'replay',
      }),
    ).rejects.toBeInstanceOf(ReplayFixtureNotFoundError);
  });

  it('returns curated xStock presets only in replay and live modes', async () => {
    const service = createSolanaGuardService({});
    const replayPresets = await service.listPresets('replay');
    expect(replayPresets.presets.map((p) => p.id)).toEqual(['nvdax-xstock']);

    const livePresets = await service.listPresets('live');
    expect(livePresets.presets.map((p) => p.symbol)).toEqual([
      'NVDAx',
      'TSLAx',
      'AAPLx',
      'SPYx',
    ]);
    expect(livePresets.presets[0]?.replayFixtureId).toBe('nvdax-xstock');
    expect(livePresets.presets.slice(1).map((p) => p.replayFixtureId)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('blocks ineligible pairs on memo_only and refuses acknowledgeCaution override on imitations', async () => {
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.mainnet-beta.solana.com') {
        const { method, params } = JSON.parse(String(init?.body));
        if (method === 'getAccountInfo') {
          const rawValue =
            params[0] === FAKE_NVDAX_MINT
              ? VALID_XSTOCK_RAW_ACCOUNT
              : PLAIN_SPL_RAW_ACCOUNT;
          return Response.json({
            result: { context: { slot: 99 }, value: rawValue },
          });
        }
        return Response.json({ result: { context: { slot: 99 }, value: [] } });
      }
      if (url.hostname === 'api.jup.ag') {
        return Response.json({
          inAmount: '100000000',
          outAmount: '70000000',
          router: 'metis',
        });
      }
      return Response.json({}, { status: 404 });
    });

    const service = createSolanaGuardService({});
    await expect(
      service.buildSafeRouteSwap({
        mint: NVDAX_MINT,
        inputMint: JUP_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'memo_only',
      }),
    ).rejects.toBeInstanceOf(UnsupportedInstrumentError);

    await expect(
      service.buildSafeRouteSwap({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'memo_only',
      }),
    ).rejects.toBeInstanceOf(UnsupportedInstrumentError);

    await expect(
      service.buildSafeRouteSwap({
        mint: FAKE_NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
      }),
    ).rejects.toMatchObject({
      name: PolicyGateBlockedError.name,
      verdict: 'BLOCK_RISK',
      reasonCodes: ['UNVERIFIED_INSTRUMENT_IDENTITY'],
      requiresCautionAck: false,
    });
  });

  it('supports NVDAx -> SOL sells and surfaces 503 (uncached) when held NVDAx RPC degrades', async () => {
    let failHeldRpc = false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.mainnet-beta.solana.com') {
        const { method, params } = JSON.parse(String(init?.body));
        if (method === 'getAccountInfo' && params[0] === NVDAX_MINT) {
          if (failHeldRpc) {
            return new Response(null, { status: 503 });
          }
          return Response.json({
            result: { context: { slot: 77 }, value: VALID_XSTOCK_RAW_ACCOUNT },
          });
        }
        if (method === 'getAccountInfo') {
          return Response.json({
            result: { context: { slot: 77 }, value: PLAIN_SPL_RAW_ACCOUNT },
          });
        }
        return Response.json({ result: { context: { slot: 77 }, value: [] } });
      }
      if (url.hostname === 'api.jup.ag') {
        return Response.json({
          inAmount: '100000000',
          outAmount: '700000000',
          router: 'metis',
        });
      }
      return Response.json({}, { status: 404 });
    });

    const service = createSolanaGuardService({});
    failHeldRpc = true;
    await expect(
      service.evaluateSolanaGuard({ mint: WSOL_MINT, inputMint: NVDAX_MINT }),
    ).rejects.toBeInstanceOf(GuardUpstreamDegradedError);

    // Must not have cached the failed response
    failHeldRpc = false;
    const ok = await service.evaluateSolanaGuard({
      mint: WSOL_MINT,
      inputMint: NVDAX_MINT,
    });
    expect(ok.telemetry.heldToken?.mint).toBe(NVDAX_MINT);
    expect(ok.telemetry.heldToken?.issuerStatus).toBe('VERIFIED');
    expect(ok.telemetry.issuerVerification?.status).toBe('UNLISTED');
    expect(ok.verdict).not.toBe('BLOCK_RISK');
  });

  it('distinguishes malformed HTTP 200 issuer detail responses from 404 and does not cache them as BLOCK_RISK', async () => {
    const UNSEEDED_XSTOCK_MINT = 'XsUnseed11111111111111111111111111111111111';
    const xstockUri =
      'https://xstocks-metadata.backed.fi/tokens/Solana/META2x/metadata.json';
    const unseededValidAccount = {
      ...VALID_XSTOCK_RAW_ACCOUNT,
      data: {
        ...VALID_XSTOCK_RAW_ACCOUNT.data,
        parsed: {
          ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed,
          info: {
            ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed.info,
            extensions: [
              ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed.info.extensions.filter(
                (ext) => ext.extension !== 'tokenMetadata',
              ),
              {
                extension: 'tokenMetadata',
                state: {
                  symbol: 'META2x',
                  name: 'Meta 2 xStock',
                  uri: xstockUri,
                },
              },
            ],
          },
        },
      },
    };

    let detailCalls = 0;
    let detailResponse: () => Response = () => Response.json({});
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.xstocks.fi') {
        if (url.pathname === '/api/v2/public/assets/META2x') {
          detailCalls += 1;
        }
        return detailResponse();
      }
      if (url.hostname === 'api.mainnet-beta.solana.com') {
        const { method } = JSON.parse(String(init?.body));
        if (method === 'getAccountInfo') {
          return Response.json({
            result: { context: { slot: 88 }, value: unseededValidAccount },
          });
        }
        return Response.json({ result: { context: { slot: 88 }, value: [] } });
      }
      if (url.hostname === 'api.jup.ag') {
        const inputMint = url.searchParams.get('inputMint');
        return Response.json({
          inAmount: '100000000',
          outAmount: inputMint === USDC_MINT ? '100000000' : '99500000',
          router: 'metis',
        });
      }
      return Response.json({}, { status: 404 });
    });

    // Unit-level lookupStockDetailed checks
    detailResponse = () => Response.json({});
    expect(await lookupStockDetailed(UNSEEDED_XSTOCK_MINT, xstockUri)).toEqual({
      status: 'UNAVAILABLE',
    });

    detailResponse = () =>
      Response.json({ symbol: 'OTHERx', solanaMint: UNSEEDED_XSTOCK_MINT });
    expect(await lookupStockDetailed(UNSEEDED_XSTOCK_MINT, xstockUri)).toEqual({
      status: 'UNAVAILABLE',
    });

    detailResponse = () =>
      Response.json({ symbol: 'META2x', solanaMint: 'invalid' });
    expect(await lookupStockDetailed(UNSEEDED_XSTOCK_MINT, xstockUri)).toEqual({
      status: 'UNAVAILABLE',
    });

    detailResponse = () =>
      Response.json({
        symbol: 'META2x',
        platforms: { solana: 'not-a-pubkey' },
      });
    expect(await lookupStockDetailed(UNSEEDED_XSTOCK_MINT, xstockUri)).toEqual({
      status: 'UNAVAILABLE',
    });

    detailResponse = () =>
      Response.json({ symbol: 'META2x', solanaMint: NVDAX_MINT });
    expect(await lookupStockDetailed(UNSEEDED_XSTOCK_MINT, xstockUri)).toEqual({
      status: 'MINT_MISMATCH',
      symbol: 'META2x',
      expectedMint: NVDAX_MINT,
    });

    detailResponse = () => new Response(null, { status: 404 });
    expect(await lookupStockDetailed(UNSEEDED_XSTOCK_MINT, xstockUri)).toEqual({
      status: 'UNLISTED',
    });

    // Service-level: malformed 200 -> uncached 503, then immediate recovery to VERIFIED
    const service = createSolanaGuardService({});
    detailResponse = () => Response.json({});
    await expect(
      service.evaluateSolanaGuard({ mint: UNSEEDED_XSTOCK_MINT }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GuardUpstreamDegradedError &&
        err.statusCode === 503 &&
        err.degradedReasonCodes.includes('ISSUER_VERIFICATION_UNAVAILABLE'),
    );

    detailResponse = () =>
      Response.json({ symbol: 'META2x', solanaMint: UNSEEDED_XSTOCK_MINT });
    const recovered = await service.evaluateSolanaGuard({
      mint: UNSEEDED_XSTOCK_MINT,
    });
    expect(recovered.telemetry.issuerVerification?.status).toBe('VERIFIED');
    expect(recovered.verdict).not.toBe('BLOCK_RISK');

    // Service-level: expected symbol with invalid solanaMint -> uncached 503, then immediate retry fetches again
    const invalidService = createSolanaGuardService({});
    detailCalls = 0;
    detailResponse = () =>
      Response.json({ symbol: 'META2x', solanaMint: 'invalid' });
    await expect(
      invalidService.evaluateSolanaGuard({ mint: UNSEEDED_XSTOCK_MINT }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GuardUpstreamDegradedError &&
        err.statusCode === 503 &&
        err.degradedReasonCodes.includes('ISSUER_VERIFICATION_UNAVAILABLE'),
    );

    const callsAfterInvalid = detailCalls;
    expect(callsAfterInvalid).toBe(1);

    detailResponse = () =>
      Response.json({ symbol: 'META2x', solanaMint: UNSEEDED_XSTOCK_MINT });
    const recoveredAfterInvalid = await invalidService.evaluateSolanaGuard({
      mint: UNSEEDED_XSTOCK_MINT,
    });
    expect(detailCalls).toBeGreaterThan(callsAfterInvalid);
    expect(recoveredAfterInvalid.telemetry.issuerVerification?.status).toBe(
      'VERIFIED',
    );
    expect(recoveredAfterInvalid.verdict).not.toBe('BLOCK_RISK');
  });

  it('preserves confirmed identity failure during a catalog 503 outage on buys and sells', async () => {
    const SPOOF_URI =
      'https://xstocks-metadata.backed.fi/tokens/Solana/FAKE2x/metadata.json';
    const spoofInvalidDelegate = {
      ...VALID_XSTOCK_RAW_ACCOUNT,
      data: {
        ...VALID_XSTOCK_RAW_ACCOUNT.data,
        parsed: {
          ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed,
          info: {
            ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed.info,
            extensions: [
              ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed.info.extensions.filter(
                (ext) =>
                  ext.extension !== 'permanentDelegate' &&
                  ext.extension !== 'tokenMetadata',
              ),
              {
                extension: 'permanentDelegate',
                state: {
                  delegate: 'EvilDelegate1111111111111111111111111111111',
                },
              },
              {
                extension: 'tokenMetadata',
                state: {
                  symbol: 'FAKE2x',
                  name: 'Fake 2 xStock',
                  uri: SPOOF_URI,
                },
              },
            ],
          },
        },
      },
    };
    const validUnseeded = {
      ...VALID_XSTOCK_RAW_ACCOUNT,
      data: {
        ...VALID_XSTOCK_RAW_ACCOUNT.data,
        parsed: {
          ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed,
          info: {
            ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed.info,
            extensions: [
              ...VALID_XSTOCK_RAW_ACCOUNT.data.parsed.info.extensions.filter(
                (ext) => ext.extension !== 'tokenMetadata',
              ),
              {
                extension: 'tokenMetadata',
                state: {
                  symbol: 'REAL2x',
                  name: 'Real 2 xStock',
                  uri: 'https://xstocks-metadata.backed.fi/tokens/Solana/REAL2x/metadata.json',
                },
              },
            ],
          },
        },
      },
    };

    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.xstocks.fi') {
        return new Response(null, { status: 503 });
      }
      if (url.hostname === 'api.mainnet-beta.solana.com') {
        const { method, params } = JSON.parse(String(init?.body));
        if (method === 'getAccountInfo') {
          const target = String(params?.[0] ?? '');
          const value =
            target === FAKE_NVDAX_MINT
              ? spoofInvalidDelegate
              : target === AAPLX_MINT
                ? validUnseeded
                : PLAIN_SPL_RAW_ACCOUNT;
          return Response.json({ result: { context: { slot: 91 }, value } });
        }
        return Response.json({ result: { context: { slot: 91 }, value: [] } });
      }
      if (url.hostname === 'api.jup.ag') {
        return Response.json({
          inAmount: '100000000',
          outAmount: '70000000',
          router: 'metis',
        });
      }
      return Response.json({}, { status: 404 });
    });

    const service = createSolanaGuardService({});

    for (const trade of [
      { mint: FAKE_NVDAX_MINT, inputMint: USDC_MINT },
      { mint: USDC_MINT, inputMint: FAKE_NVDAX_MINT },
    ] as const) {
      const guard = await service.evaluateSolanaGuard(trade);
      expect(guard.verdict).toBe('BLOCK_RISK');
      expect(guard.reasonCodes).toContain('UNVERIFIED_INSTRUMENT_IDENTITY');
      expect(guard.safeRoute.allowed).toBe(false);
      expect(guard.safeRoute.requiresCautionAck).toBe(false);

      for (const mode of ['swap_with_memo', 'memo_only'] as const) {
        await expect(
          service.buildSafeRouteSwap({
            ...trade,
            amountAtomic: '100000000',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
            mode,
          }),
        ).rejects.toMatchObject({
          name: PolicyGateBlockedError.name,
          verdict: 'BLOCK_RISK',
          reasonCodes: ['UNVERIFIED_INSTRUMENT_IDENTITY'],
          requiresCautionAck: false,
        });
      }
    }

    // Matching-role unseeded mint still fails closed with uncached 503 during catalog outage
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.xstocks.fi') {
        return new Response(null, { status: 503 });
      }
      if (url.hostname === 'api.mainnet-beta.solana.com') {
        const { method } = JSON.parse(String(init?.body));
        if (method === 'getAccountInfo') {
          return Response.json({
            result: { context: { slot: 92 }, value: validUnseeded },
          });
        }
        return Response.json({ result: { context: { slot: 92 }, value: [] } });
      }
      return Response.json({}, { status: 404 });
    });
    const REAL_UNSEEDED = 'XsRea22222222222222222222222222222222222222';
    await expect(
      service.evaluateSolanaGuard({ mint: REAL_UNSEEDED }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GuardUpstreamDegradedError &&
        err.statusCode === 503 &&
        err.degradedReasonCodes.includes('ISSUER_VERIFICATION_UNAVAILABLE'),
    );
  });
});
