import { z } from 'zod';
import {
  AMOUNT_ATOMIC_DESCRIPTION,
  AtomicAmountSchema,
  MINT_DESCRIPTION,
  NonNegativeAtomicAmountSchema,
  SolanaMintSchema,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
} from './guard-solana.js';
import { type GuardVerdict, GuardVerdictSchema } from './verdict.js';

export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const SAFE_ROUTE_TX_VALID_FOR_SECONDS = 60;
export const SAFE_ROUTE_FINALIZED_TX_VALID_FOR_SECONDS = 45;

const SWAP_INPUT_MINT_DESCRIPTION = `Required input payment or held tokenized stock/ETF mint (base58). Must be provided explicitly so amountAtomic is never misinterpreted in the wrong token decimals. Carapace accepts verified tokenized stock/ETF pairs against approved settlement assets only: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). For sells/exits back to USDC, USDT, or SOL, pass the verified tokenized stock/ETF mint here and the approved settlement mint as mint.`;

export function formatSwapSigningGuidance(validForSeconds: number): string {
  const safeSeconds = Math.max(0, Math.trunc(validForSeconds));
  return `Unsigned Solana transaction blockhash expires in ~${safeSeconds}s (check expiresAt and lastValidBlockHeight). Wait for user approval first, then rebuild via POST /api/v1/swap/build immediately before wallet signing and broadcast.`;
}

export const SafeRouteTierSchema = z.enum(['CORE', 'LONGTAIL']);
export type SafeRouteTier = z.infer<typeof SafeRouteTierSchema>;

export const SolanaTransactionVersionSchema = z.union([
  z.literal(0),
  z.literal(1),
]);
export type SolanaTransactionVersion = z.infer<
  typeof SolanaTransactionVersionSchema
>;

export const SafeRouteBuildRequestSchema = z.object({
  mint: SolanaMintSchema.describe(MINT_DESCRIPTION),
  inputMint: SolanaMintSchema.describe(SWAP_INPUT_MINT_DESCRIPTION),
  amountAtomic: AtomicAmountSchema.describe(AMOUNT_ATOMIC_DESCRIPTION),
  takerPublicKey: SolanaMintSchema,
  slippageBps: z.number().int().min(1).max(1000).default(150),
  acknowledgeCaution: z.boolean().default(false),
  requireFreshReference: z
    .boolean()
    .default(false)
    .describe(
      'Set true for swaps reviewed with a FRESH equity reference. Reject the build if fresh pricing is no longer available, even with acknowledgment. Ignored for memo_only.',
    ),
  includeMemoReceipt: z.boolean().default(true),
  mode: z.enum(['swap_with_memo', 'memo_only']).default('swap_with_memo'),
  transactionVersion: SolanaTransactionVersionSchema.default(0).describe(
    'Solana transaction version to assemble: 0 (default, universal wallet compatibility via ALTs) or 1 (4096-byte envelope without ALTs for wallets advertising version 1 in solana:signTransaction.supportedTransactionVersions).',
  ),
});
export type SafeRouteBuildRequest = z.infer<typeof SafeRouteBuildRequestSchema>;
export type SafeRouteBuildRequestInput = z.input<
  typeof SafeRouteBuildRequestSchema
>;

export const SafeRoutePreflightSchema = z.object({
  outputAtaAddress: SolanaMintSchema.nullable(),
  outputAtaExists: z.boolean().nullable(),
  outputAtaInstructionAdded: z.boolean(),
  outputTokenProgram: z.enum(['spl-token', 'token-2022', 'unknown']),
  walletSolLamports: NonNegativeAtomicAmountSchema.nullable(),
  intermediateAtasCreated: z
    .array(
      z.object({
        address: SolanaMintSchema,
        mint: SolanaMintSchema,
        rentLamports: NonNegativeAtomicAmountSchema,
      }),
    )
    .optional()
    .describe(
      'Taker-owned intermediate accounts expected to open and remain open based on preflight state.',
    ),
  estimatedIntermediateAtaRentLamports:
    NonNegativeAtomicAmountSchema.optional().describe(
      'Refundable rent for listed intermediate accounts, included in estimatedAtaRentLamports.',
    ),
  estimatedAtaRentLamports: NonNegativeAtomicAmountSchema,
  estimatedNetworkFeeLamports: NonNegativeAtomicAmountSchema,
  minimumRequiredLamports: NonNegativeAtomicAmountSchema,
  hasSufficientSol: z.boolean().nullable(),
  inputAtaAddress: SolanaMintSchema.nullable().describe(
    'Derived taker ATA checked for non-SOL SPL/Token-2022 inputMint balance, or null for native SOL (WSOL) or unknown token program.',
  ),
  walletInputBalanceAtomic: NonNegativeAtomicAmountSchema.nullable().describe(
    'Taker wallet balance for inputMint in base units (native SOL lamports for WSOL, SPL/Token-2022 ATA amount or "0" if ATA is absent, or null if RPC/replay unavailable).',
  ),
  requiredInputAmountAtomic: NonNegativeAtomicAmountSchema.describe(
    'Input token base-unit amount required by this swap (request amountAtomic).',
  ),
  hasSufficientInputBalance: z
    .boolean()
    .nullable()
    .describe(
      'Whether walletInputBalanceAtomic covers requiredInputAmountAtomic and the input token account is not frozen, or null if balance could not be verified.',
    ),
});
export type SafeRoutePreflight = z.infer<typeof SafeRoutePreflightSchema>;

export const EquityPriceCheckReasonSchema = z.enum([
  'EQUITY_MARKET_CLOSED',
  'EQUITY_REFERENCE_UNAVAILABLE',
  'ISSUER_QUOTE_UNVERIFIED_AGE',
  'EQUITY_REFERENCE_STALE',
]);
export type EquityPriceCheckReason = z.infer<
  typeof EquityPriceCheckReasonSchema
>;

export function formatEquityPriceUncheckedMessage(
  reason: EquityPriceCheckReason,
  effectiveSlippageBps: number,
): string {
  const safeSlippage = Math.max(1, Math.trunc(effectiveSlippageBps));
  const cause =
    reason === 'EQUITY_MARKET_CLOSED'
      ? 'equity markets are closed'
      : reason === 'ISSUER_QUOTE_UNVERIFIED_AGE'
        ? 'the issuer quote age is unverified'
        : reason === 'EQUITY_REFERENCE_STALE'
          ? 'the equity reference price is stale'
          : 'equity reference pricing is unavailable';
  return `Swap fill was not checked against a fresh equity reference because ${cause}. Only transaction structure and the ${safeSlippage} bps slippage limit were checked (70 bps fresh-price cap inactive).`;
}

function assertEquityPriceCheckConsistency(
  value: {
    readonly equityPriceChecked?: boolean | undefined;
    readonly equityPriceCheckReason?: EquityPriceCheckReason | undefined;
    readonly equityPriceCheckMessage?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.equityPriceChecked === false) {
    if (value.equityPriceCheckReason === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['equityPriceCheckReason'],
        message:
          'equityPriceCheckReason is required when equityPriceChecked is false',
      });
    }
    if (value.equityPriceCheckMessage === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['equityPriceCheckMessage'],
        message:
          'equityPriceCheckMessage is required when equityPriceChecked is false',
      });
    }
    return;
  }
  if (value.equityPriceCheckReason !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['equityPriceCheckReason'],
      message:
        'equityPriceCheckReason must be omitted unless equityPriceChecked is false',
    });
  }
  if (value.equityPriceCheckMessage !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['equityPriceCheckMessage'],
      message:
        'equityPriceCheckMessage must be omitted unless equityPriceChecked is false',
    });
  }
}

export const SafeRouteBuildResponseSchema = z
  .object({
    unsignedTransactionBase64: z.string().min(1),
    transactionVersion: SolanaTransactionVersionSchema.describe(
      'Solana transaction version of unsignedTransactionBase64 (0 or 1).',
    ),
    lastValidBlockHeight: z.number().int().nonnegative(),
    auditHash: z.string().regex(/^[a-f0-9]{64}$/),
    memoText: z.string().min(1).nullable(),
    protocolFeeBps: z.number().int().min(0),
    feeAccountUsed: SolanaMintSchema.nullable(),
    inputMint: SolanaMintSchema.describe(
      'Input payment token mint used to construct this transaction (base58).',
    ),
    inputMintSymbol: z
      .string()
      .nullable()
      .describe(
        'Resolved symbol for inputMint when known (e.g. USDC, SOL, USDT), or null if unknown.',
      ),
    inputMintDecimals: z
      .number()
      .int()
      .min(0)
      .max(18)
      .nullable()
      .describe(
        'Decimal precision of inputMint (e.g. 6 for USDC, 9 for SOL), or null if unavailable.',
      ),
    inputMintDefaulted: z
      .boolean()
      .describe(
        'Always false on POST /api/v1/swap/build because inputMint is required explicitly.',
      ),
    simulationSummary: z.object({
      inAmountAtomic: NonNegativeAtomicAmountSchema,
      outAmountAtomic: NonNegativeAtomicAmountSchema,
      minOutAmountAtomic: NonNegativeAtomicAmountSchema,
      priceImpactBps: z.number().int().nullable(),
      router: z.string().nullable(),
      effectiveSlippageBps: z
        .number()
        .int()
        .min(1)
        .max(10_000)
        .optional()
        .describe(
          'Slippage ceiling in basis points applied to Jupiter Swap V2 /build (capped at 70 bps with a FRESH equity reference; up to requested slippageBps on acknowledged non-fresh builds). Omitted for memo_only.',
        ),
    }),
    equityPriceChecked: z
      .boolean()
      .optional()
      .describe(
        'Present on swap_with_memo builds (omitted on memo_only). True when the final swap quote and minimum output were verified against a FRESH equity reference with the 70 bps slippage cap; false when an acknowledged non-fresh build skipped equity price verification.',
      ),
    equityPriceCheckReason: EquityPriceCheckReasonSchema.optional().describe(
      'Present if and only if equityPriceChecked is false. SCREAMING_SNAKE_CASE reason explaining why the swap fill was not checked against a fresh equity reference.',
    ),
    equityPriceCheckMessage: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Present if and only if equityPriceChecked is false. Plain-language notice stating the swap fill was not checked against a fresh equity reference and that the 70 bps fresh-price slippage cap did not apply.',
      ),
    expiresAt: z
      .string()
      .datetime({ offset: true })
      .describe(
        'ISO-8601 UTC timestamp when the unsigned transaction blockhash is expected to expire (~60s from build).',
      ),
    validForSeconds: z
      .number()
      .int()
      .nonnegative()
      .describe(
        'Approximate seconds remaining until the unsigned transaction blockhash expires (~60s). Rebuild immediately before signing if approval takes longer.',
      ),
    signingGuidance: z
      .string()
      .min(1)
      .describe(
        'Actionable guidance reminding agents and users to obtain approval first and rebuild immediately before wallet signing.',
      ),
    preflight: SafeRoutePreflightSchema.optional(),
  })
  .superRefine(assertEquityPriceCheckConsistency);
export type SafeRouteBuildResponse = z.infer<
  typeof SafeRouteBuildResponseSchema
>;

const BASE64_TX_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const SOLANA_TX_SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/;

export const SolanaTxSignatureSchema = z
  .string()
  .min(64)
  .max(128)
  .regex(SOLANA_TX_SIGNATURE_PATTERN);
export type SolanaTxSignature = z.infer<typeof SolanaTxSignatureSchema>;

// Solana v1 transactions allow up to 4096 raw bytes -> ceil(4096 / 3) * 4 = 5464 base64 chars
export const SAFE_ROUTE_BROADCAST_MAX_BASE64_LENGTH = 5464;

/**
 * Pass-through RPC relay request payload. `POST /api/v1/swap/broadcast` is a
 * pass-through RPC relay only; it does not independently verify transaction
 * provenance, mints, or instructions, and must not be treated or advertised as
 * a stocks-only transaction verification service.
 */
export const SafeRouteBroadcastRequestSchema = z
  .object({
    signedTransactionBase64: z
      .string()
      .min(64)
      .max(SAFE_ROUTE_BROADCAST_MAX_BASE64_LENGTH)
      .regex(BASE64_TX_PATTERN),
    skipPreflight: z.boolean().default(false),
    maxRetries: z.number().int().min(0).max(5).default(2),
  })
  .strict()
  .describe(
    'Pass-through RPC relay only; does not independently verify transaction provenance, mints, or instructions, and must not be treated or advertised as a stocks-only transaction verification service.',
  );
export type SafeRouteBroadcastRequest = z.infer<
  typeof SafeRouteBroadcastRequestSchema
>;
export type SafeRouteBroadcastRequestInput = z.input<
  typeof SafeRouteBroadcastRequestSchema
>;

function assertSolscanExplorerUrl(
  value: { readonly signature: string; readonly explorerUrl: string },
  ctx: z.RefinementCtx,
): void {
  const expected = `https://solscan.io/tx/${value.signature}`;
  if (value.explorerUrl !== expected) {
    ctx.addIssue({
      code: 'custom',
      path: ['explorerUrl'],
      message: 'explorerUrl must be the Solscan URL for the signature',
    });
  }
}

export const SafeRouteBroadcastResponseSchema = z
  .object({
    signature: SolanaTxSignatureSchema,
    explorerUrl: z.string().url(),
  })
  .strict()
  .superRefine(assertSolscanExplorerUrl);
export type SafeRouteBroadcastResponse = z.infer<
  typeof SafeRouteBroadcastResponseSchema
>;

export const RpcBroadcastRejectReasonSchema = z.enum([
  'TOKEN_ACCOUNT_NOT_INITIALIZED',
  'INVALID_TOKEN_ACCOUNT',
  'SLIPPAGE_TOLERANCE_EXCEEDED',
  'INSUFFICIENT_FUNDS',
  'INSUFFICIENT_SOL_FOR_RENT',
]);
export type RpcBroadcastRejectReason = z.infer<
  typeof RpcBroadcastRejectReasonSchema
>;

export const RpcBroadcastRejectedSchema = z
  .object({
    code: z.literal('RPC_BROADCAST_REJECTED'),
    message: z.string().min(1).max(500),
    reason: RpcBroadcastRejectReasonSchema.optional(),
    detail: z.string().min(1).max(320).optional(),
  })
  .strict();
export type RpcBroadcastRejected = z.infer<typeof RpcBroadcastRejectedSchema>;

export const PreSignSimulationFailedSchema = z
  .object({
    error: z.literal('PRE_SIGN_SIMULATION_FAILED'),
    pass: z.enum(['initial', 'final']).optional(),
    message: z.string().min(1).max(500),
    verdict: GuardVerdictSchema,
    auditHash: z.string().regex(/^[a-f0-9]{64}$/),
    transactionVersion: SolanaTransactionVersionSchema,
    reason: RpcBroadcastRejectReasonSchema.optional(),
    detail: z.string().min(1).max(320).optional(),
    blockhashRefreshed: z.boolean().optional(),
    blockhashRefreshAttempts: z.number().int().min(0).max(5).optional(),
    retryable: z.boolean().optional(),
    retryAfterSeconds: z.number().int().min(1).optional(),
  })
  .strict();
export type PreSignSimulationFailed = z.infer<
  typeof PreSignSimulationFailedSchema
>;

export const SwapFundingErrorCodeSchema = z.enum([
  'INSUFFICIENT_USDC_BALANCE',
  'INSUFFICIENT_INPUT_BALANCE',
  'INSUFFICIENT_SOL',
  'INPUT_ACCOUNT_FROZEN',
  'BALANCE_UNAVAILABLE',
]);
export type SwapFundingErrorCode = z.infer<typeof SwapFundingErrorCodeSchema>;

export const SwapFundingErrorSchema = z
  .object({
    error: SwapFundingErrorCodeSchema,
    message: z.string().min(1).max(500),
    verdict: GuardVerdictSchema,
    auditHash: z.string().regex(/^[a-f0-9]{64}$/),
    inputMint: SolanaMintSchema,
    inputMintSymbol: z.string().nullable(),
    inputMintDecimals: z.number().int().min(0).max(18).nullable(),
    walletInputBalanceAtomic: NonNegativeAtomicAmountSchema.nullable(),
    requiredInputAmountAtomic: NonNegativeAtomicAmountSchema,
    walletSolLamports: NonNegativeAtomicAmountSchema.nullable(),
    minimumRequiredLamports: NonNegativeAtomicAmountSchema,
    preflight: SafeRoutePreflightSchema,
  })
  .strict();
export type SwapFundingErrorPayload = z.infer<typeof SwapFundingErrorSchema>;

export const SwapConfirmationStateSchema = z.enum([
  'pending',
  'confirmed',
  'finalized',
  'failed',
  'not_found',
  'expired',
]);
export type SwapConfirmationState = z.infer<typeof SwapConfirmationStateSchema>;

export const SafeRouteStatusResponseSchema = z
  .object({
    signature: SolanaTxSignatureSchema,
    state: SwapConfirmationStateSchema,
    finalizedBlockHeight: z.number().int().nonnegative().optional(),
    confirmationStatus: z
      .enum(['processed', 'confirmed', 'finalized'])
      .nullable(),
    slot: z.number().int().nonnegative().nullable(),
    transactionVersion: z
      .union([z.literal('legacy'), z.literal(0), z.literal(1)])
      .nullable(),
    err: z.string().max(320).nullable(),
    reason: RpcBroadcastRejectReasonSchema.nullable(),
    explorerUrl: z.string().url(),
  })
  .strict()
  .superRefine(assertSolscanExplorerUrl);
export type SafeRouteStatusResponse = z.infer<
  typeof SafeRouteStatusResponseSchema
>;

export const SafeRouteFeeConfigSchema = z.object({
  hackathonFeeZero: z.boolean().default(true),
  coreFeeBps: z.number().int().min(0).max(100).default(10),
  longtailFeeBps: z.number().int().min(0).max(100).default(15),
  feeAccount: SolanaMintSchema.nullable().default(null),
  feeAccountInitialized: z.boolean().default(false),
});
export type SafeRouteFeeConfig = z.infer<typeof SafeRouteFeeConfigSchema>;
export type SafeRouteFeeConfigInput = z.input<typeof SafeRouteFeeConfigSchema>;

export interface SafeRouteFeeResolution {
  readonly protocolFeeBps: number;
  readonly feeAccount: string | null;
  readonly reason:
    | 'HACKATHON_FEE_ZERO'
    | 'FEE_ATA_UNINITIALIZED'
    | 'TIER_CORE'
    | 'TIER_LONGTAIL';
  readonly notice: string;
}

export function resolveSafeRouteFee(
  tier: SafeRouteTier,
  rawConfig: SafeRouteFeeConfigInput,
): SafeRouteFeeResolution {
  const config = SafeRouteFeeConfigSchema.parse(rawConfig);
  const candidateBps =
    tier === 'CORE' ? config.coreFeeBps : config.longtailFeeBps;

  if (config.hackathonFeeZero) {
    return {
      protocolFeeBps: 0,
      feeAccount: null,
      reason: 'HACKATHON_FEE_ZERO',
      notice: 'Protocol Safe-Route Fee: 0 bps (waived)',
    };
  }

  if (
    !config.feeAccount ||
    !config.feeAccountInitialized ||
    candidateBps <= 0
  ) {
    return {
      protocolFeeBps: 0,
      feeAccount: null,
      reason: 'FEE_ATA_UNINITIALIZED',
      notice:
        'Protocol Safe-Route Fee: 0 bps (Fee ATA uninitialized — waived so swap execution never reverts)',
    };
  }

  return {
    protocolFeeBps: candidateBps,
    feeAccount: config.feeAccount,
    reason: tier === 'CORE' ? 'TIER_CORE' : 'TIER_LONGTAIL',
    notice: `Protocol Safe-Route Fee: ${candidateBps} bps (${tier === 'CORE' ? 'Core/xStocks' : 'Long-Tail'} tier via Jupiter Swap V2 /build)`,
  };
}

export function formatMemoReceipt(
  verdict: GuardVerdict,
  auditHash: string,
  slot: number | bigint,
): string {
  const parsedVerdict = GuardVerdictSchema.parse(verdict);
  const normalizedHash = auditHash.trim().toLowerCase();
  if (!/^[a-f0-9]{16,64}$/.test(normalizedHash)) {
    throw new Error(
      'auditHash must contain at least 16 hexadecimal characters',
    );
  }
  const slotValue = typeof slot === 'bigint' ? slot : BigInt(Math.trunc(slot));
  if ((typeof slot === 'number' && !Number.isInteger(slot)) || slotValue < 0n) {
    throw new Error('slot must be a non-negative integer');
  }
  return `carapace:v1|${parsedVerdict}|${normalizedHash.slice(0, 16)}|${slotValue.toString()}`;
}
