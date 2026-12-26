import type { SolanaGuardResponse } from '@carapace/schemas';
import { expect, it } from 'vitest';
import { buildSniperCheckRows, inferSourceBadge } from './sniper-rows.js';

function makeGuardFixture(
  overrides: Partial<SolanaGuardResponse> & {
    readonly tokenProgram?: SolanaGuardResponse['telemetry']['tokenProgram'];
  } = {},
): SolanaGuardResponse {
  const tokenProgram = overrides.tokenProgram ?? 'spl-token';
  return {
    schemaVersion: '1.0.0',
    chain: 'solana',
    mint: 'ANunp3yMievfkj2L6C7AgaQMyNPvY856bExwx1QqUNN2',
    symbol: null,
    dataMode: 'LIVE_ANALYST',
    recordedAt: null,
    evaluatedAt: '2026-12-26T00:00:00.000Z',
    auditHash: 'a'.repeat(64),
    verdict: overrides.verdict ?? 'BLOCK_RISK',
    riskScore: overrides.riskScore ?? 100,
    reasonCodes: overrides.reasonCodes ?? ['NOT_A_TOKEN_MINT'],
    flags: overrides.flags ?? [],
    telemetry: {
      tokenProgram,
      decimals: 0,
      supplyAtomic: '0',
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      token2022Extensions: [],
      top10ConcentrationBps: null,
      coingecko: {
        priceUsd: null,
        liquidityUsd: null,
        volume24hUsd: null,
        fdvUsd: null,
        gtScore: null,
        gtVerified: false,
        poolAgeHours: null,
        attribution: 'On-chain data provided by GeckoTerminal',
        sourceUrl:
          'https://www.geckoterminal.com/solana/tokens/ANunp3yMievfkj2L6C7AgaQMyNPvY856bExwx1QqUNN2',
      },
      jupiterSimulation: {
        inputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        inputMintSymbol: 'USDC',
        inputMintDecimals: 6,
        inputMintDefaulted: false,
        inputAmountAtomic: '990000',
        entryOutAmountAtomic: null,
        exitOutAmountAtomic: null,
        roundTripLossBps: null,
        spotDivergenceBps: null,
        router: null,
        exitRouteAvailable: false,
        sourceUrl:
          'https://jup.ag/swap/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v-ANunp3yMievfkj2L6C7AgaQMyNPvY856bExwx1QqUNN2',
      },
      xstockPeg: {
        isXStock: false,
        underlyingTicker: null,
        referenceStatus: 'NOT_APPLICABLE',
        referenceSource: null,
        marketSession: null,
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
    narrative: {
      status: 'SHORT_CIRCUITED',
      summary: 'Deterministic gate returned BLOCK_RISK.',
      invalidationTriggers: [],
      citations: [],
      droppedMalformedCards: 0,
      metadataQuarantined: true,
      llmTelemetry: {
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
      },
    },
    safeRoute: {
      allowed: false,
      requiresCautionAck: false,
      protocolFeeBps: 0,
      protocolFeeNotice: '0 bps',
      buildEndpoint: '/api/v1/swap/build',
    },
  };
}

it.each([
  ['https://solscan.io/token', 'RPC ↗'],
  ['https://jup.ag', 'Jup ↗'],
  ['https://api.jup.ag/swap', 'Jup ↗'],
  ['https://api.diadata.org/v2/quotation/stocks/NVDA', 'DIA ↗'],
  ['https://api.diadata.org/v2/quotation/etfs/SPY', 'DIA ↗'],
  ['https://xstocks.fi/assets/TSLAx', 'xStocks ↗'],
  ['https://api.xstocks.fi/api/v2/public/assets/TSLAx', 'xStocks ↗'],
  ['https://example.org/solscan.io', 'GT ↗'],
  ['https://jup.ag.example.org', 'GT ↗'],
  ['https://xstocks.fi.example.org', 'GT ↗'],
  ['http://api.diadata.org/v2/quotation/stocks/NVDA', 'GT ↗'],
  ['https://hermes.pyth.network/v2/price_feeds', 'GT ↗'],
  ['http://api.xstocks.fi', 'GT ↗'],
  ['invalid', 'GT ↗'],
])('classifies citation %s by HTTPS host', (url, expected) => {
  expect(inferSourceBadge(url, 'GT ↗')).toBe(expected);
});

it('omits TOKEN_PROGRAM_CLEAN when tokenProgram is unknown and retains it for valid mints', () => {
  const nonMintRows = buildSniperCheckRows(
    makeGuardFixture({
      tokenProgram: 'unknown',
      verdict: 'BLOCK_RISK',
      reasonCodes: ['NOT_A_TOKEN_MINT'],
    }),
  );
  expect(nonMintRows.map((row) => row.code)).not.toContain(
    'TOKEN_PROGRAM_CLEAN',
  );

  const missingRows = buildSniperCheckRows(
    makeGuardFixture({
      tokenProgram: 'unknown',
      verdict: 'NO_POOL',
      reasonCodes: ['MINT_NOT_FOUND'],
    }),
  );
  expect(missingRows.map((row) => row.code)).not.toContain(
    'TOKEN_PROGRAM_CLEAN',
  );

  const splRows = buildSniperCheckRows(
    makeGuardFixture({
      tokenProgram: 'spl-token',
      verdict: 'NO_POOL',
      reasonCodes: ['NO_ACTIVE_POOL', 'NO_ENTRY_ROUTE'],
    }),
  );
  expect(splRows.map((row) => row.code)).toContain('TOKEN_PROGRAM_CLEAN');

  const token2022Rows = buildSniperCheckRows(
    makeGuardFixture({
      tokenProgram: 'token-2022',
      verdict: 'NO_POOL',
      reasonCodes: ['NO_ACTIVE_POOL', 'NO_ENTRY_ROUTE'],
    }),
  );
  expect(token2022Rows.map((row) => row.code)).toContain('TOKEN_PROGRAM_CLEAN');
});
