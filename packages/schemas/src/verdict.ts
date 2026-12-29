import { z } from 'zod';

export const GuardVerdictSchema = z.enum([
  'EXECUTE',
  'CAUTION',
  'WAIT_STALE_NAV',
  'BLOCK_RISK',
  'NO_POOL',
]);
export type GuardVerdict = z.infer<typeof GuardVerdictSchema>;

export const DataModeSchema = z.enum([
  'LIVE',
  'LIVE_ANALYST',
  'LIVE_DEMO',
  'RECORDED_REPLAY',
]);
export type DataMode = z.infer<typeof DataModeSchema>;

export const FlagSeveritySchema = z.enum([
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'INFO',
]);
export type FlagSeverity = z.infer<typeof FlagSeveritySchema>;

export const FlagCategorySchema = z.enum([
  'TOKEN_2022',
  'AUTHORITY',
  'LIQUIDITY',
  'WASH_TRADING',
  'EXIT_SIM',
  'XSTOCK_PEG',
]);
export type FlagCategory = z.infer<typeof FlagCategorySchema>;

export const KNOWN_REASON_CODES = [
  'CLEAN_PASS',
  'MINT_NOT_FOUND',
  'NOT_A_TOKEN_MINT',
  'ZERO_SUPPLY_MINT',
  'NO_ACTIVE_POOL',
  'NO_ENTRY_ROUTE',
  'NO_EXIT_ROUTE',
  'HIGH_SLIPPAGE_CRITICAL',
  'HIGH_SLIPPAGE',
  'SPOT_EXECUTION_DIVERGENCE_CRITICAL',
  'SPOT_EXECUTION_DIVERGENCE',
  'TX_SIZE_LIMIT_EXCEEDED',
  'TOKEN2022_PERMANENT_DELEGATE',
  'TOKEN2022_TRANSFER_HOOK',
  'TOKEN2022_EXCESSIVE_TRANSFER_FEE',
  'TOKEN2022_TRANSFER_FEE_PRESENT',
  'TOKEN2022_MUTABLE_TRANSFER_FEE',
  'TOKEN2022_NON_TRANSFERABLE',
  'TOKEN2022_DEFAULT_FROZEN',
  'TOKEN2022_CONFIDENTIAL_TRANSFER_GATED',
  'TOKEN2022_CONFIDENTIAL_TRANSFER',
  'TOKEN2022_MINT_PAUSED',
  'TOKEN2022_PAUSABLE_AUTHORITY',
  'TOKEN2022_MINT_CLOSEABLE',
  'TOKEN2022_SCALED_UI_AMOUNT',
  'REGULATED_RWA_AUTHORITY',
  'INPUT_TRANSFER_RESTRICTED',
  'MINT_AUTHORITY_ACTIVE',
  'FREEZE_AUTHORITY_ACTIVE',
  'EXTREME_HOLDER_CONCENTRATION',
  'HIGH_HOLDER_CONCENTRATION',
  'THIN_LIQUIDITY_CRITICAL',
  'THIN_LIQUIDITY',
  'PAPER_LIQUIDITY_FDV_CRITICAL',
  'PAPER_LIQUIDITY_FDV_MISMATCH',
  'WASH_VOLUME_TURNOVER_EXTREME',
  'WASH_VOLUME_TURNOVER',
  'BOT_TRADES_PER_TRADER_EXTREME',
  'BOT_TRADES_PER_TRADER',
  'POOL_AGE_FRESH_TRAP',
  'POOL_AGE_IMMATURE',
  'LOW_GT_SCORE',
  'EQUITY_REFERENCE_STALE',
  'EQUITY_REFERENCE_UNAVAILABLE',
  'ISSUER_QUOTE_UNVERIFIED_AGE',
  'EQUITY_OFF_HOURS',
  'EQUITY_MARKET_CLOSED',
  'XSTOCK_PEG_DISLOCATION',
  'XSTOCK_PEG_DRIFT',
  'XSTOCK_MULTIPLIER_PENDING',
  'SOLANA_RPC_DEGRADED',
  'MARKET_UNAVAILABLE',
  'COINGECKO_DEGRADED',
  'JUPITER_QUOTE_TIMEOUT',
  'SAME_MINT_PAIR',
  'SETTLEMENT_TO_SETTLEMENT_PAIR',
  'UNSUPPORTED_SETTLEMENT_ASSET',
  'UNSUPPORTED_INSTRUMENT',
  'UNVERIFIED_INSTRUMENT_IDENTITY',
  'ISSUER_AUTHORITY_MISMATCH',
  'ISSUER_VERIFICATION_UNAVAILABLE',
] as const;

export const CRITICAL_UPSTREAM_DEGRADED_CODES = [
  'SOLANA_RPC_DEGRADED',
  'JUPITER_QUOTE_TIMEOUT',
  'ISSUER_VERIFICATION_UNAVAILABLE',
] as const;

export const TRANSIENT_UPSTREAM_DEGRADED_CODES = [
  'SOLANA_RPC_DEGRADED',
  'JUPITER_QUOTE_TIMEOUT',
  'MARKET_UNAVAILABLE',
  'COINGECKO_DEGRADED',
  'ISSUER_VERIFICATION_UNAVAILABLE',
] as const;

export const ReasonCodeSchema = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9_]{1,63}$/,
    'Reason code must be SCREAMING_SNAKE_CASE (no opaque numeric codes)',
  );
export type ReasonCode = z.infer<typeof ReasonCodeSchema>;

export const HttpsUrlSchema = z
  .string()
  .url()
  .refine((value) => value.startsWith('https://'), {
    message: 'Citation URLs must use HTTPS',
  });

export const RiskFlagSchema = z.object({
  code: ReasonCodeSchema,
  severity: FlagSeveritySchema,
  category: FlagCategorySchema,
  message: z.string().min(1),
  sourceUrl: HttpsUrlSchema,
  observedValue: z.string().min(1),
});
export type RiskFlag = z.infer<typeof RiskFlagSchema>;

export const CitationLinkSchema = z.object({
  claim: z.string().min(1),
  sourceUrl: HttpsUrlSchema,
});
export type CitationLink = z.infer<typeof CitationLinkSchema>;
