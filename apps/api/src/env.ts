import {
  FALLBACK_NARRATOR_MODEL,
  PRIMARY_NARRATOR_MODEL,
  createGoogleNarratorModel,
} from '@carapace/agent-core';
import { type DataMode, SolanaMintSchema } from '@carapace/schemas';
import {
  type GuardServiceConfig,
  type SolanaGuardService,
  createSolanaGuardService,
} from '@carapace/solana-intel';
import { z } from 'zod';

const DEFAULT_PORT = 3001;
const DEFAULT_PUBLIC_BASE_URL = 'http://localhost:3001';
const DEFAULT_TRUST_PROXY_HOPS = 1;
const DEFAULT_SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com';
const DEFAULT_CORE_FEE_BPS = 10;
const DEFAULT_LONGTAIL_FEE_BPS = 15;
const DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS = 1_000_000;

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldName: string,
  ctx: z.RefinementCtx,
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= min && raw <= max) {
      return raw;
    }
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be an integer between ${min} and ${max}`,
    });
    return z.NEVER;
  }
  if (typeof raw !== 'string') {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be an integer string`,
    });
    return z.NEVER;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return fallback;
  }
  if (!/^-?\d+$/.test(trimmed)) {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be a valid integer`,
    });
    return z.NEVER;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be between ${min} and ${max}`,
    });
    return z.NEVER;
  }
  return parsed;
}

function parseBooleanFlag(
  raw: unknown,
  fallback: boolean,
  fieldName: string,
  ctx: z.RefinementCtx,
): boolean {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw !== 'string') {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be "true" or "false"`,
    });
    return z.NEVER;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '') {
    return fallback;
  }
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  ctx.addIssue({
    code: 'custom',
    message: `${fieldName} must be "true" or "false"`,
  });
  return z.NEVER;
}

function parseOptionalNonEmptyString(
  raw: unknown,
  fieldName: string,
  ctx: z.RefinementCtx,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be a string`,
    });
    return z.NEVER;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseHttpUrlWithDefault(
  raw: unknown,
  fallback: string,
  fieldName: string,
  ctx: z.RefinementCtx,
): string {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== 'string') {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be an HTTP/HTTPS URL`,
    });
    return z.NEVER;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return fallback;
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be a valid URL`,
    });
    return z.NEVER;
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must use http or https protocol`,
    });
    return z.NEVER;
  }
  return trimmed.replace(/\/+$/, '');
}

function parseOptionalSolanaAddress(
  raw: unknown,
  fieldName: string,
  ctx: z.RefinementCtx,
): string | undefined {
  const value = parseOptionalNonEmptyString(raw, fieldName, ctx);
  if (value === undefined) {
    return undefined;
  }
  const check = SolanaMintSchema.safeParse(value);
  if (!check.success) {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be a valid Solana base58 public key`,
    });
    return z.NEVER;
  }
  return check.data;
}

const CoinGeckoModeSchema = z.enum(['auto', 'analyst', 'demo', 'replay']);

const ApiEnvSchema = z.object({
  PORT: z
    .unknown()
    .transform((val, ctx) =>
      parseBoundedInt(val, DEFAULT_PORT, 1, 65_535, 'PORT', ctx),
    ),
  PUBLIC_BASE_URL: z
    .unknown()
    .transform((val, ctx) =>
      parseHttpUrlWithDefault(
        val,
        DEFAULT_PUBLIC_BASE_URL,
        'PUBLIC_BASE_URL',
        ctx,
      ),
    ),
  TRUST_PROXY_HOPS: z
    .unknown()
    .transform((val, ctx) =>
      parseBoundedInt(
        val,
        DEFAULT_TRUST_PROXY_HOPS,
        0,
        32,
        'TRUST_PROXY_HOPS',
        ctx,
      ),
    ),
  COINGECKO_MODE: z.unknown().transform((val, ctx) => {
    if (val === undefined) return 'auto';
    if (typeof val !== 'string') {
      ctx.addIssue({
        code: 'custom',
        message: 'COINGECKO_MODE must be auto, analyst, demo, or replay',
      });
      return z.NEVER;
    }
    const trimmed = val.trim();
    if (trimmed === '') return 'auto';
    const parsed = CoinGeckoModeSchema.safeParse(trimmed);
    if (!parsed.success) {
      ctx.addIssue({
        code: 'custom',
        message: 'COINGECKO_MODE must be auto, analyst, demo, or replay',
      });
      return z.NEVER;
    }
    return parsed.data;
  }),
  COINGECKO_PRO_API_KEY: z
    .unknown()
    .transform((val, ctx) =>
      parseOptionalNonEmptyString(val, 'COINGECKO_PRO_API_KEY', ctx),
    ),
  COINGECKO_DEMO_API_KEY: z
    .unknown()
    .transform((val, ctx) =>
      parseOptionalNonEmptyString(val, 'COINGECKO_DEMO_API_KEY', ctx),
    ),
  SOLANA_RPC_URL: z
    .unknown()
    .transform((val, ctx) =>
      parseHttpUrlWithDefault(
        val,
        DEFAULT_SOLANA_RPC_URL,
        'SOLANA_RPC_URL',
        ctx,
      ),
    ),
  JUPITER_API_KEY: z
    .unknown()
    .transform((val, ctx) =>
      parseOptionalNonEmptyString(val, 'JUPITER_API_KEY', ctx),
    ),
  DIA_LUMINA_ENABLED: z
    .unknown()
    .transform((val, ctx) =>
      parseBooleanFlag(val, true, 'DIA_LUMINA_ENABLED', ctx),
    ),
  XSTOCKS_ISSUER_QUOTE_FALLBACK: z
    .unknown()
    .transform((val, ctx) =>
      parseBooleanFlag(val, true, 'XSTOCKS_ISSUER_QUOTE_FALLBACK', ctx),
    ),
  EQUITY_REF_TIMEOUT_MS: z
    .unknown()
    .transform((val, ctx) =>
      parseBoundedInt(val, 2_200, 250, 10_000, 'EQUITY_REF_TIMEOUT_MS', ctx),
    ),
  GOOGLE_GENERATIVE_AI_API_KEY: z
    .unknown()
    .transform((val, ctx) =>
      parseOptionalNonEmptyString(val, 'GOOGLE_GENERATIVE_AI_API_KEY', ctx),
    ),
  CARAPACE_V1_SIMULATION_DIAGNOSTICS: z
    .unknown()
    .transform((val, ctx) =>
      parseBooleanFlag(val, false, 'CARAPACE_V1_SIMULATION_DIAGNOSTICS', ctx),
    ),
  CARAPACE_HACKATHON_FEE_ZERO: z
    .unknown()
    .transform((val, ctx) =>
      parseBooleanFlag(val, true, 'CARAPACE_HACKATHON_FEE_ZERO', ctx),
    ),
  CARAPACE_FEE_BPS_TIER_CORE: z
    .unknown()
    .transform((val, ctx) =>
      parseBoundedInt(
        val,
        DEFAULT_CORE_FEE_BPS,
        0,
        100,
        'CARAPACE_FEE_BPS_TIER_CORE',
        ctx,
      ),
    ),
  CARAPACE_FEE_BPS_TIER_LONGTAIL: z
    .unknown()
    .transform((val, ctx) =>
      parseBoundedInt(
        val,
        DEFAULT_LONGTAIL_FEE_BPS,
        0,
        100,
        'CARAPACE_FEE_BPS_TIER_LONGTAIL',
        ctx,
      ),
    ),
  CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS: z
    .unknown()
    .transform((val, ctx) =>
      parseBoundedInt(
        val,
        DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
        0,
        50_000_000,
        'CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS',
        ctx,
      ),
    ),
  CARAPACE_JUPITER_FEE_ACCOUNT_USDC: z
    .unknown()
    .transform((val, ctx) =>
      parseOptionalSolanaAddress(val, 'CARAPACE_JUPITER_FEE_ACCOUNT_USDC', ctx),
    ),
  CARAPACE_JUPITER_FEE_ACCOUNT_WSOL: z
    .unknown()
    .transform((val, ctx) =>
      parseOptionalSolanaAddress(val, 'CARAPACE_JUPITER_FEE_ACCOUNT_WSOL', ctx),
    ),
});

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export function parseApiEnv(
  rawEnv: Record<string, string | undefined> = process.env,
): ApiEnv {
  return ApiEnvSchema.parse({
    PORT: rawEnv.PORT,
    PUBLIC_BASE_URL: rawEnv.PUBLIC_BASE_URL,
    TRUST_PROXY_HOPS: rawEnv.TRUST_PROXY_HOPS,
    COINGECKO_MODE: rawEnv.COINGECKO_MODE,
    COINGECKO_PRO_API_KEY: rawEnv.COINGECKO_PRO_API_KEY,
    COINGECKO_DEMO_API_KEY: rawEnv.COINGECKO_DEMO_API_KEY,
    SOLANA_RPC_URL: rawEnv.SOLANA_RPC_URL,
    JUPITER_API_KEY: rawEnv.JUPITER_API_KEY,
    DIA_LUMINA_ENABLED: rawEnv.DIA_LUMINA_ENABLED,
    XSTOCKS_ISSUER_QUOTE_FALLBACK: rawEnv.XSTOCKS_ISSUER_QUOTE_FALLBACK,
    EQUITY_REF_TIMEOUT_MS: rawEnv.EQUITY_REF_TIMEOUT_MS,
    GOOGLE_GENERATIVE_AI_API_KEY: rawEnv.GOOGLE_GENERATIVE_AI_API_KEY,
    CARAPACE_V1_SIMULATION_DIAGNOSTICS:
      rawEnv.CARAPACE_V1_SIMULATION_DIAGNOSTICS,
    CARAPACE_HACKATHON_FEE_ZERO: rawEnv.CARAPACE_HACKATHON_FEE_ZERO,
    CARAPACE_FEE_BPS_TIER_CORE: rawEnv.CARAPACE_FEE_BPS_TIER_CORE,
    CARAPACE_FEE_BPS_TIER_LONGTAIL: rawEnv.CARAPACE_FEE_BPS_TIER_LONGTAIL,
    CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS:
      rawEnv.CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
    CARAPACE_JUPITER_FEE_ACCOUNT_USDC: rawEnv.CARAPACE_JUPITER_FEE_ACCOUNT_USDC,
    CARAPACE_JUPITER_FEE_ACCOUNT_WSOL: rawEnv.CARAPACE_JUPITER_FEE_ACCOUNT_WSOL,
  });
}

export function resolveApiDataMode(env: ApiEnv): DataMode {
  if (env.COINGECKO_MODE === 'replay') {
    return 'RECORDED_REPLAY';
  }
  if (
    (env.COINGECKO_MODE === 'auto' || env.COINGECKO_MODE === 'analyst') &&
    env.COINGECKO_PRO_API_KEY !== undefined
  ) {
    return 'LIVE_ANALYST';
  }
  return 'LIVE_DEMO';
}

export function createSolanaGuardServiceFromEnv(
  env: ApiEnv,
  overrides: Partial<GuardServiceConfig> = {},
): SolanaGuardService {
  const hasExplicitNarratorOverride = overrides.narratorModel !== undefined;
  const geminiKey = env.GOOGLE_GENERATIVE_AI_API_KEY;

  const narratorModel = hasExplicitNarratorOverride
    ? overrides.narratorModel
    : geminiKey
      ? createGoogleNarratorModel(PRIMARY_NARRATOR_MODEL, geminiKey)
      : null;

  const narratorFallbackModel =
    overrides.narratorFallbackModel !== undefined
      ? overrides.narratorFallbackModel
      : !hasExplicitNarratorOverride && geminiKey
        ? createGoogleNarratorModel(FALLBACK_NARRATOR_MODEL, geminiKey)
        : undefined;

  const narratorModelId =
    overrides.narratorModelId !== undefined
      ? overrides.narratorModelId
      : !hasExplicitNarratorOverride && geminiKey
        ? PRIMARY_NARRATOR_MODEL
        : undefined;

  const narratorFallbackModelId =
    overrides.narratorFallbackModelId !== undefined
      ? overrides.narratorFallbackModelId
      : !hasExplicitNarratorOverride && geminiKey
        ? FALLBACK_NARRATOR_MODEL
        : undefined;

  const config: GuardServiceConfig = {
    coingeckoMode: env.COINGECKO_MODE,
    coingeckoProApiKey: env.COINGECKO_PRO_API_KEY,
    coingeckoDemoApiKey: env.COINGECKO_DEMO_API_KEY,
    solanaRpcUrl: env.SOLANA_RPC_URL,
    jupiterApiKey: env.JUPITER_API_KEY,
    diaLuminaEnabled: env.DIA_LUMINA_ENABLED,
    xstocksIssuerQuoteFallback: env.XSTOCKS_ISSUER_QUOTE_FALLBACK,
    equityRefTimeoutMs: env.EQUITY_REF_TIMEOUT_MS,
    v1SimulationDiagnostics: env.CARAPACE_V1_SIMULATION_DIAGNOSTICS,
    hackathonFeeZero: env.CARAPACE_HACKATHON_FEE_ZERO,
    coreFeeBps: env.CARAPACE_FEE_BPS_TIER_CORE,
    longtailFeeBps: env.CARAPACE_FEE_BPS_TIER_LONGTAIL,
    maxComputeUnitPriceMicroLamports: BigInt(
      env.CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
    ),
    feeAccountUsdc: env.CARAPACE_JUPITER_FEE_ACCOUNT_USDC,
    feeAccountWsol: env.CARAPACE_JUPITER_FEE_ACCOUNT_WSOL,
    ...overrides,
    narratorModel,
    narratorFallbackModel,
    narratorModelId,
    narratorFallbackModelId,
  };

  return createSolanaGuardService(config);
}
