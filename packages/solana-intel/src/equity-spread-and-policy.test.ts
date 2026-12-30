import { USDC_MINT } from '@carapace/schemas';
import { describe, expect, it } from 'vitest';
import type { ParsedCoinGeckoTelemetry } from './coingecko-client.js';
import {
  XSTOCK_PEG_DISLOCATION_BPS,
  XSTOCK_PEG_DRIFT_BPS,
  classifyEquitySpreadBps,
  classifyExactEquitySpreadBand,
  equitySpreadSignalDirection,
} from './equity-spread.js';
import type { ParsedJupiterRoundTrip } from './jupiter-v2.js';
import {
  BACKED_XSTOCKS_DELEGATE,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  BACKED_XSTOCKS_MINT_AUTHORITY,
} from './rwa-registry.js';
import {
  type SniperRulesInput,
  evaluateSolanaSniperRules,
} from './sniper-rules.js';
import {
  type ParsedLargestAccounts,
  type ParsedSolanaMintAccount,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from './solana-rpc.js';
import type {
  EquityExecutionEvidence,
  EvaluatedXStockEquity,
} from './xstock-equity.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const DIA_REF_URL = 'https://api.diadata.org/v2/assets/stocks/NVDA';
const XSTOCKS_ASSET_URL = 'https://api.xstocks.fi/api/v2/public/assets/NVDAx';

function buildVerifiedXStockMint(mint: string): ParsedSolanaMintAccount {
  return {
    exists: true,
    isMint: true,
    accountOwner: TOKEN_2022_PROGRAM_ID,
    accountType: 'mint',
    tokenProgram: 'token-2022',
    decimals: 8,
    supplyAtomic: '100000000000000',
    supplyBigInt: 100_000_000_000_000n,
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
      {
        type: 'pausableConfig',
        risk: 'HIGH',
        details: {
          authority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
          paused: false,
        },
      },
      {
        type: 'confidentialTransferMint',
        risk: 'MEDIUM',
        details: {
          authority: BACKED_XSTOCKS_DELEGATE,
          autoApproveNewAccounts: false,
        },
      },
    ],
    scaledUiAmountConfig: null,
    metadataUri: null,
    slot: 300_000_000,
    degraded: false,
    sourceUrl: `https://solscan.io/token/${mint}`,
  };
}

function buildHealthyLargestAccounts(): ParsedLargestAccounts {
  return {
    top10ConcentrationBps: 1_200,
    top1ConcentrationBps: 300,
    accountCount: 20,
    excludedPoolAccountCount: 0,
    rawAccounts: [],
    slot: 300_000_000,
    observedAt: '2026-12-30T16:00:00.000Z',
    degraded: false,
  };
}

function buildHealthyMarket(
  overrides: Partial<ParsedCoinGeckoTelemetry> = {},
): ParsedCoinGeckoTelemetry {
  return {
    mint: NVDAX_MINT,
    symbol: 'NVDAx',
    name: 'NVIDIA xStock',
    priceUsd: '100.00000000',
    priceUsd1e8: 100_00000000n,
    liquidityUsd: '2500000.00',
    liquidityUsd1e8: 2_500_000n * 100_000_000n,
    fdvUsd: '50000000.00',
    fdvUsd1e8: 50_000_000n * 100_000_000n,
    volume24hUsd: '1000000.00',
    volume24h1e8: 1_000_000n * 100_000_000n,
    txns24h: 1_200,
    uniqueTraders24h: 400,
    poolCount: 4,
    poolAgeHours: 720,
    primaryPoolAddress: 'PoolAddr1111111111111111111111111111111111',
    knownPoolAddresses: ['PoolAddr1111111111111111111111111111111111'],
    gtScore: 92,
    gtVerified: true,
    categories: ['xStocks'],
    isRwaCatalogMatch: true,
    rawMetadata: {
      name: 'NVIDIA xStock',
      symbol: 'NVDAx',
      gtVerified: true,
      description: null,
      websites: [],
      socials: {},
      handles: [],
    },
    attribution: 'Data provided by CoinGecko',
    mintAuthorityHint: null,
    freezeAuthorityHint: null,
    top10FallbackBps: null,
    coingeckoCoinUrl: null,
    notFound: false,
    degraded: false,
    tierUsed: 'ANALYST',
    sourceUrl: 'https://www.coingecko.com/',
    ...overrides,
  };
}

function buildHealthyJupiter(
  overrides: Partial<
    ParsedJupiterRoundTrip & {
      readonly entryStatus?:
        | 'VALID'
        | 'NO_ROUTE'
        | 'INVALID_RESPONSE'
        | 'TIMEOUT_OR_DEGRADED';
      readonly exitStatus?:
        | 'VALID'
        | 'NO_ROUTE'
        | 'INVALID_RESPONSE'
        | 'TIMEOUT_OR_DEGRADED';
    }
  > = {},
): ParsedJupiterRoundTrip {
  return {
    inputMint: USDC_MINT,
    inputAmountAtomic: '100000000',
    entryOutAmountAtomic: '100000000',
    entryInUsdValue1e8: 100_00000000n,
    exitOutAmountAtomic: '99800000',
    roundTripLossBps: 20,
    router: 'iris',
    entryRouteAvailable: true,
    exitRouteAvailable: true,
    degraded: false,
    sourceUrl: 'https://api.jup.ag/swap/v2/order',
    ...overrides,
  };
}

function buildXStock(
  overrides: Partial<
    EvaluatedXStockEquity & {
      readonly executionEvidence?: {
        readonly tradingStatus?:
          | 'CONFIRMED_OPEN_UNHALTED'
          | 'CONFIRMED_CLOSED'
          | 'CONFIRMED_HALTED'
          | 'UNVERIFIED';
        readonly confirmedHalted?: boolean;
        readonly issuerOpenNow?: boolean | null;
      };
    }
  > = {},
): EvaluatedXStockEquity {
  return {
    isXStock: true,
    underlyingTicker: 'NVDA',
    referenceStatus: 'FRESH',
    referenceSource: 'DIA_LUMINA',
    dexPriceUsd: '100.00000000',
    rawDexPriceUsd: '100.00000000',
    dexPriceSource: 'JUPITER_USDC_EXECUTION',
    dexPriceUnavailableReason: null,
    referencePriceUsd: '100.00000000',
    spreadBps: 0,
    spreadLabel: 'COMPUTED',
    scaledUiMultiplier: '1',
    scaledUiMultiplierPending: false,
    scaledUiEffectiveTimestamp: null,
    referencePublishedAt: '2026-12-30T15:58:00.000Z',
    referenceSourceUrl: DIA_REF_URL,
    marketSession: 'REGULAR',
    xstockTradingOpen: true,
    isTradingHalted: false,
    marketSessionSourceUrl: XSTOCKS_ASSET_URL,
    ageSeconds: 120,
    unavailableReason: null,
    unavailableHttpStatus: null,
    ...overrides,
  };
}

function buildBaseInput(
  overrides: Partial<SniperRulesInput> = {},
): SniperRulesInput {
  return {
    mint: NVDAX_MINT,
    inputMint: USDC_MINT,
    amountAtomic: '100000000',
    maxSlippageBps: 100,
    solanaMint: buildVerifiedXStockMint(NVDAX_MINT),
    largestAccounts: buildHealthyLargestAccounts(),
    coingecko: buildHealthyMarket(),
    jupiter: buildHealthyJupiter(),
    xstock: buildXStock(),
    xstockSourceUrl: XSTOCKS_ASSET_URL,
    ...overrides,
  };
}

describe('equity-spread shared classifier (#81)', () => {
  it('exports the canonical 75 and 150 bps thresholds', () => {
    expect(XSTOCK_PEG_DRIFT_BPS).toBe(75);
    expect(XSTOCK_PEG_DISLOCATION_BPS).toBe(150);
  });

  const boundaryCases: ReadonlyArray<{
    readonly bps: number;
    readonly band: 'CLEAN' | 'DRIFT' | 'DISLOCATION';
    readonly direction: 'safe' | 'warn' | 'risk';
    readonly verdict: 'EXECUTE' | 'CAUTION' | 'WAIT_STALE_NAV';
    readonly score: number;
    readonly flagCode: string | null;
    readonly severity: 'MEDIUM' | 'HIGH' | null;
  }> = [
    {
      bps: 75,
      band: 'CLEAN',
      direction: 'safe',
      verdict: 'EXECUTE',
      score: 0,
      flagCode: null,
      severity: null,
    },
    {
      bps: -75,
      band: 'CLEAN',
      direction: 'safe',
      verdict: 'EXECUTE',
      score: 0,
      flagCode: null,
      severity: null,
    },
    {
      bps: 76,
      band: 'DRIFT',
      direction: 'warn',
      verdict: 'CAUTION',
      score: 20,
      flagCode: 'XSTOCK_PEG_DRIFT',
      severity: 'MEDIUM',
    },
    {
      bps: -76,
      band: 'DRIFT',
      direction: 'warn',
      verdict: 'CAUTION',
      score: 20,
      flagCode: 'XSTOCK_PEG_DRIFT',
      severity: 'MEDIUM',
    },
    {
      bps: 150,
      band: 'DRIFT',
      direction: 'warn',
      verdict: 'CAUTION',
      score: 20,
      flagCode: 'XSTOCK_PEG_DRIFT',
      severity: 'MEDIUM',
    },
    {
      bps: -150,
      band: 'DRIFT',
      direction: 'warn',
      verdict: 'CAUTION',
      score: 20,
      flagCode: 'XSTOCK_PEG_DRIFT',
      severity: 'MEDIUM',
    },
    {
      bps: 151,
      band: 'DISLOCATION',
      direction: 'risk',
      verdict: 'WAIT_STALE_NAV',
      score: 40,
      flagCode: 'XSTOCK_PEG_DISLOCATION',
      severity: 'HIGH',
    },
    {
      bps: -151,
      band: 'DISLOCATION',
      direction: 'risk',
      verdict: 'WAIT_STALE_NAV',
      score: 40,
      flagCode: 'XSTOCK_PEG_DISLOCATION',
      severity: 'HIGH',
    },
  ];

  it.each(boundaryCases)(
    'classifies $bps bps consistently across helpers and sniper rules',
    async ({ bps, band, direction, verdict, score, flagCode, severity }) => {
      expect(classifyEquitySpreadBps(bps)).toBe(band);
      expect(equitySpreadSignalDirection(bps)).toBe(direction);

      const ref = 100_00000000n;
      const denom = 10_000n;
      const num = ref * (10_000n + BigInt(bps));
      expect(
        classifyExactEquitySpreadBand({
          numerator: num,
          denominator: denom,
          referencePriceUsd1e8: ref,
        }),
      ).toBe(band);

      const result = await evaluateSolanaSniperRules(
        buildBaseInput({
          xstock: buildXStock({ spreadBps: bps }),
        }),
      );
      expect(result.verdict).toBe(verdict);
      expect(result.riskScore).toBe(score);

      const signed = `${bps >= 0 ? '+' : ''}${bps} bps`;
      if (flagCode === null) {
        expect(result.reasonCodes).not.toContain('XSTOCK_PEG_DRIFT');
        expect(result.reasonCodes).not.toContain('XSTOCK_PEG_DISLOCATION');
      } else {
        const flag = result.flags.find((item) => item.code === flagCode);
        expect(flag).toBeDefined();
        expect(flag?.severity).toBe(severity);
        expect(flag?.category).toBe('XSTOCK_PEG');
        expect(flag?.sourceUrl).toBe(DIA_REF_URL);
        expect(flag?.observedValue).toBe(`${signed} · 120s age`);
        expect(flag?.message).toBe(
          flagCode === 'XSTOCK_PEG_DISLOCATION'
            ? `Computed per-share Solana DEX price diverges ${signed} (> 150 bps) from DIA Lumina v2 reference (120s old).`
            : `Computed per-share Solana DEX price drifts ${signed} (76-150 bps) from DIA Lumina v2 reference (120s old).`,
        );
      }
    },
  );

  it('classifies exact fractional bps boundaries without truncation and fails closed on non-positive inputs', () => {
    const ref = 100_00000000n;
    const denom = 100_000_000n;
    // Exact 75.0000 bps -> CLEAN; 75.0001 bps -> DRIFT
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 100_750_000n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('CLEAN');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 100_750_001n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DRIFT');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 99_250_000n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('CLEAN');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 99_249_999n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DRIFT');
    // Exact 150.0000 bps -> DRIFT; 150.0001 bps -> DISLOCATION
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 101_500_000n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DRIFT');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 101_500_001n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DISLOCATION');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 98_500_000n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DRIFT');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * 98_499_999n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DISLOCATION');
    // Non-positive values fail closed
    expect(
      classifyExactEquitySpreadBand({
        numerator: 0n,
        denominator: denom,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DISLOCATION');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * denom,
        denominator: 0n,
        referencePriceUsd1e8: ref,
      }),
    ).toBe('DISLOCATION');
    expect(
      classifyExactEquitySpreadBand({
        numerator: ref * denom,
        denominator: denom,
        referencePriceUsd1e8: -1n,
      }),
    ).toBe('DISLOCATION');
  });
});

describe('Jupiter quote status distinction (#79)', () => {
  it('keeps NO_EXIT_ROUTE (BLOCK_RISK) when exitStatus is NO_ROUTE', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        jupiter: buildHealthyJupiter({
          entryStatus: 'VALID',
          exitStatus: 'NO_ROUTE',
          exitRouteAvailable: false,
          exitOutAmountAtomic: null,
          roundTripLossBps: null,
          degraded: false,
        }),
      }),
    );
    expect(result.verdict).toBe('BLOCK_RISK');
    expect(result.reasonCodes).toContain('NO_EXIT_ROUTE');
    expect(result.reasonCodes).not.toContain('JUPITER_QUOTE_INVALID');
    expect(result.reasonCodes).not.toContain('JUPITER_QUOTE_TIMEOUT');
  });

  it('emits JUPITER_QUOTE_INVALID (CAUTION) without NO_EXIT_ROUTE or timeout when exitStatus is INVALID_RESPONSE', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        jupiter: buildHealthyJupiter({
          entryStatus: 'VALID',
          exitStatus: 'INVALID_RESPONSE',
          exitRouteAvailable: false,
          exitOutAmountAtomic: null,
          roundTripLossBps: null,
          degraded: false,
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.riskScore).toBe(20);
    const invalidFlag = result.flags.find(
      (flag) => flag.code === 'JUPITER_QUOTE_INVALID',
    );
    expect(invalidFlag).toMatchObject({
      severity: 'MEDIUM',
      category: 'EXIT_SIM',
      observedValue: 'invalid reverse quote',
    });
    expect(result.reasonCodes).not.toContain('NO_EXIT_ROUTE');
    expect(result.reasonCodes).not.toContain('JUPITER_QUOTE_TIMEOUT');
  });

  it('emits JUPITER_QUOTE_TIMEOUT (CAUTION) when exitStatus is TIMEOUT_OR_DEGRADED', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        jupiter: buildHealthyJupiter({
          entryStatus: 'VALID',
          exitStatus: 'TIMEOUT_OR_DEGRADED',
          exitRouteAvailable: false,
          exitOutAmountAtomic: null,
          roundTripLossBps: null,
          degraded: true,
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.riskScore).toBe(20);
    expect(result.reasonCodes).toContain('JUPITER_QUOTE_TIMEOUT');
    expect(result.reasonCodes).not.toContain('NO_EXIT_ROUTE');
    expect(result.reasonCodes).not.toContain('JUPITER_QUOTE_INVALID');
  });

  it('emits JUPITER_QUOTE_INVALID (CAUTION) instead of NO_ENTRY_ROUTE or NO_POOL when entryStatus is INVALID_RESPONSE', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        jupiter: buildHealthyJupiter({
          entryStatus: 'INVALID_RESPONSE',
          entryRouteAvailable: false,
          entryOutAmountAtomic: null,
          entryInUsdValue1e8: null,
          exitRouteAvailable: false,
          exitOutAmountAtomic: null,
          roundTripLossBps: null,
          degraded: false,
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.riskScore).toBe(20);
    const invalidFlag = result.flags.find(
      (flag) => flag.code === 'JUPITER_QUOTE_INVALID',
    );
    expect(invalidFlag).toMatchObject({
      severity: 'MEDIUM',
      category: 'EXIT_SIM',
      observedValue: 'invalid entry quote',
    });
    expect(result.reasonCodes).not.toContain('NO_ENTRY_ROUTE');
    expect(result.reasonCodes).not.toContain('NO_ACTIVE_POOL');
    expect(result.reasonCodes).not.toContain('NO_EXIT_ROUTE');
    expect(result.reasonCodes).not.toContain('JUPITER_QUOTE_TIMEOUT');
  });
});

function buildExecutionEvidence(
  overrides: Partial<EquityExecutionEvidence>,
): EquityExecutionEvidence {
  return {
    underlyingTicker: 'NVDA',
    securityMint: NVDAX_MINT,
    referenceSource: 'DIA_LUMINA',
    referencePublishedAtMs: Date.parse('2026-12-22T15:29:40Z'),
    referenceStaleFlag: false,
    issuerSession: 'REGULAR',
    hasAuthoritativeSession: true,
    issuerOpenNow: true,
    assetTradingHalted: false,
    marketTradingHalted: false,
    atomicTradingHalted: false,
    assetObservedAtMs: Date.parse('2026-12-22T15:30:00Z'),
    statusObservedAtMs: Date.parse('2026-12-22T15:30:00Z'),
    nextSessionChangeAtMs: null,
    tradingStatus: 'CONFIRMED_OPEN_UNHALTED',
    confirmedHalted: false,
    eligibleForAutoExecute: true,
    ...overrides,
  };
}

describe('xStocks executionEvidence session and halt rules (#77)', () => {
  it('downgrades UNVERIFIED tradingStatus with fresh aligned DIA quote to CAUTION', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 10,
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'UNVERIFIED',
            confirmedHalted: false,
            issuerOpenNow: null,
            marketTradingHalted: null,
            atomicTradingHalted: null,
            eligibleForAutoExecute: false,
          }),
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.riskScore).toBe(20);
    const flag = result.flags.find(
      (item) => item.code === 'EQUITY_REFERENCE_UNAVAILABLE',
    );
    expect(flag).toMatchObject({
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      observedValue: 'xStocks halt status unverified',
    });
  });

  it('does not duplicate EQUITY_REFERENCE_UNAVAILABLE when already present for UNVERIFIED status', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: null,
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'UNVERIFIED',
            confirmedHalted: false,
            issuerOpenNow: null,
            marketTradingHalted: null,
            atomicTradingHalted: null,
            eligibleForAutoExecute: false,
          }),
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    const matches = result.flags.filter(
      (item) => item.code === 'EQUITY_REFERENCE_UNAVAILABLE',
    );
    expect(matches).toHaveLength(1);
  });

  it('emits EQUITY_MARKET_CLOSED CAUTION when UNVERIFIED has issuerOpenNow: false', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 5,
          marketSession: 'REGULAR',
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'UNVERIFIED',
            confirmedHalted: false,
            issuerOpenNow: false,
            eligibleForAutoExecute: false,
          }),
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.riskScore).toBe(15);
    const flag = result.flags.find(
      (item) => item.code === 'EQUITY_MARKET_CLOSED',
    );
    expect(flag).toMatchObject({
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      observedValue: 'openNow=false (issuer reports trading closed)',
    });
  });

  it('still emits CAUTION when UNVERIFIED occurs during EXTENDED off-hours', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 5,
          marketSession: 'EXTENDED',
          executionEvidence: buildExecutionEvidence({
            issuerSession: 'EXTENDED',
            tradingStatus: 'UNVERIFIED',
            confirmedHalted: false,
            issuerOpenNow: null,
            marketTradingHalted: null,
            atomicTradingHalted: null,
            eligibleForAutoExecute: false,
          }),
        }),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.reasonCodes).toContain('EQUITY_OFF_HOURS');
    expect(result.reasonCodes).toContain('EQUITY_REFERENCE_UNAVAILABLE');
  });

  it('emits WAIT_STALE_NAV HIGH EQUITY_MARKET_CLOSED when confirmedHalted is true even during REGULAR hours', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 0,
          marketSession: 'REGULAR',
          isTradingHalted: false,
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'CONFIRMED_HALTED',
            confirmedHalted: true,
            issuerOpenNow: true,
            marketTradingHalted: true,
            eligibleForAutoExecute: false,
          }),
        }),
      }),
    );
    expect(result.verdict).toBe('WAIT_STALE_NAV');
    expect(result.riskScore).toBe(35);
    const flag = result.flags.find(
      (item) => item.code === 'EQUITY_MARKET_CLOSED',
    );
    expect(flag).toMatchObject({
      severity: 'HIGH',
      category: 'XSTOCK_PEG',
      observedValue: 'xStocks trading halted',
    });
  });

  it('returns EXECUTE when CONFIRMED_OPEN_UNHALTED and fresh aligned DIA quote are present', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 0,
          marketSession: 'REGULAR',
          isTradingHalted: false,
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'CONFIRMED_OPEN_UNHALTED',
            confirmedHalted: false,
            issuerOpenNow: true,
            eligibleForAutoExecute: true,
          }),
        }),
      }),
    );
    expect(result.verdict).toBe('EXECUTE');
    expect(result.riskScore).toBe(0);
    expect(result.reasonCodes).toEqual(['REGULATED_RWA_AUTHORITY']);
  });
});

describe('disabled optional market coverage for verified xStocks (#73)', () => {
  function buildDisabledMarket(): ParsedCoinGeckoTelemetry {
    return buildHealthyMarket({
      priceUsd: null,
      priceUsd1e8: null,
      liquidityUsd: null,
      liquidityUsd1e8: null,
      fdvUsd: null,
      fdvUsd1e8: null,
      volume24hUsd: null,
      volume24h1e8: null,
      txns24h: null,
      uniqueTraders24h: null,
      poolCount: 0,
      poolAgeHours: null,
      primaryPoolAddress: null,
      knownPoolAddresses: [],
      gtScore: null,
      gtVerified: false,
      degraded: true,
      tierUsed: 'UNAVAILABLE',
    });
  }

  function buildVerifiedUsdcMint(): ParsedSolanaMintAccount {
    return {
      exists: true,
      isMint: true,
      accountOwner: SPL_TOKEN_PROGRAM_ID,
      accountType: 'mint',
      tokenProgram: 'spl-token',
      decimals: 6,
      supplyAtomic: '1000000000000',
      supplyBigInt: 1_000_000_000_000n,
      mintAuthority: 'BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG',
      mintAuthorityActive: true,
      freezeAuthority: '7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar',
      freezeAuthorityActive: true,
      token2022Extensions: [],
      scaledUiAmountConfig: null,
      metadataUri: null,
      slot: 300_000_000,
      degraded: false,
      sourceUrl: `https://solscan.io/token/${USDC_MINT}`,
    };
  }

  function buildOpenUnhaltedXStock(
    overrides: Parameters<typeof buildXStock>[0] = {},
  ): EvaluatedXStockEquity {
    return buildXStock({
      referenceStatus: 'FRESH',
      spreadBps: 0,
      marketSession: 'REGULAR',
      isTradingHalted: false,
      executionEvidence: buildExecutionEvidence({
        tradingStatus: 'CONFIRMED_OPEN_UNHALTED',
        confirmedHalted: false,
        issuerOpenNow: true,
      }),
      ...overrides,
    });
  }

  it('returns EXECUTE with INFO MARKET_UNAVAILABLE on verified open unhalted BUY when disabled', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock(),
      }),
    );
    expect(result.verdict).toBe('EXECUTE');
    expect(result.riskScore).toBe(0);
    const flag = result.flags.find(
      (item) => item.code === 'MARKET_UNAVAILABLE',
    );
    expect(flag).toMatchObject({
      severity: 'INFO',
      observedValue: 'Market provider disabled',
      message: 'Optional market evidence unavailable.',
    });
  });

  it('returns EXECUTE with INFO MARKET_UNAVAILABLE on verified open unhalted SELL when disabled', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        mint: USDC_MINT,
        inputMint: NVDAX_MINT,
        solanaMint: buildVerifiedUsdcMint(),
        held: buildVerifiedXStockMint(NVDAX_MINT),
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock(),
      }),
    );
    expect(result.verdict).toBe('EXECUTE');
    expect(result.riskScore).toBe(0);
    const flag = result.flags.find(
      (item) => item.code === 'MARKET_UNAVAILABLE',
    );
    expect(flag).toMatchObject({
      severity: 'INFO',
      observedValue: 'Market provider disabled',
    });
  });

  it('keeps MEDIUM CAUTION for real market provider failures (disabled: false)', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: false,
        neutral: true,
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock(),
      }),
    );
    expect(result.verdict).toBe('CAUTION');
    expect(result.riskScore).toBe(20);
    const flag = result.flags.find(
      (item) => item.code === 'MARKET_UNAVAILABLE',
    );
    expect(flag).toMatchObject({
      severity: 'MEDIUM',
      observedValue: 'telemetry degraded',
    });
  });

  it('keeps MEDIUM CAUTION for non-equity and unverified-authority disabled cases', async () => {
    const nonEquity = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock({ isXStock: false }),
      }),
    );
    expect(nonEquity.verdict).toBe('CAUTION');
    expect(
      nonEquity.flags.find((item) => item.code === 'MARKET_UNAVAILABLE')
        ?.severity,
    ).toBe('MEDIUM');

    const unverifiedMint = buildVerifiedXStockMint(NVDAX_MINT);
    const spoofed = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        solanaMint: {
          ...unverifiedMint,
          mintAuthority: '11111111111111111111111111111111',
        },
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock(),
      }),
    );
    expect(spoofed.verdict).toBe('BLOCK_RISK');
    expect(
      spoofed.flags.find((item) => item.code === 'MARKET_UNAVAILABLE')
        ?.severity,
    ).toBe('MEDIUM');
  });

  it('keeps MEDIUM MARKET_UNAVAILABLE when securityIdentityFailure is present', async () => {
    const result = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        securityIdentityFailure: {
          code: 'ISSUER_AUTHORITY_MISMATCH',
          message: 'Issuer authorities do not match canonical role set.',
          mint: NVDAX_MINT,
        },
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock(),
      }),
    );
    expect(result.verdict).toBe('BLOCK_RISK');
    expect(
      result.flags.find((item) => item.code === 'MARKET_UNAVAILABLE')?.severity,
    ).toBe('MEDIUM');
  });

  it('preserves peg drift (+100 bps), high concentration (93.70%), UNVERIFIED status, and CONFIRMED_HALTED restrictions when disabled', async () => {
    const drift = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock({ spreadBps: 100 }),
      }),
    );
    expect(drift.verdict).toBe('CAUTION');
    expect(drift.riskScore).toBe(20);
    expect(drift.reasonCodes).toContain('XSTOCK_PEG_DRIFT');

    const concentrated = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        largestAccounts: {
          ...buildHealthyLargestAccounts(),
          top10ConcentrationBps: 9_370,
        },
        coingecko: buildDisabledMarket(),
        xstock: buildOpenUnhaltedXStock(),
      }),
    );
    expect(concentrated.verdict).toBe('CAUTION');
    expect(concentrated.riskScore).toBe(35);
    expect(concentrated.reasonCodes).toContain('HIGH_HOLDER_CONCENTRATION');

    const unverifiedStatus = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        coingecko: buildDisabledMarket(),
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 0,
          marketSession: 'REGULAR',
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'UNVERIFIED',
            confirmedHalted: false,
            issuerOpenNow: null,
          }),
        }),
      }),
    );
    expect(unverifiedStatus.verdict).toBe('CAUTION');
    expect(unverifiedStatus.riskScore).toBe(20);
    expect(unverifiedStatus.reasonCodes).toContain(
      'EQUITY_REFERENCE_UNAVAILABLE',
    );

    const halted = await evaluateSolanaSniperRules(
      buildBaseInput({
        disabled: true,
        neutral: true,
        coingecko: buildDisabledMarket(),
        xstock: buildXStock({
          referenceStatus: 'FRESH',
          spreadBps: 0,
          marketSession: 'REGULAR',
          isTradingHalted: false,
          executionEvidence: buildExecutionEvidence({
            tradingStatus: 'CONFIRMED_HALTED',
            confirmedHalted: true,
            issuerOpenNow: true,
          }),
        }),
      }),
    );
    expect(halted.verdict).toBe('WAIT_STALE_NAV');
    expect(halted.riskScore).toBe(35);
    expect(halted.reasonCodes).toContain('EQUITY_MARKET_CLOSED');
  });
});
