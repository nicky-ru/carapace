import { z } from 'zod';
import {
  AMOUNT_ATOMIC_DESCRIPTION,
  AtomicAmountSchema,
  INPUT_MINT_DESCRIPTION,
  NonNegativeAtomicAmountSchema,
  SolanaMintSchema,
  USDC_MINT,
} from './guard-solana.js';
import { type GuardVerdict, GuardVerdictSchema } from './verdict.js';

export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const SAFE_ROUTE_TX_VALID_FOR_SECONDS = 60;

export function formatSwapSigningGuidance(validForSeconds: number): string {
  const safeSeconds = Math.max(0, Math.trunc(validForSeconds));
  return `Unsigned Solana transaction blockhash expires in ~${safeSeconds}s (check expiresAt and lastValidBlockHeight). Wait for user approval first, then rebuild via POST /api/v1/swap/build immediately before wallet signing and broadcast.`;
}

export const SafeRouteTierSchema = z.enum(['CORE', 'LONGTAIL']);
export type SafeRouteTier = z.infer<typeof SafeRouteTierSchema>;

export const SafeRouteBuildRequestSchema = z.object({
  mint: SolanaMintSchema,
  inputMint: SolanaMintSchema.default(USDC_MINT).describe(
    INPUT_MINT_DESCRIPTION,
  ),
  amountAtomic: AtomicAmountSchema.describe(AMOUNT_ATOMIC_DESCRIPTION),
  takerPublicKey: SolanaMintSchema,
  slippageBps: z.number().int().min(1).max(1000).default(150),
  acknowledgeCaution: z.boolean().default(false),
  includeMemoReceipt: z.boolean().default(true),
  mode: z.enum(['swap_with_memo', 'memo_only']).default('swap_with_memo'),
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
  estimatedAtaRentLamports: NonNegativeAtomicAmountSchema,
  estimatedNetworkFeeLamports: NonNegativeAtomicAmountSchema,
  minimumRequiredLamports: NonNegativeAtomicAmountSchema,
  hasSufficientSol: z.boolean().nullable(),
});
export type SafeRoutePreflight = z.infer<typeof SafeRoutePreflightSchema>;

export const SafeRouteBuildResponseSchema = z.object({
  unsignedTransactionBase64: z.string().min(1),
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
      'True when inputMint was omitted from the request and Carapace defaulted to USDC (6 decimals).',
    ),
  simulationSummary: z.object({
    inAmountAtomic: NonNegativeAtomicAmountSchema,
    outAmountAtomic: NonNegativeAtomicAmountSchema,
    minOutAmountAtomic: NonNegativeAtomicAmountSchema,
    priceImpactBps: z.number().int().nullable(),
    router: z.string().nullable(),
  }),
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
});
export type SafeRouteBuildResponse = z.infer<
  typeof SafeRouteBuildResponseSchema
>;

const BASE64_TX_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const SOLANA_TX_SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/;

export const SafeRouteBroadcastRequestSchema = z
  .object({
    signedTransactionBase64: z
      .string()
      .min(64)
      .max(4096)
      .regex(BASE64_TX_PATTERN),
    skipPreflight: z.boolean().default(false),
    maxRetries: z.number().int().min(0).max(5).default(2),
  })
  .strict();
export type SafeRouteBroadcastRequest = z.infer<
  typeof SafeRouteBroadcastRequestSchema
>;
export type SafeRouteBroadcastRequestInput = z.input<
  typeof SafeRouteBroadcastRequestSchema
>;

export const SafeRouteBroadcastResponseSchema = z
  .object({
    signature: z.string().min(64).max(128).regex(SOLANA_TX_SIGNATURE_PATTERN),
    explorerUrl: z.string().url(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const expected = `https://solscan.io/tx/${value.signature}`;
    if (value.explorerUrl !== expected) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['explorerUrl'],
        message: 'explorerUrl must be the Solscan URL for the signature',
      });
    }
  });
export type SafeRouteBroadcastResponse = z.infer<
  typeof SafeRouteBroadcastResponseSchema
>;

export const RpcBroadcastRejectReasonSchema = z.enum([
  'TOKEN_ACCOUNT_NOT_INITIALIZED',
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
      notice: `Protocol Safe-Route Fee: 0 bps (Hackathon Mode — Mainnet Target: ${config.coreFeeBps} bps blue-chip/xStocks, ${config.longtailFeeBps} bps long-tail)`,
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
