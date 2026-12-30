import {
  type SafeRouteFeeConfigInput,
  type SafeRouteFeeResolution,
  type SafeRouteTier,
  type SolanaTransactionVersion,
  resolveSafeRouteFee,
} from '@carapace/schemas';
import { z } from 'zod';
import {
  computeRoundTripLossBps,
  parseAtomicBigInt,
  parseDecimalToFixed1e8,
  percentStringToBps,
  ratioStringToBps,
} from './bigint-math.js';

export const JUPITER_ORDER_URL = 'https://api.jup.ag/swap/v2/order';
export const JUPITER_BUILD_URL = 'https://api.jup.ag/swap/v2/build';
const DEFAULT_TIMEOUT_MS = 4_500;
export const JUPITER_MAX_BYTES_WITH_MEMO = 820;
export const JUPITER_MAX_BYTES_NO_MEMO = 900;
export const JUPITER_MAX_BYTES_RETRY = 720;

export type JupiterOrderValidationStatus =
  | 'VALID'
  | 'NO_ROUTE'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT_OR_DEGRADED';

export interface ParsedJupiterRoundTrip {
  readonly entryStatus?: JupiterOrderValidationStatus;
  readonly exitStatus?: JupiterOrderValidationStatus;
  readonly entryMatchesRequest?: boolean;
  readonly exitMatchesRequest?: boolean;
  readonly inputMint: string;
  readonly inputAmountAtomic: string;
  readonly entryOutAmountAtomic: string | null;
  readonly entryInUsdValue1e8: bigint | null;
  readonly exitOutAmountAtomic: string | null;
  readonly roundTripLossBps: number | null;
  readonly router: string | null;
  readonly entryRouteAvailable: boolean;
  readonly exitRouteAvailable: boolean;
  readonly degraded: boolean;
  readonly sourceUrl: string;
}

export interface JupiterSimulationOptions {
  readonly apiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly orderUrl?: string | undefined;
}

export interface ParseJupiterRoundTripInput {
  readonly inputMint: string;
  readonly targetMint: string;
  readonly inputAmountAtomic: string;
  readonly entryRaw: unknown;
  readonly exitRaw: unknown;
  readonly degraded?: boolean | undefined;
  readonly entryDegraded?: boolean | undefined;
  readonly exitDegraded?: boolean | undefined;
}

export const JupiterInstructionAccountSchema = z.object({
  pubkey: z.string().min(1),
  isSigner: z.boolean(),
  isWritable: z.boolean(),
});

export const JupiterInstructionSchema = z.object({
  programId: z.string().min(1),
  accounts: z.array(JupiterInstructionAccountSchema),
  data: z.string(),
});
export type JupiterInstruction = z.infer<typeof JupiterInstructionSchema>;

export const JupiterBuildResponseSchema = z
  .object({
    inputMint: z.string().optional(),
    outputMint: z.string().optional(),
    inAmount: z.string(),
    outAmount: z.string(),
    otherAmountThreshold: z.string().optional(),
    priceImpactPct: z.union([z.string(), z.number()]).optional(),
    priceImpact: z.number().optional(),
    router: z.string().nullable().optional(),
    slot: z.union([z.number(), z.string()]).optional(),
    transactionVersion: z.union([z.literal(0), z.literal(1)]).optional(),
    computeUnitPrice: z.union([z.string(), z.number()]).optional(),
    computeBudgetInstructions: z.array(JupiterInstructionSchema).default([]),
    setupInstructions: z.array(JupiterInstructionSchema).default([]),
    otherInstructions: z.array(JupiterInstructionSchema).default([]),
    swapInstruction: JupiterInstructionSchema,
    cleanupInstruction: JupiterInstructionSchema.nullable().optional(),
    tipInstruction: JupiterInstructionSchema.nullable().optional(),
    addressesByLookupTableAddress: z
      .record(z.string(), z.array(z.string()))
      .nullable()
      .optional(),
    blockhashWithMetadata: z.object({
      blockhash: z.union([
        z.string().min(1),
        z.array(z.number().int().min(0).max(255)).length(32),
      ]),
      lastValidBlockHeight: z.number().int().nonnegative(),
    }),
  })
  .passthrough();

export interface JupiterBuildPayload {
  readonly inputMint: string | null;
  readonly outputMint: string | null;
  readonly inAmount: string;
  readonly outAmount: string;
  readonly minOutAmount: string | null;
  readonly priceImpactBps: number | null;
  readonly router: string | null;
  readonly slot: number | null;
  readonly transactionVersion: SolanaTransactionVersion;
  readonly computeUnitPriceMicroLamports: bigint;
  readonly computeBudgetInstructions: readonly JupiterInstruction[];
  readonly setupInstructions: readonly JupiterInstruction[];
  readonly otherInstructions: readonly JupiterInstruction[];
  readonly swapInstruction: JupiterInstruction;
  readonly cleanupInstruction: JupiterInstruction | null;
  readonly tipInstruction: JupiterInstruction | null;
  readonly addressesByLookupTableAddress: Readonly<
    Record<string, readonly string[]>
  >;
  readonly blockhashWithMetadata: {
    readonly blockhash: string | readonly number[];
    readonly lastValidBlockHeight: number;
  };
  readonly feeResolution: SafeRouteFeeResolution;
  readonly effectiveSlippageBps: number;
}

export interface FetchJupiterBuildParams {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amountAtomic: string;
  readonly takerPublicKey: string;
  readonly slippageBps: number;
  readonly maxAllowedSlippageBps: number;
  readonly tier: SafeRouteTier;
  readonly feeConfig: SafeRouteFeeConfigInput;
  readonly transactionVersion?: SolanaTransactionVersion | undefined;
  readonly includeMemoReceipt?: boolean | undefined;
  readonly maxBytes?: number | undefined;
  readonly apiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly buildUrl?: string | undefined;
}

const rawOrderSchema = z
  .object({
    inputMint: z.string().optional(),
    outputMint: z.string().optional(),
    swapMode: z.string().optional(),
    inAmount: z.union([z.string(), z.number()]).optional(),
    outAmount: z.union([z.string(), z.number()]).optional(),
    inUsdValue: z.union([z.string(), z.number()]).nullable().optional(),
    transaction: z.string().nullable().optional(),
    router: z.string().nullable().optional(),
    errorCode: z.union([z.string(), z.number()]).nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

function hasOrderErrorField(data: z.infer<typeof rawOrderSchema>): boolean {
  if (
    data.errorCode !== undefined &&
    data.errorCode !== null &&
    String(data.errorCode).trim() !== ''
  ) {
    return true;
  }
  if (
    data.errorMessage !== undefined &&
    data.errorMessage !== null &&
    data.errorMessage.trim() !== ''
  ) {
    return true;
  }
  if (data.error !== undefined && data.error !== null) {
    return true;
  }
  return data.transaction === '';
}

function hasRawOrderErrorField(raw: unknown): boolean {
  const parsed = rawOrderSchema.safeParse(raw);
  return parsed.success && hasOrderErrorField(parsed.data);
}

function extractRouterFromRaw(raw: unknown): string | null {
  const parsed = rawOrderSchema.safeParse(raw);
  return parsed.success ? (parsed.data.router ?? null) : null;
}

interface EntryOrderEvaluation {
  readonly status: JupiterOrderValidationStatus;
  readonly outAmount: bigint | null;
  readonly inUsdValue1e8: bigint | null;
  readonly router: string | null;
  readonly entryMatchesRequest: boolean;
}

interface ExitOrderEvaluation {
  readonly status: JupiterOrderValidationStatus;
  readonly outAmount: bigint | null;
  readonly router: string | null;
  readonly exitMatchesRequest: boolean;
}

function evaluateEntryOrder(
  raw: unknown,
  input: ParseJupiterRoundTripInput,
  inputBigInt: bigint | null,
): EntryOrderEvaluation {
  const degradedStatus: JupiterOrderValidationStatus =
    input.degraded === true ? 'TIMEOUT_OR_DEGRADED' : 'NO_ROUTE';
  if (input.entryDegraded === true) {
    return {
      status: 'TIMEOUT_OR_DEGRADED',
      outAmount: null,
      inUsdValue1e8: null,
      router: extractRouterFromRaw(raw),
      entryMatchesRequest: false,
    };
  }
  if (raw === null || raw === undefined) {
    return {
      status: degradedStatus,
      outAmount: null,
      inUsdValue1e8: null,
      router: null,
      entryMatchesRequest: false,
    };
  }
  const parsed = rawOrderSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status:
        input.degraded === true ? 'TIMEOUT_OR_DEGRADED' : 'INVALID_RESPONSE',
      outAmount: null,
      inUsdValue1e8: null,
      router: null,
      entryMatchesRequest: false,
    };
  }
  const data = parsed.data;
  if (hasOrderErrorField(data)) {
    return {
      status: degradedStatus,
      outAmount: null,
      inUsdValue1e8: null,
      router: data.router ?? null,
      entryMatchesRequest: false,
    };
  }
  const outAmount = parseAtomicBigInt(data.outAmount);
  if (outAmount === null || outAmount <= 0n || inputBigInt === null) {
    return {
      status:
        input.degraded === true ? 'TIMEOUT_OR_DEGRADED' : 'INVALID_RESPONSE',
      outAmount: null,
      inUsdValue1e8: null,
      router: data.router ?? null,
      entryMatchesRequest: false,
    };
  }
  const entryMatchesRequest =
    data.inputMint === input.inputMint &&
    data.outputMint === input.targetMint &&
    parseAtomicBigInt(data.inAmount) === inputBigInt &&
    typeof data.outAmount === 'string' &&
    (data.swapMode === undefined || data.swapMode === 'ExactIn');
  return {
    status: 'VALID',
    outAmount,
    inUsdValue1e8: parseDecimalToFixed1e8(data.inUsdValue),
    router: data.router ?? null,
    entryMatchesRequest,
  };
}

function evaluateExitOrder(
  raw: unknown,
  input: ParseJupiterRoundTripInput,
  entryOutAmount: bigint,
): ExitOrderEvaluation {
  if (input.exitDegraded === true || input.degraded === true) {
    return {
      status: 'TIMEOUT_OR_DEGRADED',
      outAmount: null,
      router: extractRouterFromRaw(raw),
      exitMatchesRequest: false,
    };
  }
  if (raw === null || raw === undefined) {
    return {
      status: 'NO_ROUTE',
      outAmount: null,
      router: null,
      exitMatchesRequest: false,
    };
  }
  const parsed = rawOrderSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: 'INVALID_RESPONSE',
      outAmount: null,
      router: null,
      exitMatchesRequest: false,
    };
  }
  const data = parsed.data;
  if (hasOrderErrorField(data)) {
    return {
      status: 'NO_ROUTE',
      outAmount: null,
      router: data.router ?? null,
      exitMatchesRequest: false,
    };
  }
  const exitOut = parseAtomicBigInt(data.outAmount);
  const exitIn =
    typeof data.inAmount === 'string' ? parseAtomicBigInt(data.inAmount) : null;
  const exitMatchesRequest =
    data.inputMint === input.targetMint &&
    data.outputMint === input.inputMint &&
    exitIn !== null &&
    exitIn === entryOutAmount &&
    typeof data.outAmount === 'string' &&
    exitOut !== null &&
    exitOut > 0n &&
    (data.swapMode === undefined || data.swapMode === 'ExactIn');
  if (!exitMatchesRequest || exitOut === null) {
    return {
      status: 'INVALID_RESPONSE',
      outAmount: null,
      router: data.router ?? null,
      exitMatchesRequest: false,
    };
  }
  return {
    status: 'VALID',
    outAmount: exitOut,
    router: data.router ?? null,
    exitMatchesRequest: true,
  };
}

function jupiterExitUrl({
  targetMint,
  inputMint,
}: ParseJupiterRoundTripInput): string {
  return `https://jup.ag/swap?sell=${targetMint}&buy=${inputMint}`;
}

export function parseJupiterRoundTripRaw(
  input: ParseJupiterRoundTripInput,
): ParsedJupiterRoundTrip {
  const sourceUrl = jupiterExitUrl(input);
  const inputBigInt = parseAtomicBigInt(input.inputAmountAtomic);
  const entry = evaluateEntryOrder(input.entryRaw, input, inputBigInt);

  if (
    entry.status !== 'VALID' ||
    entry.outAmount === null ||
    inputBigInt === null
  ) {
    return {
      entryStatus: entry.status,
      inputMint: input.inputMint,
      inputAmountAtomic: input.inputAmountAtomic,
      entryOutAmountAtomic: null,
      entryInUsdValue1e8: null,
      exitOutAmountAtomic: null,
      roundTripLossBps: null,
      router: entry.router,
      entryRouteAvailable: false,
      exitRouteAvailable: false,
      degraded: entry.status === 'TIMEOUT_OR_DEGRADED',
      sourceUrl,
    };
  }

  const exit = evaluateExitOrder(input.exitRaw, input, entry.outAmount);
  if (exit.status !== 'VALID' || exit.outAmount === null) {
    return {
      entryStatus: entry.status,
      exitStatus: exit.status,
      inputMint: input.inputMint,
      inputAmountAtomic: input.inputAmountAtomic,
      entryOutAmountAtomic: entry.outAmount.toString(),
      entryInUsdValue1e8: entry.inUsdValue1e8,
      exitOutAmountAtomic: null,
      roundTripLossBps: null,
      router: entry.router ?? exit.router,
      entryMatchesRequest: entry.entryMatchesRequest,
      exitMatchesRequest: false,
      entryRouteAvailable: true,
      exitRouteAvailable: false,
      degraded: exit.status === 'TIMEOUT_OR_DEGRADED',
      sourceUrl,
    };
  }

  const roundTripLossBps = computeRoundTripLossBps(inputBigInt, exit.outAmount);
  return {
    entryStatus: entry.status,
    exitStatus: exit.status,
    inputMint: input.inputMint,
    inputAmountAtomic: input.inputAmountAtomic,
    entryOutAmountAtomic: entry.outAmount.toString(),
    entryInUsdValue1e8: entry.inUsdValue1e8,
    exitOutAmountAtomic: exit.outAmount.toString(),
    roundTripLossBps,
    router: entry.router ?? exit.router,
    entryMatchesRequest: entry.entryMatchesRequest,
    exitMatchesRequest: true,
    entryRouteAvailable: true,
    exitRouteAvailable: true,
    degraded: false,
    sourceUrl,
  };
}

async function fetchJupiterJson(
  url: string,
  apiKey: string | undefined,
  timeoutMs: number,
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter?: string | null;
}> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const trimmedKey = apiKey?.trim();
  if (trimmedKey) {
    headers['x-api-key'] = trimmedKey;
  }

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    return {
      ok: response.ok,
      status: response.status,
      body,
      retryAfter: response.headers?.get('Retry-After') ?? null,
    };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

function isTransientStatus(status: number): boolean {
  return status === 0 || status === 429 || status >= 500;
}

export async function simulateRoundTripOrder(
  params: {
    readonly inputMint: string;
    readonly targetMint: string;
    readonly amountAtomic: string;
  },
  options: JupiterSimulationOptions = {},
): Promise<ParsedJupiterRoundTrip> {
  const baseUrl = options.orderUrl ?? JUPITER_ORDER_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const entryQuery = new URLSearchParams({
    inputMint: params.inputMint,
    outputMint: params.targetMint,
    amount: params.amountAtomic,
  });
  const entryRes = await fetchJupiterJson(
    `${baseUrl}?${entryQuery.toString()}`,
    options.apiKey,
    timeoutMs,
  );

  if (!entryRes.ok) {
    const entryTransient = isTransientStatus(entryRes.status);
    return parseJupiterRoundTripRaw({
      inputMint: params.inputMint,
      targetMint: params.targetMint,
      inputAmountAtomic: params.amountAtomic,
      entryRaw:
        entryTransient || hasRawOrderErrorField(entryRes.body)
          ? entryRes.body
          : null,
      exitRaw: null,
      degraded: entryTransient,
      entryDegraded: entryTransient,
    });
  }

  const entryInput = {
    inputMint: params.inputMint,
    targetMint: params.targetMint,
    inputAmountAtomic: params.amountAtomic,
    entryRaw: entryRes.body,
    exitRaw: null,
    degraded: false,
    entryDegraded: false,
  };
  const entryCheck = evaluateEntryOrder(
    entryRes.body,
    entryInput,
    parseAtomicBigInt(params.amountAtomic),
  );
  if (entryCheck.status !== 'VALID' || entryCheck.outAmount === null) {
    return parseJupiterRoundTripRaw(entryInput);
  }

  const exitQuery = new URLSearchParams({
    inputMint: params.targetMint,
    outputMint: params.inputMint,
    amount: entryCheck.outAmount.toString(),
  });
  const exitRes = await fetchJupiterJson(
    `${baseUrl}?${exitQuery.toString()}`,
    options.apiKey,
    timeoutMs,
  );
  const exitTransient = !exitRes.ok && isTransientStatus(exitRes.status);
  const exitRaw = exitRes.ok
    ? exitRes.body
    : exitTransient || hasRawOrderErrorField(exitRes.body)
      ? exitRes.body
      : null;

  return parseJupiterRoundTripRaw({
    inputMint: params.inputMint,
    targetMint: params.targetMint,
    inputAmountAtomic: params.amountAtomic,
    entryRaw: entryRes.body,
    exitRaw,
    degraded: exitTransient,
    exitDegraded: exitTransient,
  });
}

function parsePriceImpactBps(
  priceImpactPct: string | number | undefined,
  priceImpact: number | undefined,
): number | null {
  if (priceImpactPct !== undefined) {
    const bps = ratioStringToBps(priceImpactPct);
    if (bps !== null) return bps;
  }
  if (priceImpact !== undefined) {
    return percentStringToBps(priceImpact);
  }
  return null;
}

function parseOptionalSlot(slot: number | string | undefined): number | null {
  if (typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0) {
    return slot;
  }
  if (typeof slot === 'string' && /^\d+$/.test(slot.trim())) {
    const num = Number.parseInt(slot.trim(), 10);
    return Number.isSafeInteger(num) ? num : null;
  }
  return null;
}

export function parseJupiterBuildPayload(
  raw: unknown,
  feeResolution: SafeRouteFeeResolution,
  effectiveSlippageBps: number,
  requestedVersion: SolanaTransactionVersion = 0,
): JupiterBuildPayload {
  const parsed = JupiterBuildResponseSchema.parse(raw);
  if (requestedVersion === 1 && parsed.transactionVersion !== 1) {
    throw new Error(
      `JUPITER_BUILD_VERSION_MISMATCH: expected transactionVersion 1, got ${String(parsed.transactionVersion)}`,
    );
  }
  if (requestedVersion === 0 && parsed.transactionVersion === 1) {
    throw new Error(
      'JUPITER_BUILD_VERSION_MISMATCH: expected transactionVersion 0, got 1',
    );
  }

  let computeUnitPriceMicroLamports = 0n;
  if (parsed.computeUnitPrice !== undefined) {
    const parsedPrice = parseAtomicBigInt(parsed.computeUnitPrice);
    if (parsedPrice === null) {
      throw new Error('JUPITER_BUILD_INVALID_COMPUTE_UNIT_PRICE');
    }
    computeUnitPriceMicroLamports = parsedPrice;
  }

  return {
    inputMint: parsed.inputMint ?? null,
    outputMint: parsed.outputMint ?? null,
    inAmount: parsed.inAmount,
    outAmount: parsed.outAmount,
    minOutAmount: parsed.otherAmountThreshold ?? null,
    priceImpactBps: parsePriceImpactBps(
      parsed.priceImpactPct,
      parsed.priceImpact,
    ),
    router: parsed.router ?? 'Metis',
    slot: parseOptionalSlot(parsed.slot),
    transactionVersion: requestedVersion,
    computeUnitPriceMicroLamports,
    computeBudgetInstructions: parsed.computeBudgetInstructions,
    setupInstructions: parsed.setupInstructions,
    otherInstructions: parsed.otherInstructions,
    swapInstruction: parsed.swapInstruction,
    cleanupInstruction: parsed.cleanupInstruction ?? null,
    tipInstruction: parsed.tipInstruction ?? null,
    addressesByLookupTableAddress: parsed.addressesByLookupTableAddress ?? {},
    blockhashWithMetadata: parsed.blockhashWithMetadata,
    feeResolution,
    effectiveSlippageBps,
  };
}

function retryDelayMs(header: string | null | undefined) {
  if (!header) return 750;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const when = Date.parse(header);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : 750;
}
export class JupiterBuildRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(header: string | null | undefined) {
    super('JUPITER_BUILD_FAILED_429');
    const seconds = Math.ceil(retryDelayMs(header) / 1000);
    this.retryAfterSeconds =
      header && Number.isSafeInteger(seconds) ? Math.max(1, seconds) : 20;
  }
}
async function requestBuild(
  url: string,
  apiKey: string | undefined,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs;
  const first = await fetchJupiterJson(url, apiKey, timeoutMs);
  if (first.status !== 429) return first;
  const delay = retryDelayMs(first.retryAfter);
  if (delay > 1000 || deadline - Date.now() <= delay + 200)
    throw new JupiterBuildRateLimitError(first.retryAfter);
  await new Promise((resolve) => setTimeout(resolve, delay));
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new JupiterBuildRateLimitError(first.retryAfter);
  const second = await fetchJupiterJson(url, apiKey, remaining);
  if (second.status === 429)
    throw new JupiterBuildRateLimitError(second.retryAfter);
  return second;
}

export async function fetchJupiterBuildPayload(
  params: FetchJupiterBuildParams,
): Promise<JupiterBuildPayload> {
  const feeResolution = resolveSafeRouteFee(params.tier, params.feeConfig);
  const effectiveSlippageBps = Math.min(
    Math.max(1, Math.trunc(params.slippageBps)),
    Math.max(1, Math.trunc(params.maxAllowedSlippageBps)),
  );
  const requestedVersion: SolanaTransactionVersion =
    params.transactionVersion ?? 0;

  const query = new URLSearchParams({
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    amount: params.amountAtomic,
    taker: params.takerPublicKey,
    slippageBps: String(effectiveSlippageBps),
    transactionVersion: String(requestedVersion),
  });

  // Jupiter /swap/v2/build rejects maxBytes (HTTP 400) when transactionVersion=1
  if (requestedVersion === 0) {
    const maxBytes =
      params.maxBytes ??
      (params.includeMemoReceipt === false
        ? JUPITER_MAX_BYTES_NO_MEMO
        : JUPITER_MAX_BYTES_WITH_MEMO);
    query.set('maxBytes', String(maxBytes));
  }

  if (feeResolution.protocolFeeBps > 0 && feeResolution.feeAccount !== null) {
    query.set('platformFeeBps', String(feeResolution.protocolFeeBps));
    query.set('feeAccount', feeResolution.feeAccount);
  }

  const baseUrl = params.buildUrl ?? JUPITER_BUILD_URL;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const response = await requestBuild(
    `${baseUrl}?${query.toString()}`,
    params.apiKey,
    timeoutMs,
  );

  if (!response.ok || response.body === null) {
    throw new Error(`JUPITER_BUILD_FAILED_${response.status}`);
  }

  return parseJupiterBuildPayload(
    response.body,
    feeResolution,
    effectiveSlippageBps,
    requestedVersion,
  );
}
