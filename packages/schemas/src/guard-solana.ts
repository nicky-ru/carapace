import { z } from 'zod';
import {
  CitationLinkSchema,
  DataModeSchema,
  FlagSeveritySchema,
  GuardVerdictSchema,
  HttpsUrlSchema,
  ReasonCodeSchema,
  RiskFlagSchema,
} from './verdict.js';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

export const MINT_DESCRIPTION = `Target output Solana SPL or Token-2022 mint (base58). Carapace evaluates verified tokenized stock/ETF pairs against approved settlement assets: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). For buys, pass the verified tokenized stock/ETF mint to acquire; for sells/exits, pass an approved settlement mint (USDC, USDT, or WSOL) as mint and the verified tokenized stock/ETF mint as inputMint. Non-stock pairs, same-mint pairs, settlement-to-settlement pairs, and unsupported settlement assets return HTTP 422 UNSUPPORTED_INSTRUMENT.`;

export const INPUT_MINT_DESCRIPTION = `Input payment or held tokenized stock/ETF mint (base58). Optional: defaults to USDC (${USDC_MINT}, 6 decimals) when omitted. Carapace evaluates verified tokenized stock/ETF pairs against approved settlement assets: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). Pass WSOL (${WSOL_MINT}, 9 decimals) or USDT (${USDT_MINT}, 6 decimals) explicitly when quoting or paying in SOL or USDT so amountAtomic is not interpreted as USDC base units; when selling/exiting back to USDC, USDT, or SOL, pass the verified tokenized stock/ETF mint here and the approved settlement mint as mint.`;

export const AMOUNT_ATOMIC_DESCRIPTION =
  'Trade input amount as a positive integer string (native BigInt) in inputMint base units (e.g. 6 decimals for USDC: "100000000" = 100 USDC; 9 decimals for SOL/WSOL: "1000000000" = 1 SOL).';

export const SolanaMintSchema = z
  .string()
  .regex(
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
    'Invalid Solana base58 mint or public key',
  );
export type SolanaMint = z.infer<typeof SolanaMintSchema>;

export const AtomicAmountSchema = z
  .string()
  .regex(
    /^[1-9][0-9]*$/,
    'amountAtomic must be a positive integer base-unit string',
  );
export type AtomicAmount = z.infer<typeof AtomicAmountSchema>;

export const NonNegativeAtomicAmountSchema = z
  .string()
  .regex(
    /^(0|[1-9][0-9]*)$/,
    'Atomic amount must be a non-negative integer string',
  );

const MODE_DESCRIPTION =
  'Telemetry mode: "live" (default) or deprecated "replay" (scheduled for removal).';

export const SolanaGuardRequestSchema = z.object({
  mint: SolanaMintSchema.describe(MINT_DESCRIPTION),
  inputMint: SolanaMintSchema.default(USDC_MINT).describe(
    INPUT_MINT_DESCRIPTION,
  ),
  amountAtomic: AtomicAmountSchema.default('100000000').describe(
    AMOUNT_ATOMIC_DESCRIPTION,
  ),
  maxSlippageBps: z.number().int().min(1).max(1000).default(150),
  mode: z.enum(['live', 'replay']).default('live').describe(MODE_DESCRIPTION),
  explain: z.boolean().default(false),
});
export type SolanaGuardRequest = z.infer<typeof SolanaGuardRequestSchema>;
export type SolanaGuardRequestInput = z.input<typeof SolanaGuardRequestSchema>;

export const Token2022ExtensionSummarySchema = z.object({
  type: z.string().min(1),
  risk: FlagSeveritySchema,
  details: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
});
export type Token2022ExtensionSummary = z.infer<
  typeof Token2022ExtensionSummarySchema
>;

export const CoinGeckoAttributionSchema = z.enum([
  'Data provided by CoinGecko',
  'On-chain data provided by GeckoTerminal',
]);

export const EquityMarketSessionSchema = z.enum([
  'REGULAR',
  'EXTENDED',
  'OVERNIGHT',
  'CLOSED',
]);
export type EquityMarketSession = z.infer<typeof EquityMarketSessionSchema>;

export const EquityReferenceSourceSchema = z.enum([
  'DIA_LUMINA',
  'XSTOCKS_ISSUER',
]);
export type EquityReferenceSource = z.infer<typeof EquityReferenceSourceSchema>;

export const SolanaGuardResponseSchema = z.object({
  schemaVersion: z.literal('2.0.0'),
  chain: z.literal('solana'),
  mint: SolanaMintSchema,
  symbol: z.string().nullable(),
  dataMode: DataModeSchema,
  recordedAt: z.string().datetime({ offset: true }).nullable(),
  evaluatedAt: z.string().datetime({ offset: true }),
  auditHash: z.string().regex(/^[a-f0-9]{64}$/),

  verdict: GuardVerdictSchema,
  riskScore: z.number().int().min(0).max(100),
  reasonCodes: z.array(ReasonCodeSchema),
  flags: z.array(RiskFlagSchema),

  telemetry: z.object({
    tokenProgram: z.enum(['spl-token', 'token-2022', 'unknown']),
    decimals: z.number().int().min(0).max(18),
    supplyAtomic: NonNegativeAtomicAmountSchema,
    mintAuthorityActive: z.boolean(),
    freezeAuthorityActive: z.boolean(),
    token2022Extensions: z.array(Token2022ExtensionSummarySchema),
    top10ConcentrationBps: z.number().int().min(0).max(10_000).nullable(),
    holders: z
      .object({
        status: z.enum(['MEASURED', 'UNAVAILABLE', 'NOT_APPLICABLE']),
        slot: z.number().nullable(),
        observedAt: z.string().nullable(),
        excludedPools: z.number(),
      })
      .optional(),
    heldToken: z
      .object({
        mint: SolanaMintSchema,
        symbol: z.string().nullable(),
        issuerStatus: z.enum([
          'VERIFIED',
          'REJECTED',
          'UNLISTED',
          'UNAVAILABLE',
        ]),
        mintAuthorityActive: z.boolean(),
        freezeAuthorityActive: z.boolean(),
        extensions: z.array(Token2022ExtensionSummarySchema),
      })
      .optional(),
    issuerVerification: z
      .object({
        issuer: z.string().nullable(),
        source: z.enum(['PINNED', 'REPLAY', 'XSTOCKS_V2']).nullable(),
        status: z.enum(['VERIFIED', 'UNLISTED', 'REJECTED', 'UNAVAILABLE']),
      })
      .optional(),
    market: z.object({
      status: z.enum(['DISABLED', 'AVAILABLE', 'FAILED']).optional(),
      available: z.boolean().optional(),
      priceUsd: z.string().nullable(),
      liquidityUsd: z.string().nullable(),
      volume24hUsd: z.string().nullable(),
      fdvUsd: z.string().nullable(),
      gtScore: z.number().nullable(),
      gtVerified: z.boolean(),
      poolAgeHours: z.number().nullable(),
      attribution: CoinGeckoAttributionSchema.nullable(),
      sourceUrl: HttpsUrlSchema,
    }),
    jupiterSimulation: z.object({
      inputMint: SolanaMintSchema,
      inputMintSymbol: z
        .string()
        .nullable()
        .default(null)
        .describe(
          'Resolved symbol for inputMint when known (e.g. USDC, SOL, USDT), or null if unknown.',
        ),
      inputMintDecimals: z
        .number()
        .int()
        .min(0)
        .max(18)
        .nullable()
        .default(null)
        .describe(
          'Decimal precision of inputMint (e.g. 6 for USDC, 9 for SOL), or null if unavailable.',
        ),
      inputMintDefaulted: z
        .boolean()
        .default(false)
        .describe(
          'True when inputMint was omitted from the request and Carapace defaulted to USDC (6 decimals).',
        ),
      inputAmountAtomic: NonNegativeAtomicAmountSchema,
      entryOutAmountAtomic: NonNegativeAtomicAmountSchema.nullable(),
      exitOutAmountAtomic: NonNegativeAtomicAmountSchema.nullable(),
      roundTripLossBps: z.number().int().nullable(),
      spotDivergenceBps: z.number().int().nullable().default(null),
      router: z.string().nullable(),
      exitRouteAvailable: z.boolean(),
      sourceUrl: HttpsUrlSchema,
    }),
    xstockPeg: z.object({
      isXStock: z.boolean(),
      underlyingTicker: z.string().nullable(),
      referenceStatus: z
        .enum([
          'FRESH',
          'UNVERIFIED_AGE',
          'STALE',
          'UNAVAILABLE',
          'NOT_APPLICABLE',
        ])
        .describe(
          'Equity reference price freshness/availability independent of exchange hours. FRESH when a timestamped DIA Lumina v2 quote is <= 900s old and not marked stale; UNVERIFIED_AGE when backed by an un-timestamped xStocks Issuer v2 /price-data quote (caps verdict at CAUTION); STALE when DIA Lumina v2 reports Stale or age > 900s; UNAVAILABLE when no quote could be used; NOT_APPLICABLE for non-xStock tokens.',
        ),
      referenceSource: EquityReferenceSourceSchema.nullable()
        .default(null)
        .describe(
          'Upstream off-chain equity reference provider used for spread calculation: DIA_LUMINA (regular US hours primary), XSTOCKS_ISSUER (24/5 extended/overnight and DIA fallback), or null when unavailable/not applicable.',
        ),
      marketSession: EquityMarketSessionSchema.nullable()
        .default(null)
        .describe(
          'Underlying equity / xStock trading session at evaluation time: REGULAR (NYSE/Nasdaq 09:30-16:00 ET), EXTENDED (pre-/post-market 24/5), OVERNIGHT (24/5 overnight), CLOSED (weekend/holiday/halted), or null when unknown/not applicable.',
        ),
      xstockTradingOpen: z
        .boolean()
        .nullable()
        .default(null)
        .describe(
          'Whether xStocks 24/5 trading/issuance session is currently open, or null when unknown/not applicable.',
        ),
      referenceAgeSeconds: z
        .number()
        .int()
        .min(0)
        .nullable()
        .default(null)
        .describe(
          'Whole seconds elapsed since the upstream reference quote timestamp (DIA Lumina v2 Time), or null when unavailable or UNVERIFIED_AGE (xStocks Issuer v2 /price-data omits a quote timestamp).',
        ),
      dexPriceSource: z
        .enum(['MARKET_PROVIDER', 'JUPITER_USDC_EXECUTION'])
        .nullable()
        .optional()
        .describe(
          'Jupiter execution uses the requested trade size and assumes 1 USDC = 1 USD. It includes route impact and fees.',
        ),
      dexPriceUnavailableReason: z
        .enum([
          'NON_USDC_PAIR',
          'NO_MATCHING_ORDER',
          'INVALID_AMOUNT_OR_DECIMALS',
          'INVALID_MULTIPLIER',
        ])
        .nullable()
        .optional(),
      dexPriceUsd: z
        .string()
        .nullable()
        .describe(
          'Per-share DEX USD price normalized by Token-2022 scaledUiAmountConfig active multiplier when present.',
        ),
      referencePriceUsd: z.string().nullable(),
      spreadBps: z.number().int().nullable(),
      spreadLabel: z.literal('COMPUTED').nullable(),
      scaledUiMultiplier: z.string().nullable().default(null),
      referencePublishedAt: z.string().datetime({ offset: true }).nullable(),
      referenceSourceUrl: HttpsUrlSchema.nullable(),
    }),
  }),

  narrative: z.object({
    status: z.enum(['SHORT_CIRCUITED', 'GENERATED', 'FALLBACK_DETERMINISTIC']),
    summary: z.string().nullable(),
    invalidationTriggers: z.array(z.string()),
    citations: z.array(CitationLinkSchema),
    droppedMalformedCards: z.number().int().min(0),
    metadataQuarantined: z.boolean(),
    llmTelemetry: z.object({
      model: z.string().nullable(),
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      estimatedCostUsd: z.number().min(0),
    }),
  }),

  safeRoute: z.object({
    allowed: z.boolean(),
    requiresCautionAck: z.boolean(),
    protocolFeeBps: z.number().int().min(0),
    protocolFeeNotice: z.string().min(1),
    buildEndpoint: z.literal('/api/v1/swap/build'),
  }),
});
export type SolanaGuardResponse = z.infer<typeof SolanaGuardResponseSchema>;

export const PresetItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  category: z.enum(['SAFE', 'TRAP', 'XSTOCK', 'NO_POOL']),
  mint: SolanaMintSchema,
  symbol: z.string().min(1),
  inputMint: SolanaMintSchema.default(USDC_MINT),
  defaultAmountAtomic: AtomicAmountSchema.default('100000000'),
  replayFixtureId: z.string().min(1).nullable(),
  priceUsd: z.string().nullable().optional(),
  liquidityUsd: z.string().nullable().optional(),
  expectedVerdictHint: GuardVerdictSchema.optional(),
});
export type PresetItem = z.infer<typeof PresetItemSchema>;

export const PresetsResponseSchema = z.object({
  schemaVersion: z.literal('2.0.0'),
  dataMode: DataModeSchema,
  attribution: CoinGeckoAttributionSchema.nullable(),
  presets: z.array(PresetItemSchema).min(1),
});
export type PresetsResponse = z.infer<typeof PresetsResponseSchema>;

export const AssetCatalogSchema = z.array(
  z.object({
    mint: SolanaMintSchema,
    symbol: z.string().min(1),
    aliases: z.array(z.string()),
  }),
);
export type AssetCatalog = z.infer<typeof AssetCatalogSchema>;
