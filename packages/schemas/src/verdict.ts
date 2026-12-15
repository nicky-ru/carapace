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
  'NO_ACTIVE_POOL',
  'NO_EXIT_ROUTE',
  'HIGH_ROUND_TRIP_SLIPPAGE',
  'MODERATE_ROUND_TRIP_SLIPPAGE',
  'TOKEN2022_PERMANENT_DELEGATE',
  'TOKEN2022_TRANSFER_HOOK',
  'TOKEN2022_EXCESSIVE_TRANSFER_FEE',
  'TOKEN2022_TRANSFER_FEE',
  'TOKEN2022_MUTABLE_TRANSFER_FEE',
  'TOKEN2022_NON_TRANSFERABLE',
  'TOKEN2022_DEFAULT_FROZEN',
  'TOKEN2022_PAUSABLE',
  'TOKEN2022_MINT_CLOSEABLE',
  'REGULATED_RWA_AUTHORITY',
  'MINT_AUTHORITY_ACTIVE',
  'FREEZE_AUTHORITY_ACTIVE',
  'TOP10_CONCENTRATION_CRITICAL',
  'TOP10_CONCENTRATION_HIGH',
  'LOW_POOL_LIQUIDITY',
  'YOUNG_POOL',
  'WASH_TRADING_TURNOVER',
  'WASH_TRADING_BOT_RATIO',
  'PAPER_LIQUIDITY_FDV_MISMATCH',
  'EQUITY_REFERENCE_STALE',
  'NYSE_OFF_HOURS_STALE_NAV',
  'EQUITY_REFERENCE_WIDE_CONFIDENCE',
  'EQUITY_REFERENCE_UNAVAILABLE',
  'XSTOCK_PEG_DISLOCATION',
  'SOLANA_RPC_DEGRADED',
  'COINGECKO_DEGRADED',
  'JUPITER_QUOTE_TIMEOUT',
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
