import {
  type NarrateGuardDecisionInput,
  type ScoringPolicyPort,
  type SignalCard,
  SwrCache,
  type ThreatIntelPort,
  narrateGuardDecision,
} from '@carapace/agent-core';
import {
  CRITICAL_UPSTREAM_DEGRADED_CODES,
  type DataMode,
  type GuardVerdict,
  type PresetsResponse,
  PresetsResponseSchema,
  type RpcBroadcastRejectReason,
  SAFE_ROUTE_FINALIZED_TX_VALID_FOR_SECONDS,
  SAFE_ROUTE_TX_VALID_FOR_SECONDS,
  type SafeRouteBuildRequest,
  type SafeRouteBuildRequestInput,
  SafeRouteBuildRequestSchema,
  type SafeRouteBuildResponse,
  SafeRouteBuildResponseSchema,
  type SafeRouteFeeConfigInput,
  type SafeRoutePreflight,
  type SafeRouteTier,
  type SolanaGuardRequest,
  type SolanaGuardRequestInput,
  SolanaGuardRequestSchema,
  type SolanaGuardResponse,
  SolanaGuardResponseSchema,
  type SolanaTransactionVersion,
  type SwapFundingErrorCode,
  TRANSIENT_UPSTREAM_DEGRADED_CODES,
  type Token2022ExtensionSummary,
  USDC_MINT,
  WSOL_MINT,
  formatEquityPriceUncheckedMessage,
  formatMemoReceipt,
  formatSwapSigningGuidance,
  resolveSafeRouteFee,
} from '@carapace/schemas';
import {
  type PreflightAtaRequirement,
  type TokenProgramLabel,
  calculateAtaDataLengthBytes,
  deriveAssociatedTokenAddress,
  estimateRentExemptLamportsFallback,
  evaluateWalletSolPreflight,
  resolveTokenProgramId,
} from './ata.js';
import {
  SCALE_1E8,
  computeJupiterImpliedPrice1e8,
  formatBpsPercent,
  parseAtomicBigInt,
  parseDecimalToFixed1e8,
} from './bigint-math.js';
import { broadcastRejectSummary } from './broadcast-error.js';
import {
  type CoinGeckoAttribution,
  type CoinGeckoMode,
  type IssuerListedMint,
  type ParsedCoinGeckoTelemetry,
  fetchCoinGeckoMultiTokens,
  fetchCoinGeckoTokenBundle,
  parseCoinGeckoRawBundle,
} from './coingecko-client.js';
import { equitySpreadSignalDirection } from './equity-spread.js';
import {
  type EligibleTradePair,
  type IssuerMembershipCheck,
  type SecurityIdentityFailure,
  UnsupportedInstrumentError,
  assertGuardResponseVerifiedIdentity,
  evaluateInstrumentEligibility,
  resolveTradePairShape,
} from './instrument-eligibility.js';
import { discoverStocks, inventory, lookupStockDetailed } from './inventory.js';
import {
  JUPITER_MAX_BYTES_RETRY,
  type JupiterBuildPayload,
  type ParsedJupiterRoundTrip,
  fetchJupiterBuildPayload,
  parseJupiterRoundTripRaw,
  simulateRoundTripOrder,
} from './jupiter-v2.js';
import {
  type AssembledUnsignedTransaction,
  LIGHTHOUSE_TARGET_MAX_TX_BYTES,
  assembleMemoOnlyTransaction,
  assembleSwapWithMemoTransaction,
  computeAuditHash,
  normalizeJupiterBlockhash,
} from './memo-receipt.js';
import {
  type LoadedReplaySnapshot,
  ReplayFixtureNotFoundError,
  findReplaySnapshotByMintOrId,
  listReplayPresetDefinitions,
  loadReplaySnapshots,
} from './replay-loader.js';
import {
  CANONICAL_RWA_REGISTRY,
  OFFLINE_RWA_SEED_MINTS,
  PINNED_SETTLEMENT_MINTS,
  REGULATED_RWA_ISSUERS,
  USDT_MINT,
  XSTOCKS_ISSUER_ID,
  resolveRegulatedIssuer,
  verifyIssuerRoles,
} from './rwa-registry.js';
import { evaluateSolanaSniperRules } from './sniper-rules.js';
import {
  DEFAULT_SOLANA_RPC_URL,
  type HolderSample,
  type ParsedLargestAccounts,
  type ParsedScaledUiAmountConfig,
  type ParsedSolanaMintAccount,
  SPL_TOKEN_PROGRAM_ID,
  type SolanaRpcOptions,
  TOKEN_2022_PROGRAM_ID,
  fetchMinimumBalanceForRentExemption,
  fetchMintDecimalsAndSymbol,
  fetchMintProgramAndExtensions,
  fetchParsedMintAccount,
  fetchSolanaMintTelemetry,
  fetchWalletSwapPreflightAccounts,
  getLatestBlockhash,
  isTokenAccountInitialized,
  parseLargestAccountsRaw,
  parseMintAccountRaw,
  recomputeLargestAccountsExcluding,
  sanitizeSimulationRawError,
  simulateUnsignedTransaction,
} from './solana-rpc.js';
import {
  resolveEquityPriceCheckReason,
  validateFinalSwapBuildTerms,
} from './swap-terms.js';
import {
  DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
  V1_MAX_COMPUTE_UNIT_LIMIT,
  assembleV1MemoOnlyTransaction,
  assembleV1SwapWithMemoTransaction,
  computeV1ComputeUnitLimit,
  computeV1PriorityFeeLamports,
  readV1LifetimeToken,
} from './v1-transaction.js';
import {
  DEFAULT_EQUITY_REF_TIMEOUT_MS,
  type DiaAssetGroup,
  type DiaQuotationSnapshot,
  type EquityExecutionEvidence,
  type EvaluatedXStockEquity,
  MAX_EQUITY_REFERENCE_AGE_SECONDS,
  type RateLimitBreaker,
  XSTOCKS_PUBLIC_API_BASE_URL,
  type XStockAssetSnapshot,
  type XStockDetectionResult,
  type XStockIssuerQuote,
  type XStockSystemStatus,
  deriveUsEquityCalendarSession,
  detectXStock,
  evaluateXStockEquitySnapshot,
  fetchXStockEquityPeg,
  reconfirmXStockIssuerStatus,
} from './xstock-equity.js';

export const LIVE_GUARD_TTL_MS = 45_000;
const LIVE_GUARD_SWR_MS = 45_000;
const LIVE_GUARD_MAX_LIFETIME_MS = LIVE_GUARD_TTL_MS + LIVE_GUARD_SWR_MS;
const MAX_MINT_INVALIDATION_RECORDS = 512;
const ATA_CACHE_TTL_MS = 600_000;
const ATA_CACHE_SWR_MS = 300_000;
const RENT_CACHE_TTL_MS = 600_000;
const RENT_CACHE_SWR_MS = 300_000;
const INPUT_MINT_META_TTL_MS = 600_000;
const INPUT_MINT_META_SWR_MS = 300_000;
const DEFAULT_COLLECTOR_TIMEOUT_MS = 4_500;

interface InputMintMetadata {
  readonly account?: ParsedSolanaMintAccount | undefined;
  readonly symbol: string | null;
  readonly decimals: number | null;
  readonly tokenProgram: TokenProgramLabel;
  readonly scaledUiAmountConfig: ParsedScaledUiAmountConfig | null;
  readonly metadataUri: string | null;
}

const KNOWN_INPUT_MINT_META: Readonly<Record<string, InputMintMetadata>> =
  Object.freeze({
    [USDC_MINT]: Object.freeze({
      symbol: 'USDC',
      decimals: 6,
      tokenProgram: 'spl-token' as const,
      scaledUiAmountConfig: null,
      metadataUri: null,
    }),
    [WSOL_MINT]: Object.freeze({
      symbol: 'SOL',
      decimals: 9,
      tokenProgram: 'spl-token' as const,
      scaledUiAmountConfig: null,
      metadataUri: null,
    }),
    [USDT_MINT]: Object.freeze({
      symbol: 'USDT',
      decimals: 6,
      tokenProgram: 'spl-token' as const,
      scaledUiAmountConfig: null,
      metadataUri: null,
    }),
  });

function computeValidForSeconds(
  expiresAtMs: number,
  emittedAtMs: number,
): number {
  return Math.max(
    0,
    Math.min(
      SAFE_ROUTE_TX_VALID_FOR_SECONDS,
      Math.floor((expiresAtMs - emittedAtMs) / 1_000),
    ),
  );
}

function withInputMintDefaulted(
  response: SolanaGuardResponse,
  inputMintDefaulted: boolean,
): SolanaGuardResponse {
  return {
    ...response,
    telemetry: {
      ...response.telemetry,
      jupiterSimulation: {
        ...response.telemetry.jupiterSimulation,
        inputMintDefaulted,
      },
    },
  };
}

type NarratorModel = Exclude<NarrateGuardDecisionInput['model'], null>;

export class ReplaySwapBlockedError extends Error {
  readonly code = 'REPLAY_SWAP_BLOCKED';
  readonly statusCode = 422;
  constructor() {
    super(
      'Swaps require live telemetry. Replay supports inspection and memo-only receipts.',
    );
    this.name = 'ReplaySwapBlockedError';
  }
}

export class GuardEvidenceMismatchError extends Error {
  readonly code = 'GUARD_EVIDENCE_MISMATCH';
  readonly statusCode = 422;
  constructor() {
    super('Guard evidence does not match the requested swap pair and amount.');
    this.name = 'GuardEvidenceMismatchError';
  }
}

export class PolicyGateBlockedError extends Error {
  readonly code = 'POLICY_GATE_BLOCKED';
  readonly statusCode = 422;
  readonly verdict: GuardVerdict;
  readonly reasonCodes: readonly string[];
  readonly auditHash: string;
  readonly requiresCautionAck: boolean;

  constructor(params: {
    readonly message: string;
    readonly verdict: GuardVerdict;
    readonly reasonCodes: readonly string[];
    readonly auditHash: string;
    readonly requiresCautionAck: boolean;
  }) {
    super(params.message);
    this.name = 'PolicyGateBlockedError';
    this.verdict = params.verdict;
    this.reasonCodes = params.reasonCodes;
    this.auditHash = params.auditHash;
    this.requiresCautionAck = params.requiresCautionAck;
  }
}

export class SwapFundingError extends Error {
  readonly code: SwapFundingErrorCode;
  readonly statusCode: 422 | 503;
  readonly verdict: GuardVerdict;
  readonly auditHash: string;
  readonly inputMint: string;
  readonly inputMintSymbol: string | null;
  readonly inputMintDecimals: number | null;
  readonly walletInputBalanceAtomic: string | null;
  readonly requiredInputAmountAtomic: string;
  readonly walletSolLamports: string | null;
  readonly minimumRequiredLamports: string;
  readonly preflight: SafeRoutePreflight;

  constructor(params: {
    readonly code: SwapFundingErrorCode;
    readonly message: string;
    readonly verdict: GuardVerdict;
    readonly auditHash: string;
    readonly inputMint: string;
    readonly inputMintSymbol: string | null;
    readonly inputMintDecimals: number | null;
    readonly preflight: SafeRoutePreflight;
  }) {
    super(params.message.slice(0, 500));
    this.name = 'SwapFundingError';
    this.code = params.code;
    this.statusCode = params.code === 'BALANCE_UNAVAILABLE' ? 503 : 422;
    this.verdict = params.verdict;
    this.auditHash = params.auditHash;
    this.inputMint = params.inputMint;
    this.inputMintSymbol = params.inputMintSymbol;
    this.inputMintDecimals = params.inputMintDecimals;
    this.walletInputBalanceAtomic = params.preflight.walletInputBalanceAtomic;
    this.requiredInputAmountAtomic = params.preflight.requiredInputAmountAtomic;
    this.walletSolLamports = params.preflight.walletSolLamports;
    this.minimumRequiredLamports = params.preflight.minimumRequiredLamports;
    this.preflight = params.preflight;
  }
}

function formatAtomicUnits(raw: string, decimals: number): string {
  const normalized = BigInt(raw).toString();
  if (decimals <= 0) {
    return normalized;
  }
  const digits = normalized.padStart(decimals + 1, '0');
  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals);
  let end = fraction.length;
  while (end > 0 && fraction[end - 1] === '0') end--;
  return end === 0 ? whole : `${whole}.${fraction.slice(0, end)}`;
}

function buildInsufficientInputMessage(params: {
  readonly inputMint: string;
  readonly inputMintMeta: InputMintMetadata;
  readonly available: string;
  readonly required: string;
}): string {
  const shortfall = (
    BigInt(params.required) - BigInt(params.available)
  ).toString();
  if (params.inputMint === USDC_MINT) {
    return `You need ${formatAtomicUnits(params.required, 6)} USDC. Available in this wallet: ${formatAtomicUnits(params.available, 6)} USDC. Add ${formatAtomicUnits(shortfall, 6)} USDC on Solana or reduce the purchase amount. Keep SOL for network fees and account setup.`;
  }
  const rawLabel = params.inputMintMeta.symbol?.trim() || params.inputMint;
  const label = rawLabel.slice(0, 44);
  if (params.inputMintMeta.decimals !== null) {
    const decimals = params.inputMintMeta.decimals;
    return `You need ${formatAtomicUnits(params.required, decimals)} ${label}. Available in this wallet: ${formatAtomicUnits(params.available, decimals)} ${label}. Add ${formatAtomicUnits(shortfall, decimals)} ${label} or reduce the amount.`;
  }
  return `You need ${params.required} base units of ${label}. Available in this wallet: ${params.available} base units. Fund the input account or reduce the amount.`;
}

function buildInsufficientSolMessage(preflight: SafeRoutePreflight): string {
  if (preflight.walletSolLamports !== null) {
    return `Insufficient SOL for swap, network fees, and account setup reserve. Available in this wallet: ${formatAtomicUnits(preflight.walletSolLamports, 9)} SOL; minimum required: ${formatAtomicUnits(preflight.minimumRequiredLamports, 9)} SOL. Add SOL and retry.`;
  }
  return 'Add SOL to cover network fees, any account setup reserve, and any SOL being spent.';
}

function resolveFundingFailure(params: {
  readonly preflight: SafeRoutePreflight;
  readonly inputMint: string;
  readonly inputMintMeta: InputMintMetadata;
}): { readonly code: SwapFundingErrorCode; readonly message: string } | null {
  const { preflight, inputMint, inputMintMeta } = params;
  const available = preflight.walletInputBalanceAtomic;
  const required = preflight.requiredInputAmountAtomic;
  if (preflight.hasSufficientInputBalance === false && available !== null) {
    if (BigInt(available) >= BigInt(required)) {
      return {
        code: 'INPUT_ACCOUNT_FROZEN',
        message: 'The input token account is frozen. Choose another wallet.',
      };
    }
    if (inputMint !== WSOL_MINT) {
      return {
        code:
          inputMint === USDC_MINT
            ? 'INSUFFICIENT_USDC_BALANCE'
            : 'INSUFFICIENT_INPUT_BALANCE',
        message: buildInsufficientInputMessage({
          inputMint,
          inputMintMeta,
          available,
          required,
        }),
      };
    }
  }
  if (
    preflight.hasSufficientSol === false ||
    preflight.hasSufficientInputBalance === false
  ) {
    return {
      code: 'INSUFFICIENT_SOL',
      message: buildInsufficientSolMessage(preflight),
    };
  }
  if (
    preflight.hasSufficientInputBalance !== true ||
    preflight.hasSufficientSol !== true
  ) {
    return {
      code: 'BALANCE_UNAVAILABLE',
      message: 'Could not verify wallet balances. Please retry.',
    };
  }
  return null;
}

function assertSwapFunding(params: {
  readonly preflight: SafeRoutePreflight;
  readonly guard: SolanaGuardResponse;
  readonly inputMint: string;
  readonly inputMintMeta: InputMintMetadata;
}): void {
  const failure = resolveFundingFailure(params);
  if (!failure) {
    return;
  }
  throw new SwapFundingError({
    code: failure.code,
    message: failure.message,
    verdict: params.guard.verdict,
    auditHash: params.guard.auditHash,
    inputMint: params.inputMint,
    inputMintSymbol: params.inputMintMeta.symbol,
    inputMintDecimals: params.inputMintMeta.decimals,
    preflight: params.preflight,
  });
}

type SimulationPass = 'initial' | 'final';

function isComputeBudgetExceeded(
  err: unknown,
  logs: readonly string[],
  unitsConsumed: bigint | null,
  attemptedComputeUnitLimit?: number | undefined,
): boolean {
  let parsed = err;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return false;
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const instructionError = (parsed as Record<string, unknown>).InstructionError;
  if (!Array.isArray(instructionError)) {
    return false;
  }
  if (instructionError[1] === 'ComputationalBudgetExceeded') {
    return true;
  }
  if (instructionError[1] !== 'ProgramFailedToComplete') {
    return false;
  }
  const hasComputeMeterLog = logs.some((line) =>
    /exceeded CUs meter|exceeded maximum number of instructions/i.test(line),
  );
  const reachedAttemptedLimit =
    attemptedComputeUnitLimit !== undefined &&
    unitsConsumed !== null &&
    unitsConsumed >= BigInt(attemptedComputeUnitLimit);
  return hasComputeMeterLog || reachedAttemptedLimit;
}

export class PreSignSimulationFailedError extends Error {
  readonly blockhashNotFound: boolean;
  readonly computeBudgetExceeded: boolean;
  readonly blockhashRefreshed: boolean;
  readonly blockhashRefreshAttempts: number;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | null;
  readonly pass: SimulationPass;
  readonly code = 'PRE_SIGN_SIMULATION_FAILED';
  readonly statusCode: 422 | 503;
  readonly verdict: GuardVerdict;
  readonly auditHash: string;
  readonly transactionVersion: SolanaTransactionVersion;
  readonly reason: RpcBroadcastRejectReason | null;
  readonly detail: string | null;
  readonly rpcHost: string | null;
  readonly rawErr: string | null;

  constructor(params: {
    readonly blockhashNotFound?: boolean | undefined;
    readonly computeBudgetExceeded?: boolean | undefined;
    readonly blockhashRefreshed?: boolean | undefined;
    readonly blockhashRefreshAttempts?: number | undefined;
    readonly retryable?: boolean | undefined;
    readonly retryAfterSeconds?: number | null | undefined;
    readonly pass: SimulationPass;
    readonly message: string;
    readonly verdict: GuardVerdict;
    readonly auditHash: string;
    readonly transactionVersion: SolanaTransactionVersion;
    readonly reason: RpcBroadcastRejectReason | null;
    readonly detail: string | null;
    readonly rpcHost?: string | null | undefined;
    readonly rawErr?: string | null | undefined;
  }) {
    super(params.message);
    this.name = 'PreSignSimulationFailedError';
    this.blockhashNotFound = params.blockhashNotFound ?? false;
    this.computeBudgetExceeded = params.computeBudgetExceeded ?? false;
    this.blockhashRefreshed = params.blockhashRefreshed ?? false;
    this.blockhashRefreshAttempts = params.blockhashRefreshAttempts ?? 0;
    this.retryable = params.retryable ?? this.blockhashNotFound;
    this.statusCode = this.retryable ? 503 : 422;
    this.retryAfterSeconds = this.retryable
      ? (params.retryAfterSeconds ?? GUARD_UPSTREAM_RETRY_AFTER_SECONDS)
      : null;
    this.pass = params.pass;
    this.verdict = params.verdict;
    this.auditHash = params.auditHash;
    this.transactionVersion = params.transactionVersion;
    this.reason = params.reason;
    this.detail = params.detail;
    this.rpcHost = params.rpcHost ?? null;
    this.rawErr = params.rawErr ?? null;
  }
}

export const GUARD_UPSTREAM_RETRY_AFTER_SECONDS = 2;

const CRITICAL_UPSTREAM_DEGRADED_SET: ReadonlySet<string> = new Set(
  CRITICAL_UPSTREAM_DEGRADED_CODES,
);
const TRANSIENT_UPSTREAM_DEGRADED_SET: ReadonlySet<string> = new Set(
  TRANSIENT_UPSTREAM_DEGRADED_CODES,
);

export function hasTransientUpstreamDegradation(
  reasonCodes: readonly string[],
): boolean {
  return reasonCodes.some((code) => TRANSIENT_UPSTREAM_DEGRADED_SET.has(code));
}

export function getCriticalUpstreamDegradedCodes(
  reasonCodes: readonly string[],
): string[] {
  return reasonCodes.filter((code) => CRITICAL_UPSTREAM_DEGRADED_SET.has(code));
}

function requireEligibleTradePair(
  inputMint: string,
  mint: string,
): EligibleTradePair {
  const pair = resolveTradePairShape(inputMint, mint);
  if (!pair.eligibleShape) {
    throw new UnsupportedInstrumentError({
      reasonCode: pair.reasonCode,
      message: pair.message,
      inputMint: pair.inputMint,
      mint: pair.mint,
    });
  }
  return pair;
}

function throwUnsupportedInstrument(
  pair: EligibleTradePair,
  message: string,
): never {
  throw new UnsupportedInstrumentError({
    reasonCode: 'UNSUPPORTED_INSTRUMENT',
    message,
    inputMint: pair.inputMint,
    mint: pair.mint,
    tradeDirection: pair.direction,
    securityMint: pair.securityMint,
    settlementMint: pair.settlementMint,
  });
}

function throwIssuerVerificationUnavailable(
  degradedReasonCodes: readonly string[],
  message: string,
): never {
  const codes = [...degradedReasonCodes];
  throw new GuardUpstreamDegradedError({
    message,
    degradedReasonCodes: codes,
    reasonCodes: codes,
  });
}

function assertGuardResponseAllowedForInspection(
  pair: EligibleTradePair,
  guard: SolanaGuardResponse,
): void {
  const hasIdentityFailure =
    guard.reasonCodes.includes('UNVERIFIED_INSTRUMENT_IDENTITY') ||
    guard.reasonCodes.includes('ISSUER_AUTHORITY_MISMATCH');
  if (hasIdentityFailure) {
    return;
  }
  const isSecurityUnavailable =
    pair.direction === 'BUY'
      ? guard.telemetry.issuerVerification?.status === 'UNAVAILABLE'
      : guard.telemetry.heldToken?.mint === pair.securityMint &&
        guard.telemetry.heldToken.issuerStatus === 'UNAVAILABLE';
  if (isSecurityUnavailable) {
    throwIssuerVerificationUnavailable(
      ['ISSUER_VERIFICATION_UNAVAILABLE'],
      pair.direction === 'BUY'
        ? 'Issuer identity verification is temporarily unavailable for the target tokenized stock/ETF.'
        : 'Issuer identity verification is temporarily unavailable for the held tokenized stock/ETF.',
    );
  }
  const isSecurityVerified =
    pair.direction === 'BUY'
      ? guard.telemetry.issuerVerification?.issuer === XSTOCKS_ISSUER_ID &&
        guard.telemetry.issuerVerification?.status === 'VERIFIED'
      : guard.telemetry.heldToken?.mint === pair.securityMint &&
        guard.telemetry.heldToken.issuerStatus === 'VERIFIED';
  if (!isSecurityVerified || !guard.telemetry.xstockPeg.isXStock) {
    throwUnsupportedInstrument(
      pair,
      'Token is not a verified tokenized stock/ETF eligible for Carapace evaluation.',
    );
  }
}

function inputMintMetaFromAccount(
  mint: string,
  account: ParsedSolanaMintAccount,
): InputMintMetadata {
  const canonicalSymbol = CANONICAL_RWA_REGISTRY[mint]?.symbol ?? null;
  const metadataExt = account.token2022Extensions.find(
    (ext) => ext.type === 'tokenMetadata',
  );
  const rawSymbol = metadataExt?.details.symbol;
  const parsedSymbol =
    typeof rawSymbol === 'string' && rawSymbol.trim().length > 0
      ? rawSymbol.trim()
      : null;
  const validMint = account.exists && account.isMint && !account.degraded;
  return {
    account,
    symbol: canonicalSymbol ?? displaySymbol(mint) ?? parsedSymbol,
    decimals: validMint ? account.decimals : null,
    tokenProgram: validMint ? account.tokenProgram : 'unknown',
    scaledUiAmountConfig: account.scaledUiAmountConfig,
    metadataUri: account.metadataUri,
  };
}

function shouldCacheLiveGuardEntry(entry: InternalGuardEntry): boolean {
  const { telemetry, reasonCodes } = entry.response;
  if (
    reasonCodes.includes('ISSUER_VERIFICATION_UNAVAILABLE') ||
    telemetry.issuerVerification?.status === 'UNAVAILABLE' ||
    telemetry.heldToken?.issuerStatus === 'UNAVAILABLE'
  ) {
    return false;
  }
  return (
    !hasTransientUpstreamDegradation(
      reasonCodes.filter(
        (code) =>
          code !== 'MARKET_UNAVAILABLE' ||
          telemetry.market.status !== 'DISABLED',
      ),
    ) &&
    !(
      telemetry.market.status === 'DISABLED' &&
      telemetry.holders?.status === 'UNAVAILABLE'
    )
  );
}

export class GuardUpstreamDegradedError extends Error {
  readonly code = 'GUARD_UPSTREAM_DEGRADED';
  readonly statusCode = 503;
  readonly retryable = true;
  readonly retryAfterSeconds: number;
  readonly degradedReasonCodes: readonly string[];
  readonly reasonCodes: readonly string[];

  constructor(params: {
    readonly message: string;
    readonly degradedReasonCodes: readonly string[];
    readonly reasonCodes: readonly string[];
    readonly retryAfterSeconds?: number | undefined;
  }) {
    super(params.message);
    this.name = 'GuardUpstreamDegradedError';
    this.retryAfterSeconds =
      params.retryAfterSeconds ?? GUARD_UPSTREAM_RETRY_AFTER_SECONDS;
    this.degradedReasonCodes = params.degradedReasonCodes;
    this.reasonCodes = params.reasonCodes;
  }
}

function assertNoCriticalUpstreamDegradation(guard: SolanaGuardResponse): void {
  if (
    guard.dataMode === 'RECORDED_REPLAY' ||
    guard.verdict === 'BLOCK_RISK' ||
    guard.verdict === 'NO_POOL'
  ) {
    return;
  }
  const degradedReasonCodes = getCriticalUpstreamDegradedCodes(
    guard.reasonCodes,
  );
  if (degradedReasonCodes.length > 0) {
    throw new GuardUpstreamDegradedError({
      message: `Pre-sign security check could not complete because critical upstream telemetry timed out or degraded (${degradedReasonCodes.join(', ')}). This is a transient infrastructure failure, not a token risk verdict. Retry in ${GUARD_UPSTREAM_RETRY_AFTER_SECONDS}s.`,
      degradedReasonCodes,
      reasonCodes: guard.reasonCodes,
    });
  }
}

export interface MarketEnrichmentProvider {
  get(mint: string): Promise<{
    sourceUrl: string;
    priceUsd?: string;
    liquidityUsd?: string;
    volume24hUsd?: string;
    fdvUsd?: string;
    poolCount?: number;
    poolAgeHours?: number;
    knownPoolAddresses?: readonly string[];
    txns24h?: number;
    uniqueTraders24h?: number;
  } | null>;
}
export interface GuardServiceConfig {
  readonly marketProvider?: MarketEnrichmentProvider;
  readonly coingeckoMode?: CoinGeckoMode | undefined;
  readonly coingeckoProApiKey?: string | undefined;
  readonly coingeckoDemoApiKey?: string | undefined;
  readonly solanaRpcUrl?: string | undefined;
  readonly solanaRpcFallbackUrl?: string | undefined;
  readonly jupiterApiKey?: string | undefined;
  readonly diaLuminaEnabled?: boolean | undefined;
  readonly xstocksIssuerQuoteFallback?: boolean | undefined;
  readonly equityRefTimeoutMs?: number | undefined;
  readonly hackathonFeeZero?: boolean | undefined;
  readonly coreFeeBps?: number | undefined;
  readonly longtailFeeBps?: number | undefined;
  readonly v1SimulationDiagnostics?: boolean;
  readonly maxComputeUnitPriceMicroLamports?: bigint | undefined;
  readonly feeAccountUsdc?: string | undefined;
  readonly feeAccountWsol?: string | undefined;
  readonly narratorModel?: NarratorModel | null | undefined;
  readonly narratorFallbackModel?: NarratorModel | undefined;
  readonly narratorModelId?: string | undefined;
  readonly narratorFallbackModelId?: string | undefined;
  readonly scoringPolicy?: ScoringPolicyPort | undefined;
  readonly threatIntel?: ThreatIntelPort | undefined;
  readonly replayDir?: string | undefined;
  readonly collectorTimeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

type MintInvalidationKind =
  | 'ISSUER_AUTHORITY_MISMATCH'
  | 'UNVERIFIED_INSTRUMENT_IDENTITY'
  | 'UNSUPPORTED_INSTRUMENT'
  | 'ISSUER_VERIFICATION_UNAVAILABLE';

interface MintInvalidationRecord {
  readonly seq: number;
  readonly kind: MintInvalidationKind;
  readonly message: string;
  readonly retireAfterMs: number;
  readonly minContextSlot: number | null;
}

interface InternalGuardEntry {
  readonly response: SolanaGuardResponse;
  readonly slot: number;
  readonly securityAccountSlot?: number | null | undefined;
  readonly inputMintMeta?: InputMintMetadata | undefined;
  readonly evaluationSeq?: number | undefined;
  readonly invalidatedDuringLoad?: boolean | undefined;
  readonly haltSeq?: number | undefined;
  readonly haltedDuringLoad?: boolean | undefined;
  readonly equityEvidence?: EquityExecutionEvidence | undefined;
  readonly xstockSymbol?: string | null | undefined;
  readonly settlementUsdPrice1e8?: bigint | null | undefined;
  readonly securityDecimals?: number | null | undefined;
  readonly settlementDecimals?: number | null | undefined;
}

function isConfirmedHaltedGuard(
  guard: SolanaGuardResponse,
  equityEvidence?: EquityExecutionEvidence,
): boolean {
  if (equityEvidence?.confirmedHalted === true) {
    return true;
  }
  return guard.flags.some(
    (flag) => flag.code === 'EQUITY_MARKET_CLOSED' && flag.severity === 'HIGH',
  );
}

function isDiaReferenceCurrent(
  entry: InternalGuardEntry,
  nowMs: number,
): boolean {
  const peg = entry.response.telemetry.xstockPeg;
  if (peg.referenceSource !== 'DIA_LUMINA') {
    return true;
  }
  const ev = entry.equityEvidence;
  if (ev?.referenceStaleFlag === true) {
    return false;
  }
  const rawPublishedAtMs =
    ev?.referencePublishedAtMs ??
    (peg.referencePublishedAt
      ? Date.parse(peg.referencePublishedAt)
      : Number.NaN);
  if (
    typeof rawPublishedAtMs !== 'number' ||
    !Number.isFinite(rawPublishedAtMs) ||
    rawPublishedAtMs <= 0 ||
    rawPublishedAtMs > nowMs
  ) {
    return false;
  }
  if (
    Math.floor((nowMs - rawPublishedAtMs) / 1000) >
    MAX_EQUITY_REFERENCE_AGE_SECONDS
  ) {
    return false;
  }
  return true;
}

function settlementBlockReason(
  status: SolanaGuardResponse['telemetry']['xstockPeg']['referenceStatus'],
  price: bigint | null | undefined,
): string | undefined {
  if (status === 'FRESH' && (price ?? 0n) <= 0n) {
    return 'Settlement USD pricing is unavailable for final fill verification. Use USDC or retry when conversion pricing is available.';
  }
  return undefined;
}

function equitySlippageCap(guard: SolanaGuardResponse): number {
  // At +75 bps a buy with 70 bps slippage costs at most 1.0075 / 0.993
  // times reference before atomic rounding. Validate the actual minimum too.
  return guard.telemetry.xstockPeg.referenceStatus === 'FRESH'
    ? 70
    : guard.verdict === 'EXECUTE' || guard.verdict === 'WAIT_STALE_NAV'
      ? 150
      : 1_000;
}

interface ValidatedSwapBuildPayload {
  readonly minOutAmountAtomic: string;
  readonly equityPriceChecked: boolean;
}

function buildEquityPriceCheckFields(
  guard: SolanaGuardResponse,
  equityPriceChecked: boolean,
  effectiveSlippageBps: number,
) {
  if (equityPriceChecked) {
    return { equityPriceChecked: true as const };
  }
  const reason = resolveEquityPriceCheckReason(guard);
  return {
    equityPriceChecked: false as const,
    equityPriceCheckReason: reason,
    equityPriceCheckMessage: formatEquityPriceUncheckedMessage(
      reason,
      effectiveSlippageBps,
    ),
  };
}

function isGuardEntryEvidenceCurrentForBuild(
  entry: InternalGuardEntry,
  nowMs: number,
): boolean {
  if (!entry.response.telemetry.xstockPeg.isXStock) {
    return true;
  }
  return isDiaReferenceCurrent(entry, nowMs) && isSessionCurrent(entry, nowMs);
}

function isSessionCurrent(entry: InternalGuardEntry, nowMs: number): boolean {
  const evaluatedAtMs = Date.parse(entry.response.evaluatedAt);
  const nextSessionChangeAtMs =
    entry.equityEvidence?.nextSessionChangeAtMs ?? null;
  if (
    nextSessionChangeAtMs !== null &&
    Number.isFinite(evaluatedAtMs) &&
    evaluatedAtMs < nextSessionChangeAtMs &&
    nowMs >= nextSessionChangeAtMs
  ) {
    return false;
  }
  if (Number.isFinite(evaluatedAtMs)) {
    const prevCalendar = deriveUsEquityCalendarSession(
      Math.floor(evaluatedAtMs / 1000),
    );
    const nowCalendar = deriveUsEquityCalendarSession(Math.floor(nowMs / 1000));
    if (prevCalendar.marketSession !== nowCalendar.marketSession) {
      return false;
    }
  }
  return true;
}

function isSameOrOlderSlot(
  candidateSlot: number | null | undefined,
  rejectedSlot: number | null | undefined,
): boolean {
  if (candidateSlot === null || candidateSlot === undefined) {
    return true;
  }
  if (rejectedSlot === null || rejectedSlot === undefined) {
    return false;
  }
  return candidateSlot <= rejectedSlot;
}

function selectEffectiveBuyMintAccount(
  pair: EligibleTradePair,
  coldPrecheck: {
    readonly securityAccount: ParsedSolanaMintAccount;
    readonly securityIdentityFailure: SecurityIdentityFailure | undefined;
  } | null,
  secondSolanaMint: ParsedSolanaMintAccount,
): ParsedSolanaMintAccount {
  if (
    pair.direction === 'BUY' &&
    coldPrecheck?.securityIdentityFailure !== undefined &&
    isSameOrOlderSlot(secondSolanaMint.slot, coldPrecheck.securityAccount.slot)
  ) {
    return coldPrecheck.securityAccount;
  }
  return secondSolanaMint;
}

function resolveSettlementUsdPrice1e8(
  pair: EligibleTradePair,
  targetCg: ParsedCoinGeckoTelemetry,
  inputCg: ParsedCoinGeckoTelemetry | null,
): bigint | null {
  if (pair.settlementMint === USDC_MINT) {
    return SCALE_1E8;
  }
  const cg = pair.direction === 'SELL' ? targetCg : inputCg;
  if (!cg || cg.degraded || cg.priceUsd1e8 === null || cg.priceUsd1e8 <= 0n) {
    return null;
  }
  return cg.priceUsd1e8;
}

function resolveTradeDecimals(
  pair: EligibleTradePair,
  solanaMint: ParsedSolanaMintAccount,
  inputMintMeta: InputMintMetadata,
): {
  readonly securityDecimals: number | null;
  readonly settlementDecimals: number | null;
} {
  const targetDecimals =
    solanaMint.isMint && !solanaMint.degraded
      ? solanaMint.decimals
      : (KNOWN_INPUT_MINT_META[pair.mint]?.decimals ?? null);
  const inputDecimals = inputMintMeta.decimals;
  return pair.direction === 'BUY'
    ? { securityDecimals: targetDecimals, settlementDecimals: inputDecimals }
    : { securityDecimals: inputDecimals, settlementDecimals: targetDecimals };
}

function maxContextSlot(
  a: number | null | undefined,
  b: number | null | undefined,
): number | null {
  const validA =
    typeof a === 'number' && Number.isInteger(a) && a >= 0 ? a : null;
  const validB =
    typeof b === 'number' && Number.isInteger(b) && b >= 0 ? b : null;
  if (validA === null) return validB;
  if (validB === null) return validA;
  return Math.max(validA, validB);
}

function resolveDataMode(
  requestMode: 'live' | 'replay',
  coingeckoMode: CoinGeckoMode,
  tierUsed: ParsedCoinGeckoTelemetry['tierUsed'],
): DataMode {
  if (requestMode === 'replay' || coingeckoMode === 'replay') {
    return 'RECORDED_REPLAY';
  }
  return tierUsed === 'ANALYST' ? 'LIVE_ANALYST' : 'LIVE_DEMO';
}

function buildFeeConfigForInputMint(
  inputMint: string,
  config: GuardServiceConfig,
  feeAtaInitialized: boolean,
): SafeRouteFeeConfigInput {
  const rawFeeAccount =
    inputMint === USDC_MINT
      ? config.feeAccountUsdc?.trim() || null
      : inputMint === WSOL_MINT
        ? config.feeAccountWsol?.trim() || null
        : null;

  return {
    hackathonFeeZero: config.hackathonFeeZero ?? true,
    coreFeeBps: config.coreFeeBps ?? 10,
    longtailFeeBps: config.longtailFeeBps ?? 15,
    feeAccount: rawFeeAccount,
    feeAccountInitialized: feeAtaInitialized,
  };
}

function resolveTierFromTelemetry(
  mint: string,
  coingecko: ParsedCoinGeckoTelemetry,
  xstock: EvaluatedXStockEquity,
): SafeRouteTier {
  if (PINNED_SETTLEMENT_MINTS.has(mint) || xstock.isXStock) return 'CORE';
  if (
    coingecko.gtVerified &&
    coingecko.liquidityUsd1e8 !== null &&
    coingecko.liquidityUsd1e8 >= 500_000n * SCALE_1E8
  ) {
    return 'CORE';
  }
  return 'LONGTAIL';
}

function buildSignalCards(params: {
  readonly mint: string;
  readonly observedAt: string;
  readonly solanaMint: ParsedSolanaMintAccount;
  readonly coingecko: ParsedCoinGeckoTelemetry;
  readonly jupiter: ParsedJupiterRoundTrip;
  readonly xstock: EvaluatedXStockEquity;
  readonly xstockDexSourceUrl?: string | undefined;
  readonly top10ConcentrationBps: number | null;
  readonly spotDivergenceBps: number | null;
}): SignalCard[] {
  const cards: SignalCard[] = [];

  if (params.coingecko.priceUsd !== null) {
    cards.push({
      toolId: 'market-enrichment',
      asset: params.mint,
      metric: 'spot_price_usd',
      value: params.coingecko.priceUsd,
      unit: 'USD',
      direction: 'neutral',
      confidence: 0.95,
      sourceUrl: params.coingecko.sourceUrl,
      observedAt: params.observedAt,
    });
  }

  if (params.coingecko.liquidityUsd !== null) {
    cards.push({
      toolId: 'market-enrichment',
      asset: params.mint,
      metric: 'pool_liquidity_usd',
      value: params.coingecko.liquidityUsd,
      unit: 'USD',
      direction:
        params.coingecko.liquidityUsd1e8 !== null &&
        params.coingecko.liquidityUsd1e8 < 50_000n * SCALE_1E8
          ? 'risk'
          : 'safe',
      confidence: 0.95,
      sourceUrl: params.coingecko.sourceUrl,
      observedAt: params.observedAt,
    });
  }

  if (params.jupiter.roundTripLossBps !== null) {
    cards.push({
      toolId: 'jupiter-v2-order',
      asset: params.mint,
      metric: 'round_trip_loss_bps',
      value: params.jupiter.roundTripLossBps,
      unit: 'bps',
      direction:
        params.jupiter.roundTripLossBps >= 1_000
          ? 'risk'
          : params.jupiter.roundTripLossBps >= 200
            ? 'warn'
            : 'safe',
      confidence: 0.98,
      sourceUrl: params.jupiter.sourceUrl,
      observedAt: params.observedAt,
    });
  }

  if (params.spotDivergenceBps !== null) {
    cards.push({
      toolId: 'jupiter-v2-order',
      asset: params.mint,
      metric: 'spot_divergence_bps',
      value: params.spotDivergenceBps,
      unit: 'bps',
      direction:
        params.spotDivergenceBps >= 500
          ? 'risk'
          : params.spotDivergenceBps >= 200
            ? 'warn'
            : 'safe',
      confidence: 0.95,
      sourceUrl: params.jupiter.sourceUrl,
      relatedSourceUrls: [params.coingecko.sourceUrl],
      observedAt: params.observedAt,
    });
  }

  if (params.top10ConcentrationBps !== null) {
    cards.push({
      toolId: 'solana-rpc',
      asset: params.mint,
      metric: 'top10_concentration_pct',
      value: formatBpsPercent(params.top10ConcentrationBps),
      unit: '%',
      direction: params.top10ConcentrationBps >= 7_500 ? 'risk' : 'neutral',
      confidence: 0.95,
      sourceUrl: params.solanaMint.sourceUrl,
      observedAt: params.observedAt,
    });
  }

  const xstockToolId =
    params.xstock.referenceSource === 'DIA_LUMINA'
      ? 'dia-lumina-v2'
      : 'xstocks-issuer-v2';

  if (params.xstock.isXStock && params.xstock.spreadBps !== null) {
    cards.push({
      toolId: xstockToolId,
      asset: params.mint,
      metric: 'xstock_peg_spread_bps',
      value: params.xstock.spreadBps,
      unit: 'bps',
      direction: equitySpreadSignalDirection(params.xstock.spreadBps),
      confidence: 0.95,
      sourceUrl:
        params.xstock.referenceSourceUrl ?? XSTOCKS_PUBLIC_API_BASE_URL,
      relatedSourceUrls: [
        params.xstockDexSourceUrl ?? params.coingecko.sourceUrl,
      ],
      observedAt: params.observedAt,
    });
  }

  if (params.xstock.isXStock && params.xstock.ageSeconds !== null) {
    cards.push({
      toolId: xstockToolId,
      asset: params.mint,
      metric: 'xstock_reference_age_seconds',
      value: params.xstock.ageSeconds,
      unit: 's',
      direction: params.xstock.referenceStatus === 'STALE' ? 'warn' : 'neutral',
      confidence: 0.95,
      sourceUrl:
        params.xstock.referenceSourceUrl ?? XSTOCKS_PUBLIC_API_BASE_URL,
      observedAt: params.observedAt,
    });
  }

  return cards;
}

function buildDegradedSolanaMint(mint: string): ParsedSolanaMintAccount {
  return {
    exists: false,
    isMint: false,
    degraded: true,
    slot: null,
    accountOwner: null,
    accountType: null,
    tokenProgram: 'unknown',
    decimals: 0,
    supplyAtomic: '0',
    supplyBigInt: 0n,
    mintAuthority: null,
    mintAuthorityActive: false,
    freezeAuthority: null,
    freezeAuthorityActive: false,
    token2022Extensions: [],
    scaledUiAmountConfig: null,
    metadataUri: null,
    sourceUrl: `https://solscan.io/token/${mint}`,
  };
}

function buildDegradedLargestAccounts(): ParsedLargestAccounts {
  return {
    top10ConcentrationBps: null,
    top1ConcentrationBps: null,
    accountCount: 0,
    excludedPoolAccountCount: 0,
    rawAccounts: [],
    degraded: true,
  };
}

function buildDegradedCoinGecko(mint: string): ParsedCoinGeckoTelemetry {
  return parseCoinGeckoRawBundle(
    { mint, token: null, info: null, pools: null },
    { tierUsed: 'UNAVAILABLE', notFound: false, degraded: true },
  );
}

function buildDegradedJupiter(
  inputMint: string,
  targetMint: string,
  amountAtomic: string,
): ParsedJupiterRoundTrip {
  return parseJupiterRoundTripRaw({
    inputMint,
    targetMint,
    inputAmountAtomic: amountAtomic,
    entryRaw: null,
    exitRaw: null,
    degraded: true,
  });
}

function buildDegradedXStock(
  detection?: XStockDetectionResult,
  coingecko?: ParsedCoinGeckoTelemetry,
  scaledUiAmountConfig?: ParsedScaledUiAmountConfig | null,
  nowMs?: number,
  options?: {
    readonly xstockSymbol?: string | null | undefined;
    readonly diaLuminaEnabled?: boolean | undefined;
    readonly issuerFallbackEnabled?: boolean | undefined;
  },
): EvaluatedXStockEquity {
  if (detection?.isXStock) {
    return evaluateXStockEquitySnapshot({
      isXStock: true,
      underlyingTicker: detection.underlyingTicker,
      xstockSymbol: options?.xstockSymbol,
      diaLuminaEnabled: options?.diaLuminaEnabled,
      issuerFallbackEnabled: options?.issuerFallbackEnabled,
      dexPriceUsd1e8: coingecko?.priceUsd1e8 ?? null,
      rawSnapshot: null,
      scaledUiAmountConfig,
      nowUnixSeconds:
        nowMs !== undefined ? Math.floor(nowMs / 1000) : undefined,
      unavailableReason: 'TIMEOUT_OR_NETWORK',
    });
  }
  return {
    isXStock: false,
    underlyingTicker: null,
    referenceStatus: 'NOT_APPLICABLE',
    referenceSource: null,
    dexPriceUsd: null,
    rawDexPriceUsd: null,
    referencePriceUsd: null,
    spreadBps: null,
    spreadLabel: null,
    scaledUiMultiplier: null,
    scaledUiMultiplierPending: false,
    scaledUiEffectiveTimestamp: null,
    referencePublishedAt: null,
    referenceSourceUrl: null,
    marketSession: null,
    xstockTradingOpen: null,
    isTradingHalted: false,
    marketSessionSourceUrl: null,
    ageSeconds: null,
    unavailableReason: null,
    unavailableHttpStatus: null,
  };
}

function displaySymbol(mint: string) {
  return mint === 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' ? 'JUP' : null;
}
function executionPrice(
  order: ParsedJupiterRoundTrip,
  usdcPair: boolean,
  isBuy: boolean,
  decimals: number | null,
) {
  if (!usdcPair) return { price: null, reason: 'NON_USDC_PAIR' } as const;
  if (!order.entryMatchesRequest || !order.entryRouteAvailable)
    return { price: null, reason: 'NO_MATCHING_ORDER' } as const;
  const input = parseAtomicBigInt(order.inputAmountAtomic);
  const output = parseAtomicBigInt(order.entryOutAmountAtomic);
  // USDC atomic amounts use six decimals. Peg prices use eight.
  const price =
    input && output && decimals !== null
      ? computeJupiterImpliedPrice1e8(
          (isBuy ? input : output) * 100n,
          isBuy ? output : input,
          decimals,
        )
      : null;
  if (!price)
    return { price: null, reason: 'INVALID_AMOUNT_OR_DECIMALS' } as const;
  return { price, reason: null } as const;
}
type GuardInputs = {
  readonly request: SolanaGuardRequest;
  readonly dataMode: DataMode;
  readonly recordedAt: string | null;
  readonly evaluatedAt: string;
  readonly solanaMint: ParsedSolanaMintAccount;
  readonly largestAccounts: ParsedLargestAccounts;
  readonly coingecko: ParsedCoinGeckoTelemetry;
  readonly jupiter: ParsedJupiterRoundTrip;
  readonly xstock: EvaluatedXStockEquity;
  readonly xstockSourceUrl?: string | undefined;
  readonly xstockDexSourceUrl?: string | undefined;
  readonly inputMintMeta: InputMintMetadata;
  readonly partial?: boolean;
  readonly listedRwaMints?: ReadonlySet<string> | undefined;
  readonly securityIdentityFailure?: SecurityIdentityFailure | undefined;
  readonly securityAccountSlot?: number | null | undefined;
  readonly xstockSymbol?: string | null | undefined;
  readonly settlementUsdPrice1e8?: bigint | null | undefined;
  readonly securityDecimals?: number | null | undefined;
  readonly settlementDecimals?: number | null | undefined;
};
function heldEvidence(
  params: GuardInputs,
  replay: boolean,
): Pick<SolanaGuardResponse['telemetry'], 'heldToken'> {
  const held = params.inputMintMeta.account;
  const heldIssuer = resolveRegulatedIssuer(
    params.request.inputMint,
    params.listedRwaMints,
  );
  return {
    ...(!replay &&
    !PINNED_SETTLEMENT_MINTS.has(params.request.inputMint) &&
    params.request.inputMint !== params.request.mint
      ? {
          heldToken: {
            mint: params.request.inputMint,
            symbol: params.inputMintMeta.symbol,
            issuerStatus:
              !held || held.degraded
                ? 'UNAVAILABLE'
                : !heldIssuer
                  ? params.partial
                    ? 'UNAVAILABLE'
                    : 'UNLISTED'
                  : verifyIssuerRoles(heldIssuer, held, replay)
                    ? 'VERIFIED'
                    : 'REJECTED',
            mintAuthorityActive: held?.mintAuthorityActive ?? false,
            freezeAuthorityActive: held?.freezeAuthorityActive ?? false,
            extensions: [...(held?.token2022Extensions ?? [])],
          },
        }
      : {}),
  };
}
function issuerEvidence(
  params: GuardInputs,
  evaluation: { top10ConcentrationBps: number | null },
): Pick<
  SolanaGuardResponse['telemetry'],
  'issuerVerification' | 'holders' | 'heldToken'
> {
  const replay = params.dataMode === 'RECORDED_REPLAY';
  const issuer = resolveRegulatedIssuer(
    params.request.mint,
    params.listedRwaMints,
  );
  return {
    ...heldEvidence(params, replay),
    holders: {
      status:
        params.request.mint === WSOL_MINT
          ? 'NOT_APPLICABLE'
          : evaluation.top10ConcentrationBps === null
            ? 'UNAVAILABLE'
            : 'MEASURED',
      slot: params.largestAccounts.slot ?? null,
      observedAt: params.largestAccounts.observedAt ?? null,
      excludedPools: params.largestAccounts.excludedPoolAccountCount,
    },
    issuerVerification: {
      issuer: issuer?.issuerId ?? null,
      source: !issuer
        ? null
        : replay
          ? 'REPLAY'
          : CANONICAL_RWA_REGISTRY[params.request.mint]
            ? 'PINNED'
            : 'XSTOCKS_V2',
      status: !issuer
        ? params.partial
          ? 'UNAVAILABLE'
          : 'UNLISTED'
        : params.solanaMint.degraded
          ? 'UNAVAILABLE'
          : verifyIssuerRoles(issuer, params.solanaMint, replay)
            ? 'VERIFIED'
            : 'REJECTED',
    },
  };
}
export class SolanaGuardService {
  private readonly holders: SwrCache<HolderSample>;

  private readonly stocks = new SwrCache<{
    items: { mint: string; symbol: string; aliases: string[] }[];
    partial: boolean;
    cacheable: boolean;
    asOf: string;
  }>();
  async listStocks() {
    if (this.config.coingeckoMode === 'replay')
      return {
        items: Object.values(OFFLINE_RWA_SEED_MINTS).map((x) => ({
          ...x,
          aliases: [x.underlyingTicker],
        })),
        partial: false,
        asOf: null,
        stale: false,
      };
    const result = await this.stocks.getOrLoad(
      'stocks',
      async () => {
        const { value } = await this.discovery();
        const report = await inventory(value.mints, {
          rpcUrl: this.config.solanaRpcUrl,
          fallbackRpcUrl: this.config.solanaRpcFallbackUrl,
        });
        const items = report.records.flatMap((r) => {
          const x = value.mints.get(r.mint);
          return x && r.reason === 'VERIFIED'
            ? [
                {
                  mint: x.mint,
                  symbol: x.symbol,
                  aliases: [x.underlyingTicker],
                },
              ]
            : [];
        });
        return {
          items,
          partial: value.partial || report.unavailable > 0,
          cacheable:
            value.traversalComplete &&
            report.unavailable === 0 &&
            items.length > 0,
          asOf: new Date().toISOString(),
        };
      },
      { ttlMs: 900000, swrMs: 900000, shouldCache: (x) => x.cacheable },
    );
    return { ...result.value, stale: result.status === 'HIT_STALE' };
  }
  private async resolveSecurityMembership(
    securityMint: string,
    metadataUri: string | null,
    timeoutMs: number,
  ): Promise<IssuerMembershipCheck> {
    const pinned = OFFLINE_RWA_SEED_MINTS[securityMint];
    if (pinned) {
      return {
        status: 'LISTED',
        entry: {
          mint: pinned.mint,
          symbol: pinned.symbol,
          underlyingTicker: pinned.underlyingTicker,
        },
        source: 'XSTOCKS_V2',
      };
    }
    const cached = this.issuerCache.get('issuer');
    if (cached) {
      const listed = cached.mints.get(securityMint);
      if (listed) {
        return { status: 'LISTED', entry: listed, source: 'XSTOCKS_V2' };
      }
      if (cached.traversalComplete && cached.rejectedRows.length === 0) {
        return { status: 'UNLISTED' };
      }
      return lookupStockDetailed(securityMint, metadataUri, timeoutMs);
    }
    return lookupStockDetailed(securityMint, metadataUri, timeoutMs);
  }
  private discovery() {
    return this.issuerCache.getOrLoad('issuer', discoverStocks, {
      ttlMs: 21600000,
      swrMs: 0,
      shouldCache: (items) => items.traversalComplete,
    });
  }
  private async market(
    mint: string,
    opts: Parameters<typeof fetchCoinGeckoTokenBundle>[1],
  ): Promise<ParsedCoinGeckoTelemetry> {
    if (this.config.coingeckoMode) return fetchCoinGeckoTokenBundle(mint, opts);
    const empty = buildDegradedCoinGecko(mint);
    const data = await this.config.marketProvider?.get(mint);
    if (!data || new URL(data.sourceUrl).protocol !== 'https:') return empty;
    return {
      ...empty,
      sourceUrl: data.sourceUrl,
      priceUsd: data.priceUsd ?? null,
      liquidityUsd: data.liquidityUsd ?? null,
      volume24hUsd: data.volume24hUsd ?? null,
      fdvUsd: data.fdvUsd ?? null,
      knownPoolAddresses: data.knownPoolAddresses ?? [],
      poolAgeHours: data.poolAgeHours ?? null,
      txns24h: data.txns24h ?? null,
      uniqueTraders24h: data.uniqueTraders24h ?? null,
      degraded: false,
      poolCount: data.poolCount ?? -1,
      priceUsd1e8: parseDecimalToFixed1e8(data.priceUsd ?? null),
      liquidityUsd1e8: parseDecimalToFixed1e8(data.liquidityUsd ?? null),
      volume24h1e8: parseDecimalToFixed1e8(data.volume24hUsd ?? null),
      fdvUsd1e8: parseDecimalToFixed1e8(data.fdvUsd ?? null),
    };
  }
  private readonly config: GuardServiceConfig;
  private readonly guardCache: SwrCache<InternalGuardEntry>;
  private readonly feeAtaCache: SwrCache<boolean>;
  private readonly issuerCache: SwrCache<
    Awaited<ReturnType<typeof discoverStocks>>
  >;
  private readonly rentExemptionCache: SwrCache<bigint>;
  private readonly inputMintMetaCache: SwrCache<InputMintMetadata>;
  private readonly diaCatalogCache: SwrCache<
    ReadonlyMap<string, DiaAssetGroup>
  >;
  private readonly diaQuoteCache: SwrCache<DiaQuotationSnapshot | null>;
  private readonly xstockAssetCache: SwrCache<XStockAssetSnapshot>;
  private readonly xstockStatusCache: SwrCache<XStockSystemStatus>;
  private readonly xstockPriceCache: SwrCache<XStockIssuerQuote | null>;
  private readonly diaBreaker: RateLimitBreaker = { blockedUntilMs: 0 };
  private readonly xstocksBreaker: RateLimitBreaker = { blockedUntilMs: 0 };
  private readonly securityMintInvalidations = new Map<
    string,
    MintInvalidationRecord
  >();
  private readonly securityMintHalts = new Map<
    string,
    { readonly seq: number; readonly retireAfterMs: number }
  >();
  private readonly activeMintRefs = new Map<string, number>();
  private nextInvalidationSeq = 0;
  private nextHaltSeq = 0;
  private globalInvalidationFloorSeq = 0;
  private globalHaltFloorSeq = 0;

  constructor(config: GuardServiceConfig = {}) {
    this.config = config;
    const now = config.now ?? (() => Date.now());
    this.holders = new SwrCache<HolderSample>({ maxEntries: 512, now });
    this.guardCache = new SwrCache<InternalGuardEntry>({
      maxEntries: 512,
      now,
    });
    this.feeAtaCache = new SwrCache<boolean>({
      maxEntries: 32,
      now,
    });
    this.issuerCache = new SwrCache<Awaited<ReturnType<typeof discoverStocks>>>(
      {
        maxEntries: 8,
        now,
      },
    );
    this.rentExemptionCache = new SwrCache<bigint>({
      maxEntries: 64,
      now,
    });
    this.inputMintMetaCache = new SwrCache<InputMintMetadata>({
      maxEntries: 128,
      now,
    });
    this.diaCatalogCache = new SwrCache<ReadonlyMap<string, DiaAssetGroup>>({
      maxEntries: 4,
      now,
    });
    this.diaQuoteCache = new SwrCache<DiaQuotationSnapshot | null>({
      maxEntries: 256,
      now,
    });
    this.xstockAssetCache = new SwrCache<XStockAssetSnapshot>({
      maxEntries: 256,
      now,
    });
    this.xstockStatusCache = new SwrCache<XStockSystemStatus>({
      maxEntries: 256,
      now,
    });
    this.xstockPriceCache = new SwrCache<XStockIssuerQuote | null>({
      maxEntries: 256,
      now,
    });
  }

  async evaluateSolanaGuard(
    rawRequest: SolanaGuardRequestInput,
    options: { readonly inputMintDefaulted?: boolean | undefined } = {},
  ): Promise<SolanaGuardResponse> {
    const inputMintDefaulted =
      options.inputMintDefaulted ?? rawRequest.inputMint === undefined;
    const request = SolanaGuardRequestSchema.parse(rawRequest);
    const pair = requireEligibleTradePair(request.inputMint, request.mint);
    const effectiveMode: 'live' | 'replay' =
      request.mode === 'replay' || this.config.coingeckoMode === 'replay'
        ? 'replay'
        : 'live';

    const cacheKey = `guard:solana:${effectiveMode}:${request.mint}:${request.inputMint}:${request.amountAtomic}:${request.maxSlippageBps}:${request.explain}`;

    if (effectiveMode === 'replay') {
      const cached = this.guardCache.get(cacheKey);
      if (cached) {
        assertGuardResponseAllowedForInspection(pair, cached.response);
        return withInputMintDefaulted(cached.response, inputMintDefaulted);
      }
      const loaded = await this.evaluateReplaySnapshot(request, pair);
      assertGuardResponseAllowedForInspection(pair, loaded.response);
      this.guardCache.set(
        cacheKey,
        loaded,
        LIVE_GUARD_TTL_MS,
        LIVE_GUARD_SWR_MS,
      );
      return withInputMintDefaulted(loaded.response, inputMintDefaulted);
    }

    const loader = () => this.loadLiveGuardWithInvalidation(request, pair);
    this.acquireMintRef(pair.securityMint);
    try {
      const entry = await this.resolveLiveGuardEntry({
        cacheKey,
        pair,
        loader,
        forBuild: false,
      });
      assertGuardResponseAllowedForInspection(pair, entry.response);
      assertNoCriticalUpstreamDegradation(entry.response);
      return withInputMintDefaulted(entry.response, inputMintDefaulted);
    } finally {
      this.releaseMintRef(pair.securityMint);
    }
  }

  private nowMs(): number {
    return (this.config.now ?? (() => Date.now()))();
  }

  private acquireMintRef(securityMint: string): void {
    this.activeMintRefs.set(
      securityMint,
      (this.activeMintRefs.get(securityMint) ?? 0) + 1,
    );
  }

  private releaseMintRef(securityMint: string): void {
    const remaining = (this.activeMintRefs.get(securityMint) ?? 0) - 1;
    if (remaining <= 0) {
      this.activeMintRefs.delete(securityMint);
    } else {
      this.activeMintRefs.set(securityMint, remaining);
    }
    this.pruneRetiredInvalidations(this.nowMs());
  }

  private pruneRetiredInvalidations(nowMs: number): void {
    for (const [mint, record] of this.securityMintInvalidations) {
      if (nowMs > record.retireAfterMs && !this.activeMintRefs.has(mint)) {
        this.securityMintInvalidations.delete(mint);
      }
    }
    for (const [mint, record] of this.securityMintHalts) {
      if (nowMs > record.retireAfterMs && !this.activeMintRefs.has(mint)) {
        this.securityMintHalts.delete(mint);
      }
    }
  }

  private recordSecurityMintHalt(securityMint: string): number {
    const nowMs = this.nowMs();
    this.pruneRetiredInvalidations(nowMs);
    const seq = ++this.nextHaltSeq;
    this.securityMintHalts.delete(securityMint);
    this.securityMintHalts.set(securityMint, {
      seq,
      retireAfterMs: nowMs + LIVE_GUARD_MAX_LIFETIME_MS,
    });
    while (this.securityMintHalts.size > MAX_MINT_INVALIDATION_RECORDS) {
      let evictKey: string | undefined;
      for (const mint of this.securityMintHalts.keys()) {
        if (!this.activeMintRefs.has(mint)) {
          evictKey = mint;
          break;
        }
      }
      const key = evictKey ?? this.securityMintHalts.keys().next().value;
      if (key === undefined) break;
      const evicted = this.securityMintHalts.get(key);
      this.securityMintHalts.delete(key);
      if (evicted !== undefined) {
        this.globalHaltFloorSeq = Math.max(
          this.globalHaltFloorSeq,
          evicted.seq,
        );
      }
    }
    return seq;
  }

  private isEntryHaltedSinceStart(
    securityMint: string,
    entry: InternalGuardEntry,
  ): boolean {
    if (entry.haltedDuringLoad === true) {
      return true;
    }
    const record = this.securityMintHalts.get(securityMint);
    const effectiveHaltFloor = Math.max(
      this.globalHaltFloorSeq,
      record?.seq ?? 0,
    );
    return effectiveHaltFloor > 0 && (entry.haltSeq ?? 0) < effectiveHaltFloor;
  }

  private async reconfirmIssuerStatusForBuild(
    entry: InternalGuardEntry,
    pair: EligibleTradePair,
  ): Promise<boolean> {
    if (
      !entry.response.telemetry.xstockPeg.isXStock ||
      !entry.xstockSymbol ||
      entry.xstockSymbol.trim().length === 0
    ) {
      return true;
    }
    const nowMs = this.nowMs();
    const timeoutMs = Math.min(
      this.config.equityRefTimeoutMs ?? DEFAULT_EQUITY_REF_TIMEOUT_MS,
      this.config.collectorTimeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS,
    );
    const fresh = await reconfirmXStockIssuerStatus({
      xstockSymbol: entry.xstockSymbol,
      timeoutMs,
      now: this.config.now,
      nowUnixSeconds: Math.floor(nowMs / 1000),
      xstockAssetCache: this.xstockAssetCache,
      xstockStatusCache: this.xstockStatusCache,
      xstocksBreaker: this.xstocksBreaker,
    }).catch(() => null);
    if (!fresh) {
      return false;
    }
    if (fresh.confirmedHalted) {
      this.recordSecurityMintHalt(pair.securityMint);
      return false;
    }
    const ev = entry.equityEvidence;
    if (!ev) {
      return false;
    }
    const expectedSession = ev.hasAuthoritativeSession
      ? ev.issuerSession
      : null;
    const freshSession = fresh.asset?.hasAuthoritativeSession
      ? fresh.asset.marketSession
      : null;
    return (
      fresh.tradingStatus === ev.tradingStatus &&
      freshSession === expectedSession &&
      fresh.openNow === ev.issuerOpenNow
    );
  }

  private evidenceChanged(
    pair: EligibleTradePair,
    entry: InternalGuardEntry,
    nowMs: number,
  ): boolean {
    return (
      this.isEntryHaltedSinceStart(pair.securityMint, entry) ||
      !isSessionCurrent(entry, nowMs) ||
      // A disclosed stale quote cannot become current by rebuilding.
      (entry.response.telemetry.xstockPeg.referenceStatus !== 'STALE' &&
        !isDiaReferenceCurrent(entry, nowMs))
    );
  }

  private async shouldRefreshSwapBeforeReturn(params: {
    readonly pair: EligibleTradePair;
    readonly guardEntry: InternalGuardEntry;
    readonly builtAtMs: number;
    readonly finalNowMs: number;
  }): Promise<boolean> {
    if (this.evidenceChanged(params.pair, params.guardEntry, params.finalNowMs))
      return true;
    if (params.finalNowMs > params.builtAtMs) {
      return !(await this.reconfirmIssuerStatusForBuild(
        params.guardEntry,
        params.pair,
      ));
    }
    return false;
  }

  private selectInvalidationEvictionKey(): string | undefined {
    let firstIdleKey: string | undefined;
    for (const [mint, record] of this.securityMintInvalidations) {
      if (this.activeMintRefs.has(mint)) {
        continue;
      }
      if (record.minContextSlot === null) {
        return mint;
      }
      if (firstIdleKey === undefined) {
        firstIdleKey = mint;
      }
    }
    return firstIdleKey ?? this.securityMintInvalidations.keys().next().value;
  }

  private enforceInvalidationCapacity(): void {
    while (
      this.securityMintInvalidations.size > MAX_MINT_INVALIDATION_RECORDS
    ) {
      const evictKey = this.selectInvalidationEvictionKey();
      if (evictKey === undefined) {
        break;
      }
      const evicted = this.securityMintInvalidations.get(evictKey);
      this.securityMintInvalidations.delete(evictKey);
      if (evicted !== undefined) {
        this.globalInvalidationFloorSeq = Math.max(
          this.globalInvalidationFloorSeq,
          evicted.seq,
        );
      }
    }
  }

  private getMinContextSlotForSecurityMint(
    securityMint: string,
  ): number | undefined {
    return (
      this.securityMintInvalidations.get(securityMint)?.minContextSlot ??
      undefined
    );
  }

  private assertSecurityAccountFreshForMint(
    securityMint: string,
    account: ParsedSolanaMintAccount | undefined,
    minSlot: number | undefined = this.getMinContextSlotForSecurityMint(
      securityMint,
    ),
  ): void {
    if (minSlot === undefined || !account || account.degraded) {
      return;
    }
    if (account.slot === null || account.slot < minSlot) {
      throwIssuerVerificationUnavailable(
        ['SOLANA_RPC_DEGRADED', 'ISSUER_VERIFICATION_UNAVAILABLE'],
        `Solana RPC returned stale mint account context slot (${account.slot ?? 'missing'}) older than required slot ${minSlot}; retry after RPC catches up.`,
      );
    }
  }

  private invalidateSecurityMintApprovals(
    securityMint: string,
    kind: MintInvalidationKind,
    message: string,
    rejectedSlot: number | null = null,
  ): number {
    const nowMs = this.nowMs();
    this.pruneRetiredInvalidations(nowMs);
    const seq = ++this.nextInvalidationSeq;
    const previous = this.securityMintInvalidations.get(securityMint);
    const minContextSlot = maxContextSlot(
      previous?.minContextSlot,
      rejectedSlot,
    );
    this.securityMintInvalidations.delete(securityMint);
    this.securityMintInvalidations.set(securityMint, {
      seq,
      kind,
      message,
      retireAfterMs: nowMs + LIVE_GUARD_MAX_LIFETIME_MS,
      minContextSlot,
    });
    this.enforceInvalidationCapacity();
    this.inputMintMetaCache.delete(securityMint);
    return seq;
  }

  private isIdentityFailureEntry(entry: InternalGuardEntry): boolean {
    return (
      entry.response.reasonCodes.includes('ISSUER_AUTHORITY_MISMATCH') ||
      entry.response.reasonCodes.includes('UNVERIFIED_INSTRUMENT_IDENTITY')
    );
  }

  private isEntryInvalidatedForSecurityMint(
    securityMint: string,
    entry: InternalGuardEntry,
  ): boolean {
    if (entry.invalidatedDuringLoad === true) {
      return true;
    }
    const record = this.securityMintInvalidations.get(securityMint);
    const effectiveFloor = Math.max(
      this.globalInvalidationFloorSeq,
      record?.seq ?? 0,
    );
    if (effectiveFloor > 0 && (entry.evaluationSeq ?? 0) < effectiveFloor) {
      return true;
    }
    const minSlot = record?.minContextSlot ?? null;
    if (
      minSlot !== null &&
      !this.isIdentityFailureEntry(entry) &&
      (entry.securityAccountSlot === undefined ||
        entry.securityAccountSlot === null ||
        entry.securityAccountSlot < minSlot)
    ) {
      return true;
    }
    return false;
  }

  private failClosedInvalidatedEntry(
    pair: EligibleTradePair,
    auditHash: string,
    forBuild: boolean,
  ): never {
    const record = this.securityMintInvalidations.get(pair.securityMint);
    if (record?.kind === 'UNSUPPORTED_INSTRUMENT') {
      throwUnsupportedInstrument(pair, record.message);
    }
    if (
      forBuild &&
      (record?.kind === 'ISSUER_AUTHORITY_MISMATCH' ||
        record?.kind === 'UNVERIFIED_INSTRUMENT_IDENTITY')
    ) {
      throw new PolicyGateBlockedError({
        message: record.message,
        verdict: 'BLOCK_RISK',
        reasonCodes: [record.kind],
        auditHash,
        requiresCautionAck: false,
      });
    }
    throwIssuerVerificationUnavailable(
      ['ISSUER_VERIFICATION_UNAVAILABLE'],
      record?.message ??
        'Issuer identity verification was superseded by a newer rejection; retry after verification stabilizes.',
    );
  }

  private liveGuardCacheOptions(securityMint: string) {
    return {
      ttlMs: LIVE_GUARD_TTL_MS,
      swrMs: LIVE_GUARD_SWR_MS,
      shouldCache: (entry: InternalGuardEntry): boolean =>
        shouldCacheLiveGuardEntry(entry) &&
        !this.isEntryInvalidatedForSecurityMint(securityMint, entry) &&
        !this.isEntryHaltedSinceStart(securityMint, entry),
    };
  }

  private async resolveLiveGuardEntry(params: {
    readonly cacheKey: string;
    readonly pair: EligibleTradePair;
    readonly loader: (options?: {
      readonly bypassEquityCaches?: boolean | undefined;
    }) => Promise<InternalGuardEntry>;
    readonly forBuild: boolean;
    readonly reconfirmStatus?: boolean | undefined;
    readonly forceFresh?: boolean | undefined;
  }): Promise<InternalGuardEntry> {
    const loadOptions = this.liveGuardCacheOptions(params.pair.securityMint);
    if (params.forBuild && params.forceFresh) {
      this.guardCache.delete(params.cacheKey);
    }
    const initialLoader = () =>
      params.forBuild && params.forceFresh
        ? params.loader({ bypassEquityCaches: true })
        : params.loader();
    let result = await this.guardCache.getOrLoad(
      params.cacheKey,
      initialLoader,
      loadOptions,
    );
    if (result.status === 'MISS' && this.isIdentityFailureEntry(result.value)) {
      return result.value;
    }
    const skipFreshStatusCheck =
      result.value.response.verdict === 'BLOCK_RISK' ||
      result.value.response.verdict === 'NO_POOL' ||
      this.isIdentityFailureEntry(result.value);
    const evidenceExpiredOrHalted =
      result.status !== 'MISS' &&
      !skipFreshStatusCheck &&
      (!isGuardEntryEvidenceCurrentForBuild(result.value, this.nowMs()) ||
        this.isEntryHaltedSinceStart(params.pair.securityMint, result.value));
    const staleOrUnconfirmedForBuild =
      params.forBuild &&
      result.status !== 'MISS' &&
      (result.status === 'HIT_STALE' ||
        (!skipFreshStatusCheck &&
          params.reconfirmStatus === true &&
          !(await this.reconfirmIssuerStatusForBuild(
            result.value,
            params.pair,
          ))));
    const needsRefresh =
      evidenceExpiredOrHalted ||
      staleOrUnconfirmedForBuild ||
      this.isEntryInvalidatedForSecurityMint(
        params.pair.securityMint,
        result.value,
      );
    if (!needsRefresh) {
      return result.value;
    }

    // Deleting the stale or invalidated entry lets getOrLoad join any in-flight
    // refresh started by triggerBackgroundRefresh without duplicate calls.
    this.guardCache.delete(params.cacheKey);
    result = await this.guardCache.getOrLoad(
      params.cacheKey,
      () =>
        params.forBuild || evidenceExpiredOrHalted
          ? params.loader({ bypassEquityCaches: true })
          : params.loader(),
      loadOptions,
    );
    if (result.status === 'MISS' && this.isIdentityFailureEntry(result.value)) {
      return result.value;
    }
    if (
      (params.forBuild || evidenceExpiredOrHalted) &&
      result.value.response.verdict === 'EXECUTE' &&
      (!isGuardEntryEvidenceCurrentForBuild(result.value, this.nowMs()) ||
        (params.forBuild &&
          params.reconfirmStatus === true &&
          !(await this.reconfirmIssuerStatusForBuild(
            result.value,
            params.pair,
          ))))
    ) {
      this.guardCache.delete(params.cacheKey);
      const direct = await params.loader({ bypassEquityCaches: true });
      if (loadOptions.shouldCache(direct)) {
        this.guardCache.set(
          params.cacheKey,
          direct,
          loadOptions.ttlMs,
          loadOptions.swrMs,
        );
      }
      result = { value: direct, status: 'MISS' };
      if (this.isIdentityFailureEntry(result.value)) {
        return result.value;
      }
    }
    if (
      (params.forBuild && result.status === 'HIT_STALE') ||
      this.isEntryInvalidatedForSecurityMint(
        params.pair.securityMint,
        result.value,
      )
    ) {
      this.guardCache.delete(params.cacheKey);
      this.failClosedInvalidatedEntry(
        params.pair,
        result.value.response.auditHash,
        params.forBuild,
      );
    }
    if (
      params.forBuild &&
      this.isEntryHaltedSinceStart(params.pair.securityMint, result.value)
    ) {
      this.guardCache.delete(params.cacheKey);
      throw new PolicyGateBlockedError({
        message:
          'Safe-Route swap blocked: xStocks issuer reported a trading halt during verification.',
        verdict: 'WAIT_STALE_NAV',
        reasonCodes: ['EQUITY_MARKET_CLOSED'],
        auditHash: result.value.response.auditHash,
        requiresCautionAck: false,
      });
    }
    return result.value;
  }

  private async loadLiveGuardWithInvalidation(
    request: SolanaGuardRequest,
    pair: EligibleTradePair,
    options: { readonly bypassEquityCaches?: boolean | undefined } = {},
  ): Promise<InternalGuardEntry> {
    const startedSeq = this.nextInvalidationSeq;
    const startedHaltSeq = this.nextHaltSeq;
    this.acquireMintRef(pair.securityMint);
    try {
      const entry = await this.evaluateLiveGuard(request, pair, options);
      const identityReason: MintInvalidationKind | null =
        entry.response.reasonCodes.includes('ISSUER_AUTHORITY_MISMATCH')
          ? 'ISSUER_AUTHORITY_MISMATCH'
          : entry.response.reasonCodes.includes(
                'UNVERIFIED_INSTRUMENT_IDENTITY',
              )
            ? 'UNVERIFIED_INSTRUMENT_IDENTITY'
            : null;
      let entrySeq = startedSeq;
      if (identityReason !== null) {
        const message =
          identityReason === 'ISSUER_AUTHORITY_MISMATCH'
            ? 'Tokenized stock/ETF authority configuration does not match Backed xStocks on the latest account read.'
            : 'Tokenized stock/ETF identity could not be verified against Backed xStocks on the latest account read.';
        entrySeq = this.invalidateSecurityMintApprovals(
          pair.securityMint,
          identityReason,
          message,
          entry.securityAccountSlot ?? null,
        );
      }
      const isHalted = isConfirmedHaltedGuard(
        entry.response,
        entry.equityEvidence,
      );
      const entryHaltSeq = isHalted
        ? this.recordSecurityMintHalt(pair.securityMint)
        : startedHaltSeq;
      const candidate: InternalGuardEntry = {
        ...entry,
        evaluationSeq: entrySeq,
        haltSeq: entryHaltSeq,
      };
      const invalidatedDuringLoad =
        identityReason === null &&
        this.isEntryInvalidatedForSecurityMint(pair.securityMint, candidate);
      const haltedDuringLoad =
        !isHalted && this.isEntryHaltedSinceStart(pair.securityMint, candidate);
      return {
        ...candidate,
        ...(invalidatedDuringLoad ? { invalidatedDuringLoad: true } : {}),
        ...(haltedDuringLoad ? { haltedDuringLoad: true } : {}),
      };
    } catch (error) {
      if (error instanceof UnsupportedInstrumentError) {
        this.invalidateSecurityMintApprovals(
          pair.securityMint,
          'UNSUPPORTED_INSTRUMENT',
          error.message,
        );
      }
      throw error;
    } finally {
      this.releaseMintRef(pair.securityMint);
    }
  }

  private assertBuildEntryNotInvalidated(
    effectiveMode: 'live' | 'replay',
    pair: EligibleTradePair,
    guardEntry: InternalGuardEntry,
  ): void {
    if (
      effectiveMode === 'live' &&
      this.isEntryInvalidatedForSecurityMint(pair.securityMint, guardEntry)
    ) {
      this.failClosedInvalidatedEntry(
        pair,
        guardEntry.response.auditHash,
        true,
      );
    }
  }

  private assertSellAccountRolesValid(
    request: SafeRouteBuildRequest,
    auditHash: string,
    account: ParsedSolanaMintAccount | undefined,
  ): void {
    if (!account || account.degraded) {
      const message =
        'Solana RPC mint account telemetry is temporarily unavailable; held token issuer identity cannot be verified.';
      this.invalidateSecurityMintApprovals(
        request.inputMint,
        'ISSUER_VERIFICATION_UNAVAILABLE',
        message,
        account?.slot ?? null,
      );
      throwIssuerVerificationUnavailable(
        ['SOLANA_RPC_DEGRADED', 'ISSUER_VERIFICATION_UNAVAILABLE'],
        message,
      );
    }
    const issuer = REGULATED_RWA_ISSUERS[XSTOCKS_ISSUER_ID];
    if (!issuer || !verifyIssuerRoles(issuer, account, false)) {
      const message =
        'Held tokenized stock/ETF authority configuration does not match Backed xStocks on the latest account read.';
      this.invalidateSecurityMintApprovals(
        request.inputMint,
        'ISSUER_AUTHORITY_MISMATCH',
        message,
        account.slot,
      );
      throw new PolicyGateBlockedError({
        message,
        verdict: 'BLOCK_RISK',
        reasonCodes: ['ISSUER_AUTHORITY_MISMATCH'],
        auditHash,
        requiresCautionAck: false,
      });
    }
    this.assertSecurityAccountFreshForMint(request.inputMint, account);
  }

  async buildSafeRouteSwap(
    rawRequest: SafeRouteBuildRequestInput,
    options: {
      readonly mode?: 'live' | 'replay' | undefined;
    } = {},
  ): Promise<SafeRouteBuildResponse> {
    const request: SafeRouteBuildRequest =
      SafeRouteBuildRequestSchema.parse(rawRequest);
    const effectiveMode =
      options.mode === 'replay' || this.config.coingeckoMode === 'replay'
        ? 'replay'
        : 'live';
    if (request.mode !== 'memo_only' && effectiveMode === 'replay') {
      throw new ReplaySwapBlockedError();
    }
    const pair = requireEligibleTradePair(request.inputMint, request.mint);
    if (effectiveMode === 'live') {
      this.acquireMintRef(pair.securityMint);
    }
    try {
      return await this.executeSafeRouteBuild(request, pair, effectiveMode, 0);
    } finally {
      if (effectiveMode === 'live') {
        this.releaseMintRef(pair.securityMint);
      }
    }
  }

  private async executeSafeRouteBuild(
    request: SafeRouteBuildRequest,
    pair: EligibleTradePair,
    effectiveMode: 'live' | 'replay',
    attempt: number,
  ): Promise<SafeRouteBuildResponse> {
    const cacheKey = `guard:solana:${effectiveMode}:${request.mint}:${request.inputMint}:${request.amountAtomic}:${request.slippageBps}:false`;
    const guardEntry = await this.resolveGuardEntryForBuild(
      request,
      pair,
      effectiveMode,
      { forceFresh: attempt > 0 },
    );
    const guard = guardEntry.response;

    this.assertBuildPolicyGate(pair, request, guardEntry);

    const rpcOptions: SolanaRpcOptions = {
      rpcUrl: this.config.solanaRpcUrl,
      fallbackRpcUrl: this.config.solanaRpcFallbackUrl,
      timeoutMs: this.config.collectorTimeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS,
      ...(this.config.now !== undefined ? { now: this.config.now } : {}),
    };
    const inputMintMeta = await this.resolveInputMintMetaForBuild(
      pair,
      request,
      guardEntry,
      effectiveMode,
      rpcOptions,
    );
    const nowFn = this.config.now ?? (() => Date.now());
    const builtAtMs = nowFn();
    const expiresAtMs = builtAtMs + SAFE_ROUTE_TX_VALID_FOR_SECONDS * 1_000;
    const expiresAt = new Date(expiresAtMs).toISOString();

    if (request.mode === 'memo_only') {
      const blockhashInfo = await getLatestBlockhash(rpcOptions);
      let assembled: AssembledUnsignedTransaction;
      if (request.transactionVersion === 1) {
        const memoText = formatMemoReceipt(
          guard.verdict,
          guard.auditHash,
          blockhashInfo.slot,
        );
        const sizingAssembled = assembleV1MemoOnlyTransaction({
          takerPublicKey: request.takerPublicKey,
          blockhash: blockhashInfo.blockhash,
          lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
          memoText,
          computeUnitLimit: V1_MAX_COMPUTE_UNIT_LIMIT,
        });
        const unitsConsumed = await this.simulateOrThrow({
          unsignedTransactionBase64: sizingAssembled.unsignedTransactionBase64,
          pass: 'initial',
          lifetime: blockhashInfo,
          guard,
          transactionVersion: 1,
          rpcOptions,
        });
        assembled = assembleV1MemoOnlyTransaction({
          takerPublicKey: request.takerPublicKey,
          blockhash: blockhashInfo.blockhash,
          lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
          memoText,
          computeUnitLimit: computeV1ComputeUnitLimit(unitsConsumed),
        });
        await this.simulateOrThrow({
          unsignedTransactionBase64: assembled.unsignedTransactionBase64,
          pass: 'final',
          lifetime: blockhashInfo,
          guard,
          transactionVersion: 1,
          rpcOptions,
        });
      } else {
        assembled = assembleMemoOnlyTransaction({
          takerPublicKey: request.takerPublicKey,
          blockhash: blockhashInfo.blockhash,
          lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
          verdict: guard.verdict,
          auditHash: guard.auditHash,
          slot: blockhashInfo.slot,
        });
        if (effectiveMode === 'live') {
          await this.simulateOrThrow({
            unsignedTransactionBase64: assembled.unsignedTransactionBase64,
            pass: 'final',
            guard,
            transactionVersion: 0,
            rpcOptions,
          });
        }
      }
      const validForSeconds = computeValidForSeconds(expiresAtMs, nowFn());

      this.assertBuildEntryNotInvalidated(effectiveMode, pair, guardEntry);
      return SafeRouteBuildResponseSchema.parse({
        unsignedTransactionBase64: assembled.unsignedTransactionBase64,
        transactionVersion: request.transactionVersion,
        lastValidBlockHeight: assembled.lastValidBlockHeight,
        auditHash: guard.auditHash,
        memoText: assembled.memoText,
        protocolFeeBps: 0,
        feeAccountUsed: null,
        inputMint: request.inputMint,
        inputMintSymbol: inputMintMeta.symbol,
        inputMintDecimals: inputMintMeta.decimals,
        inputMintDefaulted: false,
        simulationSummary: {
          inAmountAtomic: request.amountAtomic,
          outAmountAtomic: '0',
          minOutAmountAtomic: '0',
          priceImpactBps: null,
          router: 'CarapaceMemoV2',
        },
        expiresAt,
        validForSeconds,
        signingGuidance: formatSwapSigningGuidance(validForSeconds),
      });
    }

    const tier: SafeRouteTier =
      PINNED_SETTLEMENT_MINTS.has(request.mint) ||
      guard.telemetry.xstockPeg.isXStock
        ? 'CORE'
        : guard.telemetry.market.gtVerified &&
            (parseDecimalToFixed1e8(guard.telemetry.market.liquidityUsd) ??
              0n) >=
              500_000n * SCALE_1E8
          ? 'CORE'
          : 'LONGTAIL';

    const feeConfig = await this.resolveVerifiedFeeConfig(request.inputMint);
    const maxAllowedSlippageBps = equitySlippageCap(guard);
    const outputMintMeta = await this.resolveOutputMintMetadata(
      request.mint,
      guard.telemetry.tokenProgram,
      guard.telemetry.token2022Extensions,
      rpcOptions,
    );

    const baseBuildParams = {
      inputMint: request.inputMint,
      outputMint: request.mint,
      amountAtomic: request.amountAtomic,
      takerPublicKey: request.takerPublicKey,
      slippageBps: request.slippageBps,
      maxAllowedSlippageBps,
      tier,
      feeConfig,
      transactionVersion: request.transactionVersion,
      includeMemoReceipt: request.includeMemoReceipt,
      apiKey: this.config.jupiterApiKey,
      timeoutMs: this.config.collectorTimeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS,
    };

    const buildPayload = await fetchJupiterBuildPayload(baseBuildParams);
    const checkFunding = async (assembled: AssembledUnsignedTransaction) => {
      const check = await this.buildSwapPreflight({
        request,
        inputMintMeta,
        outputMintMeta,
        assembled,
        rpcOptions,
      });
      assertSwapFunding({
        preflight: check,
        guard,
        inputMint: request.inputMint,
        inputMintMeta,
      });
      return check;
    };
    const validatePayload = (payload: JupiterBuildPayload) =>
      this.validateSelectedBuildPayload({
        request,
        pair,
        guardEntry,
        payload,
      });
    let activeBuildPayload = buildPayload;
    let activeAssembled: AssembledUnsignedTransaction;
    let preflight: Awaited<ReturnType<typeof checkFunding>>;
    let lifetimeCommitment: 'jupiter' | 'confirmed' | 'finalized';
    let minOutAmountAtomic: string;
    let equityPriceChecked: boolean;
    if (request.transactionVersion === 1) {
      const built = await this.buildV1Swap({
        checkFunding,
        validatePayload,
        request,
        guard,
        fallbackSlot: guardEntry.slot,
        outputTokenProgram: outputMintMeta.tokenProgram,
        buildPayload,
        rpcOptions,
      });
      activeAssembled = built.assembled;
      preflight = built.preflight;
      lifetimeCommitment = built.lifetimeCommitment;
      minOutAmountAtomic = built.minOutAmountAtomic;
      equityPriceChecked = built.equityPriceChecked;
    } else {
      const built = await this.buildV0Swap({
        checkFunding,
        validatePayload,
        request,
        guard,
        fallbackSlot: guardEntry.slot,
        outputTokenProgram: outputMintMeta.tokenProgram,
        baseBuildParams,
        initialBuildPayload: buildPayload,
        rpcOptions,
      });
      activeBuildPayload = built.buildPayload;
      activeAssembled = built.assembled;
      preflight = built.preflight;
      lifetimeCommitment = built.lifetimeCommitment;
      minOutAmountAtomic = built.minOutAmountAtomic;
      equityPriceChecked = built.equityPriceChecked;
    }

    this.assertBuildEntryNotInvalidated(effectiveMode, pair, guardEntry);
    const refresh =
      effectiveMode === 'live' &&
      (await this.shouldRefreshSwapBeforeReturn({
        pair,
        guardEntry,
        builtAtMs,
        finalNowMs: nowFn(),
      }));
    // Issuer reconfirmation can outlive the quote or an earlier mint approval.
    this.assertBuildEntryNotInvalidated(effectiveMode, pair, guardEntry);
    if (
      refresh ||
      (effectiveMode === 'live' &&
        this.evidenceChanged(pair, guardEntry, nowFn()))
    ) {
      this.guardCache.delete(cacheKey);
      if (attempt === 0) {
        return this.executeSafeRouteBuild(
          {
            ...request,
            // An automatic rebuild must retain the original fill protections.
            requireFreshReference:
              request.requireFreshReference ||
              guard.telemetry.xstockPeg.referenceStatus === 'FRESH',
          },
          pair,
          effectiveMode,
          attempt + 1,
        );
      }
      if (this.isEntryHaltedSinceStart(pair.securityMint, guardEntry)) {
        throw new PolicyGateBlockedError({
          message:
            'Safe-Route swap blocked: xStocks issuer reported a trading halt during transaction assembly.',
          verdict: 'WAIT_STALE_NAV',
          reasonCodes: ['EQUITY_MARKET_CLOSED'],
          auditHash: guard.auditHash,
          requiresCautionAck: false,
        });
      }
      throwIssuerVerificationUnavailable(
        ['ISSUER_VERIFICATION_UNAVAILABLE'],
        'Equity reference or issuer trading status changed during transaction assembly; retry the swap build.',
      );
    }

    const finalExpiresAtMs =
      lifetimeCommitment === 'finalized'
        ? builtAtMs + SAFE_ROUTE_FINALIZED_TX_VALID_FOR_SECONDS * 1_000
        : expiresAtMs;
    const finalExpiresAt =
      lifetimeCommitment === 'finalized'
        ? new Date(finalExpiresAtMs).toISOString()
        : expiresAt;
    const validForSeconds = computeValidForSeconds(finalExpiresAtMs, nowFn());

    return SafeRouteBuildResponseSchema.parse({
      unsignedTransactionBase64: activeAssembled.unsignedTransactionBase64,
      transactionVersion: request.transactionVersion,
      lastValidBlockHeight: activeAssembled.lastValidBlockHeight,
      auditHash: guard.auditHash,
      memoText: activeAssembled.memoText,
      protocolFeeBps: activeBuildPayload.feeResolution.protocolFeeBps,
      feeAccountUsed: activeBuildPayload.feeResolution.feeAccount,
      inputMint: request.inputMint,
      inputMintSymbol: inputMintMeta.symbol,
      inputMintDecimals: inputMintMeta.decimals,
      inputMintDefaulted: false,
      simulationSummary: {
        inAmountAtomic: activeBuildPayload.inAmount,
        outAmountAtomic: activeBuildPayload.outAmount,
        minOutAmountAtomic,
        priceImpactBps: activeBuildPayload.priceImpactBps,
        router: activeBuildPayload.router,
        effectiveSlippageBps: activeBuildPayload.effectiveSlippageBps,
      },
      ...buildEquityPriceCheckFields(
        guard,
        equityPriceChecked,
        activeBuildPayload.effectiveSlippageBps,
      ),
      expiresAt: finalExpiresAt,
      validForSeconds,
      signingGuidance: formatSwapSigningGuidance(validForSeconds),
      preflight,
    });
  }

  private blockhashProbe(
    lifetime: JupiterBuildPayload['blockhashWithMetadata'],
    base64: string,
    pass: SimulationPass,
  ) {
    return async (
      probe: (hash: string) => Promise<boolean | null>,
      endpoint: 'primary' | 'fallback',
      replaceRecentBlockhash: boolean,
    ) => {
      const raw = lifetime.blockhash;
      const normalized = normalizeJupiterBlockhash(raw);
      const serialized = readV1LifetimeToken(base64);
      const valid = await probe(normalized);
      console.info('v1_simulation', {
        pass,
        endpoint,
        replaceRecentBlockhash,
        commitment: 'confirmed',
        representation: typeof raw === 'string' ? 'base58' : 'bytes',
        byteLength: typeof raw === 'string' ? undefined : raw.length,
        normalized,
        serialized,
        matches: normalized === serialized,
        lastValidBlockHeight: lifetime.lastValidBlockHeight,
        valid,
      });
    };
  }

  private async simulateOrThrow(params: {
    readonly unsignedTransactionBase64: string;
    readonly pass: SimulationPass;
    readonly retryWithoutReplacement?: boolean;
    readonly attemptedComputeUnitLimit?: number | undefined;
    readonly lifetime?: JupiterBuildPayload['blockhashWithMetadata'];
    readonly guard: SolanaGuardResponse;
    readonly transactionVersion: SolanaTransactionVersion;
    readonly rpcOptions: SolanaRpcOptions;
  }): Promise<bigint | null> {
    const beforeAttempt =
      this.config.v1SimulationDiagnostics && params.lifetime
        ? this.blockhashProbe(
            params.lifetime,
            params.unsignedTransactionBase64,
            params.pass,
          )
        : undefined;
    const simulate = (replaceRecentBlockhash: boolean) =>
      simulateUnsignedTransaction({
        unsignedTransactionBase64: params.unsignedTransactionBase64,
        replaceRecentBlockhash,
        beforeAttempt,
        rpcOptions: params.rpcOptions,
      });
    let sim = await simulate(params.pass === 'initial');
    // Isolate RPC replacement failures without changing the message or accepting an unsimulated build.
    if (
      params.pass === 'initial' &&
      params.retryWithoutReplacement &&
      !sim.transportFailed &&
      sim.err === 'BlockhashNotFound'
    ) {
      sim = await simulate(false);
    }
    if (sim.transportFailed) {
      throw new Error('SOLANA_RPC_SIMULATION_UNAVAILABLE');
    }
    if (!sim.ok) {
      const failure = sim.logs.find((line) =>
        /^Program [1-9A-HJ-NP-Za-km-z]{32,44} failed:/.test(line),
      );
      const program = failure?.split(' ')[1];
      const rpcUrl = params.rpcOptions.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
      const rawErr = sanitizeSimulationRawError(sim.err, rpcUrl);
      throw new PreSignSimulationFailedError({
        blockhashNotFound: sim.err === 'BlockhashNotFound',
        computeBudgetExceeded: isComputeBudgetExceeded(
          sim.err,
          sim.logs,
          sim.unitsConsumed,
          params.attemptedComputeUnitLimit,
        ),
        pass: params.pass,
        message:
          sim.reason !== null
            ? broadcastRejectSummary(sim.reason)
            : `Pre-sign simulation failed (${sim.detail ?? 'unknown error'}).`,
        verdict: params.guard.verdict,
        auditHash: params.guard.auditHash,
        transactionVersion: params.transactionVersion,
        reason: sim.reason,
        detail: program
          ? `Program ${program} · ${sim.detail ?? 'simulation failed'}`.slice(
              0,
              320,
            )
          : sim.detail,
        rpcHost: sim.rpcHost,
        rawErr,
      });
    }
    return sim.unitsConsumed;
  }

  private safeNormalizeBlockhash(
    raw: JupiterBuildPayload['blockhashWithMetadata']['blockhash'],
  ): string | null {
    try {
      return normalizeJupiterBlockhash(raw);
    } catch {
      return null;
    }
  }

  private logPreSignSimulationFailure(
    error: PreSignSimulationFailedError,
    initialBlockhash: string | null,
    refreshedAttempts: readonly {
      readonly commitment: 'confirmed' | 'finalized';
      readonly blockhash: string;
      readonly lastValidBlockHeight: number;
    }[],
  ): void {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'swap_pre_sign_simulation_failed',
        transactionVersion: error.transactionVersion,
        pass: error.pass,
        statusCode: error.statusCode,
        verdict: error.verdict,
        auditHash: error.auditHash,
        rpcHost: error.rpcHost,
        blockhashNotFound: error.blockhashNotFound,
        blockhashRefreshed: error.blockhashRefreshed,
        blockhashRefreshAttempts: error.blockhashRefreshAttempts,
        initialBlockhash,
        refreshedBlockhash: refreshedAttempts.at(-1)?.blockhash ?? null,
        refreshedAttempts,
        rawSimulationError: error.rawErr,
        detail: error.detail,
        reason: error.reason,
      }),
    );
  }

  private async runBlockhashRefreshEscalation<T>(params: {
    readonly rpcOptions: SolanaRpcOptions;
    readonly initialError: PreSignSimulationFailedError;
    readonly initialBlockhash: string | null;
    readonly retryWithLifetime: (
      lifetime: JupiterBuildPayload['blockhashWithMetadata'],
    ) => Promise<T>;
  }): Promise<{
    readonly value: T;
    readonly lifetimeCommitment: 'confirmed' | 'finalized';
  }> {
    const commitments = ['confirmed', 'finalized'] as const;
    let lastError = params.initialError;
    const refreshedAttempts: Array<{
      readonly commitment: 'confirmed' | 'finalized';
      readonly blockhash: string;
      readonly lastValidBlockHeight: number;
    }> = [];

    for (const commitment of commitments) {
      // Refresh the hash and expiry together. Each retry validates the exact rebuilt bytes.
      const fresh = await getLatestBlockhash(params.rpcOptions, commitment);
      refreshedAttempts.push({
        commitment,
        blockhash: fresh.blockhash,
        lastValidBlockHeight: fresh.lastValidBlockHeight,
      });
      if (
        commitment === 'confirmed' &&
        params.initialBlockhash !== null &&
        fresh.blockhash === params.initialBlockhash
      ) {
        continue;
      }
      try {
        const value = await params.retryWithLifetime(fresh);
        return { value, lifetimeCommitment: commitment };
      } catch (error) {
        if (!(error instanceof PreSignSimulationFailedError)) {
          throw error;
        }
        if (error.blockhashNotFound) {
          lastError = error;
          continue;
        }
        const enriched = new PreSignSimulationFailedError({
          blockhashNotFound: false,
          computeBudgetExceeded: error.computeBudgetExceeded,
          blockhashRefreshed: true,
          blockhashRefreshAttempts: refreshedAttempts.length,
          retryable: false,
          pass: error.pass,
          message: error.message,
          verdict: error.verdict,
          auditHash: error.auditHash,
          transactionVersion: error.transactionVersion,
          reason: error.reason,
          detail: error.detail,
          rpcHost: error.rpcHost,
          rawErr: error.rawErr,
        });
        this.logPreSignSimulationFailure(
          enriched,
          params.initialBlockhash,
          refreshedAttempts,
        );
        throw enriched;
      }
    }

    const exhausted = new PreSignSimulationFailedError({
      blockhashNotFound: true,
      blockhashRefreshed: true,
      blockhashRefreshAttempts: refreshedAttempts.length,
      retryable: true,
      retryAfterSeconds: GUARD_UPSTREAM_RETRY_AFTER_SECONDS,
      pass: lastError.pass,
      message: `Pre-sign simulation could not verify a fresh Solana blockhash after refreshing from RPC. Retry in ${GUARD_UPSTREAM_RETRY_AFTER_SECONDS}s.`,
      verdict: lastError.verdict,
      auditHash: lastError.auditHash,
      transactionVersion: lastError.transactionVersion,
      reason: lastError.reason,
      detail: lastError.detail,
      rpcHost: lastError.rpcHost,
      rawErr: lastError.rawErr,
    });
    this.logPreSignSimulationFailure(
      exhausted,
      params.initialBlockhash,
      refreshedAttempts,
    );
    throw exhausted;
  }

  private async retryWithFreshBlockhash<T>(params: {
    readonly rpcOptions: SolanaRpcOptions;
    readonly initialLifetime: JupiterBuildPayload['blockhashWithMetadata'];
    readonly attempt: () => Promise<T>;
    readonly retryWithLifetime: (
      lifetime: JupiterBuildPayload['blockhashWithMetadata'],
    ) => Promise<T>;
  }): Promise<{
    readonly value: T;
    readonly lifetimeCommitment: 'jupiter' | 'confirmed' | 'finalized';
  }> {
    const initialBlockhash = this.safeNormalizeBlockhash(
      params.initialLifetime.blockhash,
    );
    try {
      const value = await params.attempt();
      return { value, lifetimeCommitment: 'jupiter' };
    } catch (error) {
      if (!(error instanceof PreSignSimulationFailedError)) {
        throw error;
      }
      if (!error.blockhashNotFound) {
        this.logPreSignSimulationFailure(error, initialBlockhash, []);
        throw error;
      }
      return this.runBlockhashRefreshEscalation({
        rpcOptions: params.rpcOptions,
        initialError: error,
        initialBlockhash,
        retryWithLifetime: params.retryWithLifetime,
      });
    }
  }

  private async buildV0Swap(params: {
    readonly checkFunding: (
      assembled: AssembledUnsignedTransaction,
    ) => Promise<ReturnType<typeof evaluateWalletSolPreflight>>;
    readonly validatePayload: (
      payload: JupiterBuildPayload,
    ) => ValidatedSwapBuildPayload;
    readonly request: SafeRouteBuildRequest;
    readonly guard: SolanaGuardResponse;
    readonly fallbackSlot: number;
    readonly outputTokenProgram: TokenProgramLabel;
    readonly baseBuildParams: Parameters<typeof fetchJupiterBuildPayload>[0];
    readonly initialBuildPayload: JupiterBuildPayload;
    readonly rpcOptions: SolanaRpcOptions;
  }) {
    const {
      activeBuildPayload,
      activeAssembled,
      minOutAmountAtomic,
      equityPriceChecked,
    } = await this.assembleSwapWithRetry({
      request: params.request,
      guard: params.guard,
      fallbackSlot: params.fallbackSlot,
      outputTokenProgram: params.outputTokenProgram,
      baseBuildParams: params.baseBuildParams,
      initialBuildPayload: params.initialBuildPayload,
      validatePayload: params.validatePayload,
    });
    const finalize = async (assembled: AssembledUnsignedTransaction) => {
      const preflight = await params.checkFunding(assembled);
      await this.simulateOrThrow({
        unsignedTransactionBase64: assembled.unsignedTransactionBase64,
        pass: 'final',
        guard: params.guard,
        transactionVersion: 0,
        rpcOptions: params.rpcOptions,
      });
      return {
        buildPayload: activeBuildPayload,
        assembled,
        preflight,
        minOutAmountAtomic,
        equityPriceChecked,
      };
    };

    const retried = await this.retryWithFreshBlockhash({
      rpcOptions: params.rpcOptions,
      initialLifetime: activeBuildPayload.blockhashWithMetadata,
      attempt: () => finalize(activeAssembled),
      retryWithLifetime: (lifetime) =>
        finalize(
          this.tryAssembleSwap({
            request: params.request,
            guard: params.guard,
            fallbackSlot: params.fallbackSlot,
            outputTokenProgram: params.outputTokenProgram,
            buildPayload: {
              ...activeBuildPayload,
              blockhashWithMetadata: lifetime,
            },
          }),
        ),
    });
    return {
      ...retried.value,
      lifetimeCommitment: retried.lifetimeCommitment,
    };
  }

  private async buildV1Swap(params: {
    readonly checkFunding: (
      assembled: AssembledUnsignedTransaction,
    ) => Promise<ReturnType<typeof evaluateWalletSolPreflight>>;
    readonly validatePayload: (
      payload: JupiterBuildPayload,
    ) => ValidatedSwapBuildPayload;
    readonly request: SafeRouteBuildRequest;
    readonly guard: SolanaGuardResponse;
    readonly fallbackSlot: number;
    readonly outputTokenProgram: TokenProgramLabel;
    readonly buildPayload: JupiterBuildPayload;
    readonly rpcOptions: SolanaRpcOptions;
  }) {
    const { minOutAmountAtomic, equityPriceChecked } = params.validatePayload(
      params.buildPayload,
    );
    const slot = params.buildPayload.slot ?? params.fallbackSlot;
    const candidateMemo = params.request.includeMemoReceipt
      ? formatMemoReceipt(params.guard.verdict, params.guard.auditHash, slot)
      : null;

    const sizingAssembled = assembleV1SwapWithMemoTransaction({
      takerPublicKey: params.request.takerPublicKey,
      buildPayload: params.buildPayload,
      memoText: candidateMemo,
      outputMint: params.request.mint,
      outputTokenProgram: params.outputTokenProgram,
      config: {
        computeUnitLimit: V1_MAX_COMPUTE_UNIT_LIMIT,
        priorityFeeLamports: 0n,
      },
    });
    await params.checkFunding(sizingAssembled);
    const initialBlockhash = this.safeNormalizeBlockhash(
      params.buildPayload.blockhashWithMetadata.blockhash,
    );
    let unitsConsumed: bigint | null;
    try {
      unitsConsumed = await this.simulateOrThrow({
        unsignedTransactionBase64: sizingAssembled.unsignedTransactionBase64,
        pass: 'initial',
        retryWithoutReplacement: true,
        attemptedComputeUnitLimit: V1_MAX_COMPUTE_UNIT_LIMIT,
        lifetime: params.buildPayload.blockhashWithMetadata,
        guard: params.guard,
        transactionVersion: 1,
        rpcOptions: params.rpcOptions,
      });
    } catch (error) {
      if (error instanceof PreSignSimulationFailedError) {
        this.logPreSignSimulationFailure(error, initialBlockhash, []);
      }
      throw error;
    }

    const computeUnitLimit = computeV1ComputeUnitLimit(
      unitsConsumed,
      params.buildPayload.computeBudgetInstructions,
    );
    const maxComputeUnitPriceMicroLamports =
      this.config.maxComputeUnitPriceMicroLamports ??
      DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS;
    let activeComputeUnitLimit = computeUnitLimit;
    let computeBudgetRetryUsed = false;
    const computePriorityFeeLamports = (unitLimit: number) =>
      computeV1PriorityFeeLamports(
        params.buildPayload.computeUnitPriceMicroLamports,
        unitLimit,
        maxComputeUnitPriceMicroLamports,
      );
    const finalize = async (
      lifetime: JupiterBuildPayload['blockhashWithMetadata'],
    ) => {
      const priorityFeeLamports = computePriorityFeeLamports(
        activeComputeUnitLimit,
      );
      const assembled = assembleV1SwapWithMemoTransaction({
        takerPublicKey: params.request.takerPublicKey,
        buildPayload: {
          ...params.buildPayload,
          blockhashWithMetadata: lifetime,
        },
        memoText: candidateMemo,
        outputMint: params.request.mint,
        outputTokenProgram: params.outputTokenProgram,
        config: {
          computeUnitLimit: activeComputeUnitLimit,
          priorityFeeLamports,
        },
      });
      const preflight = await params.checkFunding(assembled);
      await this.simulateOrThrow({
        unsignedTransactionBase64: assembled.unsignedTransactionBase64,
        pass: 'final',
        lifetime,
        guard: params.guard,
        transactionVersion: 1,
        rpcOptions: params.rpcOptions,
        attemptedComputeUnitLimit: activeComputeUnitLimit,
      });
      return { assembled, preflight };
    };
    const finalizeWithComputeBudgetRetry = async (
      lifetime: JupiterBuildPayload['blockhashWithMetadata'],
    ) => {
      try {
        return await finalize(lifetime);
      } catch (error) {
        if (
          !(error instanceof PreSignSimulationFailedError) ||
          !error.computeBudgetExceeded ||
          computeBudgetRetryUsed ||
          activeComputeUnitLimit >= V1_MAX_COMPUTE_UNIT_LIMIT
        ) {
          throw error;
        }
        computeBudgetRetryUsed = true;
        activeComputeUnitLimit = Math.min(
          Math.max(activeComputeUnitLimit * 2, 600_000),
          V1_MAX_COMPUTE_UNIT_LIMIT,
        );
        return finalize(lifetime);
      }
    };

    const retried = await this.retryWithFreshBlockhash({
      rpcOptions: params.rpcOptions,
      initialLifetime: params.buildPayload.blockhashWithMetadata,
      attempt: () =>
        finalizeWithComputeBudgetRetry(
          params.buildPayload.blockhashWithMetadata,
        ),
      retryWithLifetime: (lifetime) => finalizeWithComputeBudgetRetry(lifetime),
    });
    return {
      ...retried.value,
      minOutAmountAtomic,
      equityPriceChecked,
      lifetimeCommitment: retried.lifetimeCommitment,
    };
  }

  private validateSelectedBuildPayload(params: {
    readonly request: SafeRouteBuildRequest;
    readonly pair: EligibleTradePair;
    readonly guardEntry: InternalGuardEntry;
    readonly payload: JupiterBuildPayload;
  }): ValidatedSwapBuildPayload {
    const guard = params.guardEntry.response;
    const result = validateFinalSwapBuildTerms({
      payload: params.payload,
      request: {
        inputMint: params.request.inputMint,
        outputMint: params.request.mint,
        amountAtomic: params.request.amountAtomic,
      },
      direction: params.pair.direction,
      guardVerdict: guard.verdict,
      referenceStatus: guard.telemetry.xstockPeg.referenceStatus,
      referencePriceUsd1e8: parseDecimalToFixed1e8(
        guard.telemetry.xstockPeg.referencePriceUsd,
      ),
      securityDecimals: params.guardEntry.securityDecimals ?? null,
      settlementDecimals: params.guardEntry.settlementDecimals ?? null,
      settlementUsdPrice1e8: params.guardEntry.settlementUsdPrice1e8 ?? null,
      scaledUiActiveMultiplier: guard.telemetry.xstockPeg.scaledUiMultiplier,
    });
    if (result.status === 'VALID' && result.minOutAmountAtomic !== null) {
      return {
        minOutAmountAtomic: result.minOutAmountAtomic,
        equityPriceChecked: result.equityPriceChecked,
      };
    }
    if (result.status === 'INVALID_TERMS') {
      throw new PolicyGateBlockedError({
        message: result.message,
        verdict: guard.verdict,
        reasonCodes: [result.reasonCode ?? 'SWAP_BUILD_TERMS_INVALID'],
        auditHash: guard.auditHash,
        requiresCautionAck: false,
      });
    }
    if (result.status === 'UNVERIFIABLE_BOUNDS') {
      throw new PolicyGateBlockedError({
        message: result.message,
        verdict: 'CAUTION',
        reasonCodes: [result.reasonCode ?? 'EQUITY_REFERENCE_UNAVAILABLE'],
        auditHash: guard.auditHash,
        requiresCautionAck: false,
      });
    }
    throw new PolicyGateBlockedError({
      message: result.message,
      verdict: result.verdict ?? 'CAUTION',
      reasonCodes: [result.reasonCode ?? 'XSTOCK_PEG_DRIFT'],
      auditHash: guard.auditHash,
      requiresCautionAck: result.requiresCautionAck,
    });
  }

  private assertBuildPolicyGate(
    pair: EligibleTradePair,
    request: SafeRouteBuildRequest,
    entry: InternalGuardEntry,
  ): void {
    const { response: guard, equityEvidence } = entry;
    if (request.mode !== 'memo_only') {
      if (guard.dataMode === 'RECORDED_REPLAY' || guard.recordedAt !== null) {
        throw new ReplaySwapBlockedError();
      }
      const simulation = guard.telemetry.jupiterSimulation;
      if (
        guard.mint !== request.mint ||
        simulation.inputMint !== request.inputMint ||
        BigInt(simulation.inputAmountAtomic) !== BigInt(request.amountAtomic)
      ) {
        throw new GuardEvidenceMismatchError();
      }
    }
    assertGuardResponseVerifiedIdentity(pair, guard, {
      onUnavailable: (codes, message) => {
        const degradedReasonCodes = [...codes];
        throw new GuardUpstreamDegradedError({
          message,
          degradedReasonCodes,
          reasonCodes: degradedReasonCodes,
        });
      },
      onBlocked: (failure, auditHash) => {
        throw new PolicyGateBlockedError({
          message: failure.message,
          verdict: 'BLOCK_RISK',
          reasonCodes: [failure.code],
          auditHash,
          requiresCautionAck: false,
        });
      },
    });
    if (request.mode === 'memo_only') {
      return;
    }
    if (guard.verdict === 'BLOCK_RISK' || guard.verdict === 'NO_POOL') {
      throw new PolicyGateBlockedError({
        message: `Safe-Route swap blocked by deterministic policy gate (${guard.verdict}): ${guard.reasonCodes.join(', ')}.`,
        verdict: guard.verdict,
        reasonCodes: guard.reasonCodes,
        auditHash: guard.auditHash,
        requiresCautionAck: false,
      });
    }
    if (isConfirmedHaltedGuard(guard, equityEvidence)) {
      throw new PolicyGateBlockedError({
        message:
          'Safe-Route swap blocked: xStocks issuer reports trading halted for this asset.',
        verdict: 'WAIT_STALE_NAV',
        reasonCodes: guard.reasonCodes,
        auditHash: guard.auditHash,
        requiresCautionAck: false,
      });
    }
    assertNoCriticalUpstreamDegradation(guard);
    if (
      request.requireFreshReference &&
      guard.telemetry.xstockPeg.referenceStatus !== 'FRESH'
    ) {
      throw new PolicyGateBlockedError({
        message:
          'Fresh equity pricing is no longer available. Run the guard again and review the updated trade before building.',
        verdict: guard.verdict,
        reasonCodes: guard.reasonCodes,
        auditHash: guard.auditHash,
        requiresCautionAck: false,
      });
    }
    const reason = settlementBlockReason(
      guard.telemetry.xstockPeg.referenceStatus,
      entry.settlementUsdPrice1e8,
    );
    if (reason) {
      throw new PolicyGateBlockedError({
        message: reason,
        verdict: guard.verdict,
        reasonCodes: ['EQUITY_REFERENCE_UNAVAILABLE'],
        auditHash: guard.auditHash,
        requiresCautionAck: false,
      });
    }
    if (
      (guard.verdict === 'CAUTION' || guard.verdict === 'WAIT_STALE_NAV') &&
      !request.acknowledgeCaution
    ) {
      throw new PolicyGateBlockedError({
        message: `Safe-Route swap requires explicit acknowledgeCaution=true for verdict ${guard.verdict}. Acknowledgment permits a build attempt. Final pricing limits still apply.`,
        verdict: guard.verdict,
        reasonCodes: guard.reasonCodes,
        auditHash: guard.auditHash,
        requiresCautionAck: true,
      });
    }
  }

  private async resolveInputMintMetaForBuild(
    pair: EligibleTradePair,
    request: SafeRouteBuildRequest,
    guardEntry: InternalGuardEntry,
    effectiveMode: 'live' | 'replay',
    rpcOptions: SolanaRpcOptions,
  ): Promise<InputMintMetadata> {
    const { inputMint } = request;
    const guard = guardEntry.response;
    const known = KNOWN_INPUT_MINT_META[inputMint];
    if (known) {
      return known;
    }
    if (inputMint === guard.mint) {
      return {
        symbol: guard.symbol,
        decimals: guard.telemetry.decimals,
        tokenProgram: guard.telemetry.tokenProgram,
        scaledUiAmountConfig: null,
        metadataUri: null,
      };
    }
    const isLiveSell = pair.direction === 'SELL' && effectiveMode === 'live';
    const carried = guardEntry.inputMintMeta;
    if (
      carried &&
      carried.decimals !== null &&
      carried.tokenProgram !== 'unknown' &&
      (!isLiveSell || carried.account !== undefined)
    ) {
      if (isLiveSell) {
        this.assertSellAccountRolesValid(
          request,
          guard.auditHash,
          carried.account,
        );
      }
      return carried;
    }
    const sellMinSlot = isLiveSell
      ? this.getMinContextSlotForSecurityMint(inputMint)
      : undefined;
    const fetched = await this.resolveInputMintMetadata(
      inputMint,
      effectiveMode,
      sellMinSlot !== undefined
        ? { ...rpcOptions, minContextSlot: sellMinSlot }
        : rpcOptions,
    );
    if (isLiveSell) {
      this.assertSellAccountRolesValid(
        request,
        guard.auditHash,
        fetched.account,
      );
    }
    const sim = guard.telemetry.jupiterSimulation;
    if (
      fetched.decimals === null &&
      fetched.symbol === null &&
      sim.inputMint === inputMint &&
      (sim.inputMintDecimals !== null || sim.inputMintSymbol !== null)
    ) {
      return {
        ...(fetched.account ? { account: fetched.account } : {}),
        symbol: sim.inputMintSymbol,
        decimals: sim.inputMintDecimals,
        tokenProgram: fetched.tokenProgram,
        scaledUiAmountConfig: fetched.scaledUiAmountConfig,
        metadataUri: fetched.metadataUri,
      };
    }
    return fetched;
  }

  private async resolveInputMintMetadata(
    inputMint: string,
    effectiveMode: 'live' | 'replay',
    rpcOptions: SolanaRpcOptions,
  ): Promise<InputMintMetadata> {
    const known = KNOWN_INPUT_MINT_META[inputMint];
    if (known) {
      return known;
    }
    const canonicalSymbol = CANONICAL_RWA_REGISTRY[inputMint]?.symbol ?? null;
    if (effectiveMode !== 'live') {
      return {
        symbol: canonicalSymbol,
        decimals: null,
        tokenProgram: 'unknown',
        scaledUiAmountConfig: null,
        metadataUri: null,
      };
    }
    const minSlot = rpcOptions.minContextSlot;
    const isFreshMeta = (meta: InputMintMetadata): boolean =>
      minSlot === undefined ||
      (meta.account?.slot !== undefined &&
        meta.account.slot !== null &&
        meta.account.slot >= minSlot);
    const loadMeta = async (): Promise<InputMintMetadata> => {
      const fetched = await fetchMintDecimalsAndSymbol(inputMint, rpcOptions);
      if (
        fetched.decimals === null &&
        fetched.symbol === null &&
        fetched.tokenProgram === 'unknown'
      ) {
        throw new Error('INPUT_MINT_META_UNAVAILABLE');
      }
      return {
        account: fetched.account,
        symbol: canonicalSymbol ?? displaySymbol(inputMint) ?? fetched.symbol,
        decimals: fetched.decimals,
        tokenProgram: fetched.tokenProgram,
        scaledUiAmountConfig: fetched.scaledUiAmountConfig,
        metadataUri: fetched.metadataUri,
      };
    };
    try {
      if (minSlot !== undefined) {
        const existing = this.inputMintMetaCache.get(inputMint);
        if (existing && !isFreshMeta(existing)) {
          this.inputMintMetaCache.delete(inputMint);
        }
      }
      const cached = await this.inputMintMetaCache.getOrLoad(
        inputMint,
        loadMeta,
        {
          ttlMs: INPUT_MINT_META_TTL_MS,
          shouldCache: (value) =>
            !!this.config.coingeckoMode && isFreshMeta(value),
          swrMs: INPUT_MINT_META_SWR_MS,
        },
      );
      if (!isFreshMeta(cached.value)) {
        this.inputMintMetaCache.delete(inputMint);
        return await loadMeta();
      }
      return cached.value;
    } catch {
      return {
        symbol: canonicalSymbol,
        decimals: null,
        tokenProgram: 'unknown',
        scaledUiAmountConfig: null,
        metadataUri: null,
      };
    }
  }

  private async getRentExemptionLamports(
    dataLengthBytes: number,
    rpcOptions: SolanaRpcOptions,
  ): Promise<bigint> {
    try {
      const cached = await this.rentExemptionCache.getOrLoad(
        String(dataLengthBytes),
        async () => {
          const fetched = await fetchMinimumBalanceForRentExemption(
            dataLengthBytes,
            rpcOptions,
          );
          if (fetched === null) {
            throw new Error('RENT_EXEMPTION_RPC_UNAVAILABLE');
          }
          return fetched;
        },
        {
          ttlMs: RENT_CACHE_TTL_MS,
          swrMs: RENT_CACHE_SWR_MS,
        },
      );
      return cached.value;
    } catch {
      return estimateRentExemptLamportsFallback(dataLengthBytes);
    }
  }

  private async loadRentExemptionMap(
    sizes: Iterable<number>,
    rpcOptions: SolanaRpcOptions,
  ): Promise<Map<number, bigint>> {
    const uniqueSizes = [...new Set(sizes)];
    const entries = await Promise.all(
      uniqueSizes.map(
        async (size): Promise<readonly [number, bigint]> => [
          size,
          await this.getRentExemptionLamports(size, rpcOptions),
        ],
      ),
    );
    return new Map(entries);
  }

  private async buildSwapPreflight(params: {
    readonly request: SafeRouteBuildRequest;
    readonly inputMintMeta: InputMintMetadata;
    readonly outputMintMeta: {
      readonly tokenProgram: TokenProgramLabel;
      readonly token2022Extensions: readonly Token2022ExtensionSummary[];
    };
    readonly assembled: AssembledUnsignedTransaction;
    readonly rpcOptions: SolanaRpcOptions;
  }) {
    const { request, inputMintMeta, outputMintMeta, assembled, rpcOptions } =
      params;
    const inputTokenProgramId =
      request.inputMint === WSOL_MINT
        ? null
        : resolveTokenProgramId(inputMintMeta.tokenProgram);
    const inputAtaAddress =
      inputTokenProgramId === null
        ? null
        : deriveAssociatedTokenAddress(
            request.takerPublicKey,
            request.inputMint,
            inputTokenProgramId,
          ).toBase58();
    const takerCreatedAtas = assembled.createdAtas.filter(
      (ata) => ata.payer === request.takerPublicKey,
    );
    const extraToken2022Mints = [
      ...new Set(
        takerCreatedAtas
          .filter(
            (ata) =>
              ata.tokenProgramId === TOKEN_2022_PROGRAM_ID &&
              ata.mint !== request.mint,
          )
          .map((ata) => ata.mint),
      ),
    ];

    const knownSizes = new Set<number>([0]);
    for (const ata of takerCreatedAtas) {
      if (ata.tokenProgramId === SPL_TOKEN_PROGRAM_ID) {
        knownSizes.add(calculateAtaDataLengthBytes('spl-token'));
      } else if (
        ata.tokenProgramId === TOKEN_2022_PROGRAM_ID &&
        ata.mint === request.mint
      ) {
        knownSizes.add(
          calculateAtaDataLengthBytes(
            'token-2022',
            outputMintMeta.token2022Extensions,
          ),
        );
      }
    }

    const emptyPreflightAccounts = {
      walletSolLamports: null,
      outputAtaExists: null,
      walletInputTokenBalanceAtomic: null,
      inputAtaFrozen: false,
      ataExistsByAddress: {} as Readonly<Record<string, boolean | null>>,
      mintExtensionsByAddress: {} as Readonly<
        Record<string, readonly Token2022ExtensionSummary[]>
      >,
    };
    const [preflightAccounts, rentBySize] = await Promise.all([
      fetchWalletSwapPreflightAccounts(
        {
          takerPublicKey: request.takerPublicKey,
          inputAtaAddress,
          outputAtaAddress: assembled.outputAtaAddress,
          ataAddresses: takerCreatedAtas.map((ata) => ata.associatedToken),
          mintAddresses: extraToken2022Mints,
        },
        rpcOptions,
      ).catch(() => emptyPreflightAccounts),
      this.loadRentExemptionMap(knownSizes, rpcOptions),
    ]);

    const resolvedAtas = takerCreatedAtas.map((ata) => {
      const tokenProgram: TokenProgramLabel =
        ata.tokenProgramId === TOKEN_2022_PROGRAM_ID
          ? 'token-2022'
          : ata.tokenProgramId === SPL_TOKEN_PROGRAM_ID
            ? 'spl-token'
            : 'unknown';
      const extensions =
        tokenProgram !== 'token-2022'
          ? []
          : ata.mint === request.mint
            ? outputMintMeta.token2022Extensions
            : (preflightAccounts.mintExtensionsByAddress[ata.mint] ?? []);
      const dataLengthBytes = calculateAtaDataLengthBytes(
        tokenProgram,
        extensions,
      );
      return { ata, tokenProgram, dataLengthBytes };
    });

    const missingSizes = resolvedAtas
      .map((entry) => entry.dataLengthBytes)
      .filter((size) => !rentBySize.has(size));
    if (missingSizes.length > 0) {
      const extraRents = await this.loadRentExemptionMap(
        missingSizes,
        rpcOptions,
      );
      for (const [size, lamports] of extraRents) {
        rentBySize.set(size, lamports);
      }
    }

    const closedSet = new Set(assembled.closedAccountAddresses);
    const createdAtas: PreflightAtaRequirement[] = resolvedAtas.map(
      ({ ata, tokenProgram, dataLengthBytes }) => ({
        associatedToken: ata.associatedToken,
        takerOwned: ata.owner === request.takerPublicKey,
        mint: ata.mint,
        tokenProgram,
        dataLengthBytes,
        rentExemptLamports:
          rentBySize.get(dataLengthBytes) ??
          estimateRentExemptLamportsFallback(dataLengthBytes),
        exists:
          preflightAccounts.ataExistsByAddress[ata.associatedToken] ?? null,
        closedInTx: closedSet.has(ata.associatedToken),
      }),
    );

    return evaluateWalletSolPreflight({
      inputMint: request.inputMint,
      inputAmountAtomic: request.amountAtomic,
      outputMint: request.mint,
      outputTokenProgram: outputMintMeta.tokenProgram,
      outputAtaAddress: assembled.outputAtaAddress,
      outputAtaExists: preflightAccounts.outputAtaExists,
      outputAtaInstructionAdded: assembled.outputAtaInstructionAdded,
      walletSolLamports: preflightAccounts.walletSolLamports,
      inputAtaAddress,
      walletInputTokenBalanceAtomic:
        preflightAccounts.walletInputTokenBalanceAtomic,
      inputAtaFrozen: preflightAccounts.inputAtaFrozen,
      token2022Extensions: outputMintMeta.token2022Extensions,
      createdAtas,
      estimatedNetworkFeeLamports: assembled.estimatedNetworkFeeLamports,
      systemAccountRentExemptLamports:
        rentBySize.get(0) ?? estimateRentExemptLamportsFallback(0),
    });
  }

  private async resolveOutputMintMetadata(
    mint: string,
    guardTokenProgram: TokenProgramLabel,
    guardToken2022Extensions: readonly Token2022ExtensionSummary[],
    rpcOptions: SolanaRpcOptions,
  ): Promise<{
    readonly tokenProgram: TokenProgramLabel;
    readonly token2022Extensions: readonly Token2022ExtensionSummary[];
  }> {
    if (guardTokenProgram !== 'unknown') {
      return {
        tokenProgram: guardTokenProgram,
        token2022Extensions: guardToken2022Extensions,
      };
    }
    return fetchMintProgramAndExtensions(mint, rpcOptions).catch(() => ({
      tokenProgram: 'unknown' as const,
      token2022Extensions: [] as const,
    }));
  }

  private tryAssembleSwap(params: {
    readonly request: SafeRouteBuildRequest;
    readonly guard: SolanaGuardResponse;
    readonly fallbackSlot: number;
    readonly outputTokenProgram: TokenProgramLabel;
    readonly buildPayload: JupiterBuildPayload;
  }): AssembledUnsignedTransaction {
    const slot = params.buildPayload.slot ?? params.fallbackSlot;
    const candidateMemo = params.request.includeMemoReceipt
      ? formatMemoReceipt(params.guard.verdict, params.guard.auditHash, slot)
      : null;
    return assembleSwapWithMemoTransaction({
      takerPublicKey: params.request.takerPublicKey,
      buildPayload: params.buildPayload,
      memoText: candidateMemo,
      outputMint: params.request.mint,
      outputTokenProgram: params.outputTokenProgram,
    });
  }

  private shouldPreferRetryAssembly(
    initial: AssembledUnsignedTransaction | null,
    retry: AssembledUnsignedTransaction,
    includeMemoReceipt: boolean,
  ): boolean {
    if (initial === null) {
      return true;
    }
    if (includeMemoReceipt && retry.memoAttached && !initial.memoAttached) {
      return true;
    }
    if (includeMemoReceipt && !retry.memoAttached && initial.memoAttached) {
      return false;
    }
    return retry.serializedBytes < initial.serializedBytes;
  }

  private async assembleSwapWithRetry(params: {
    readonly request: SafeRouteBuildRequest;
    readonly guard: SolanaGuardResponse;
    readonly fallbackSlot: number;
    readonly outputTokenProgram: TokenProgramLabel;
    readonly baseBuildParams: Parameters<typeof fetchJupiterBuildPayload>[0];
    readonly initialBuildPayload: JupiterBuildPayload;
    readonly validatePayload: (
      payload: JupiterBuildPayload,
    ) => ValidatedSwapBuildPayload;
  }): Promise<{
    readonly activeBuildPayload: JupiterBuildPayload;
    readonly activeAssembled: AssembledUnsignedTransaction;
    readonly minOutAmountAtomic: string;
    readonly equityPriceChecked: boolean;
  }> {
    const initialValidation = params.validatePayload(
      params.initialBuildPayload,
    );
    let initialAssembled: AssembledUnsignedTransaction | null = null;
    let initialSizeError: unknown = null;
    try {
      initialAssembled = this.tryAssembleSwap({
        request: params.request,
        guard: params.guard,
        fallbackSlot: params.fallbackSlot,
        outputTokenProgram: params.outputTokenProgram,
        buildPayload: params.initialBuildPayload,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('TX_SIZE_LIMIT_EXCEEDED:')
      ) {
        initialSizeError = error;
      } else {
        throw error;
      }
    }

    if (
      initialAssembled !== null &&
      (!params.request.includeMemoReceipt || initialAssembled.memoAttached) &&
      initialAssembled.serializedBytes <= LIGHTHOUSE_TARGET_MAX_TX_BYTES
    ) {
      return {
        activeBuildPayload: params.initialBuildPayload,
        activeAssembled: initialAssembled,
        minOutAmountAtomic: initialValidation.minOutAmountAtomic,
        equityPriceChecked: initialValidation.equityPriceChecked,
      };
    }

    try {
      const retryBuildPayload = await fetchJupiterBuildPayload({
        ...params.baseBuildParams,
        maxBytes: JUPITER_MAX_BYTES_RETRY,
      });
      const retryValidation = params.validatePayload(retryBuildPayload);
      const retryAssembled = this.tryAssembleSwap({
        request: params.request,
        guard: params.guard,
        fallbackSlot: params.fallbackSlot,
        outputTokenProgram: params.outputTokenProgram,
        buildPayload: retryBuildPayload,
      });
      if (
        this.shouldPreferRetryAssembly(
          initialAssembled,
          retryAssembled,
          params.request.includeMemoReceipt,
        )
      ) {
        return {
          activeBuildPayload: retryBuildPayload,
          activeAssembled: retryAssembled,
          minOutAmountAtomic: retryValidation.minOutAmountAtomic,
          equityPriceChecked: retryValidation.equityPriceChecked,
        };
      }
    } catch (retryError) {
      if (retryError instanceof PolicyGateBlockedError) {
        throw retryError;
      }
      if (initialAssembled === null) {
        throw initialSizeError ?? retryError;
      }
      // Keep the validated transaction from the initial attempt
    }

    if (initialAssembled === null) {
      throw initialSizeError;
    }
    return {
      activeBuildPayload: params.initialBuildPayload,
      activeAssembled: initialAssembled,
      minOutAmountAtomic: initialValidation.minOutAmountAtomic,
      equityPriceChecked: initialValidation.equityPriceChecked,
    };
  }

  async listPresets(
    mode: 'live' | 'replay' = 'live',
  ): Promise<PresetsResponse> {
    const basePresets = listReplayPresetDefinitions(this.config.replayDir);
    const replayStockPresets = basePresets.filter(
      (preset) =>
        preset.id === 'nvdax-xstock' ||
        OFFLINE_RWA_SEED_MINTS[preset.mint] !== undefined,
    );
    const effectiveMode: 'live' | 'replay' =
      mode === 'replay' || this.config.coingeckoMode === 'replay'
        ? 'replay'
        : 'live';

    if (effectiveMode === 'replay') {
      const snapshots = loadReplaySnapshots(this.config.replayDir);
      const snapshotById = new Map(
        snapshots.map((item) => [item.snapshot.fixtureId, item]),
      );

      const enriched = replayStockPresets.map((preset) => {
        const match = snapshotById.get(preset.id);
        if (!match) return preset;
        const parsed = parseCoinGeckoRawBundle(
          {
            mint: match.snapshot.mint,
            token: match.snapshot.sources.coingeckoToken,
            info: match.snapshot.sources.coingeckoInfo,
            pools: match.snapshot.sources.coingeckoPools,
          },
          {
            tierUsed: 'GECKOTERMINAL',
            nowMs: Date.parse(match.snapshot.capturedAt),
          },
        );
        return {
          ...preset,
          priceUsd: parsed.priceUsd,
          liquidityUsd: parsed.liquidityUsd,
        };
      });

      return PresetsResponseSchema.parse({
        schemaVersion: '2.0.0',
        dataMode: 'RECORDED_REPLAY',
        attribution: 'On-chain data provided by GeckoTerminal',
        presets: enriched,
      });
    }

    const replayByMint = new Map(
      replayStockPresets.map((preset) => [preset.mint, preset]),
    );
    const orderedSymbols = ['NVDAx', 'TSLAx', 'AAPLx', 'SPYx'] as const;
    const seedsBySymbol = new Map(
      Object.values(OFFLINE_RWA_SEED_MINTS).map((seed) => [seed.symbol, seed]),
    );
    const livePresets = orderedSymbols.flatMap((symbol) => {
      const seed = seedsBySymbol.get(symbol);
      if (!seed) return [];
      const replayPreset = replayByMint.get(seed.mint);
      if (replayPreset) return [replayPreset];
      return [
        {
          id: `${symbol.toLowerCase()}-xstock`,
          label: `Solana xStock (${symbol})`,
          category: 'XSTOCK' as const,
          mint: seed.mint,
          symbol: seed.symbol,
          inputMint: USDC_MINT,
          defaultAmountAtomic: '100000000',
          replayFixtureId: null,
        },
      ];
    });

    if (!this.config.coingeckoMode)
      return PresetsResponseSchema.parse({
        schemaVersion: '2.0.0',
        dataMode: 'LIVE',
        attribution: null,
        presets: livePresets,
      });
    const activeMints = livePresets.map((preset) => preset.mint);
    const multi = await fetchCoinGeckoMultiTokens(activeMints, {
      mode: this.config.coingeckoMode ?? 'auto',
      proApiKey: this.config.coingeckoProApiKey,
      demoApiKey: this.config.coingeckoDemoApiKey,
      timeoutMs: this.config.collectorTimeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS,
    });

    const presets = livePresets.map((preset) => {
      const liveSummary = multi.items[preset.mint];
      return {
        ...preset,
        priceUsd: liveSummary?.priceUsd ?? null,
        liquidityUsd: liveSummary?.liquidityUsd ?? null,
      };
    });

    const dataMode: DataMode =
      multi.tierUsed === 'ANALYST' ? 'LIVE_ANALYST' : 'LIVE_DEMO';
    const attribution: CoinGeckoAttribution = multi.attribution;

    return PresetsResponseSchema.parse({
      schemaVersion: '2.0.0',
      dataMode,
      attribution,
      presets,
    });
  }

  private async resolveGuardEntryForBuild(
    request: SafeRouteBuildRequest,
    pair: EligibleTradePair,
    mode: 'live' | 'replay',
    options: { readonly forceFresh?: boolean | undefined } = {},
  ): Promise<InternalGuardEntry> {
    const cacheKey = `guard:solana:${mode}:${request.mint}:${request.inputMint}:${request.amountAtomic}:${request.slippageBps}:false`;

    if (mode === 'replay') {
      const cached = this.guardCache.get(cacheKey);
      if (cached) return cached;
      const entry = await this.evaluateReplaySnapshot(
        SolanaGuardRequestSchema.parse({
          mint: request.mint,
          inputMint: request.inputMint,
          amountAtomic: request.amountAtomic,
          maxSlippageBps: request.slippageBps,
          mode: 'replay',
          explain: false,
        }),
        pair,
      );
      this.guardCache.set(
        cacheKey,
        entry,
        LIVE_GUARD_TTL_MS,
        LIVE_GUARD_SWR_MS,
      );
      return entry;
    }

    const guardReq = SolanaGuardRequestSchema.parse({
      mint: request.mint,
      inputMint: request.inputMint,
      amountAtomic: request.amountAtomic,
      maxSlippageBps: request.slippageBps,
      mode: 'live',
      explain: false,
    });
    return this.resolveLiveGuardEntry({
      cacheKey,
      pair,
      loader: (loadOptions) =>
        this.loadLiveGuardWithInvalidation(guardReq, pair, loadOptions),
      forBuild: true,
      reconfirmStatus: request.mode === 'swap_with_memo',
      forceFresh: options.forceFresh,
    });
  }

  private async resolveVerifiedFeeConfig(
    inputMint: string,
  ): Promise<SafeRouteFeeConfigInput> {
    const hackathonFeeZero = this.config.hackathonFeeZero ?? true;
    if (hackathonFeeZero) {
      return buildFeeConfigForInputMint(inputMint, this.config, false);
    }

    const candidateAccount =
      inputMint === USDC_MINT
        ? this.config.feeAccountUsdc?.trim() || null
        : inputMint === WSOL_MINT
          ? this.config.feeAccountWsol?.trim() || null
          : null;

    if (!candidateAccount) {
      return buildFeeConfigForInputMint(inputMint, this.config, false);
    }

    let initialized = false;
    try {
      const check = await this.feeAtaCache.getOrLoad(
        `ata:init:${candidateAccount}`,
        () =>
          isTokenAccountInitialized(candidateAccount, {
            rpcUrl: this.config.solanaRpcUrl,
            fallbackRpcUrl: this.config.solanaRpcFallbackUrl,
            timeoutMs:
              this.config.collectorTimeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS,
          }),
        { ttlMs: ATA_CACHE_TTL_MS, swrMs: ATA_CACHE_SWR_MS },
      );
      initialized = check.value;
    } catch {
      initialized = false;
    }

    return buildFeeConfigForInputMint(inputMint, this.config, initialized);
  }

  private async runEquityReferenceForMint(params: {
    readonly execution: ReturnType<typeof executionPrice>;
    readonly detection: XStockDetectionResult;
    readonly mint: string;
    readonly coingecko: ParsedCoinGeckoTelemetry | null;
    readonly scaledUiAmountConfig: ParsedScaledUiAmountConfig | null;
    readonly fallbackSymbol: string | null;
    readonly timeoutMs: number;
    readonly nowMs: number;
    readonly bypassEquityCaches?: boolean | undefined;
  }): Promise<{
    readonly xstock: EvaluatedXStockEquity;
    readonly xstockSymbol: string | null;
  }> {
    const resolvedXStockSymbol =
      CANONICAL_RWA_REGISTRY[params.mint]?.symbol ??
      params.fallbackSymbol ??
      params.coingecko?.symbol ??
      null;
    const marketPrice = params.coingecko?.priceUsd1e8;
    const useMarket = marketPrice != null && marketPrice > 0n;
    const result = await fetchXStockEquityPeg(
      params.detection,
      useMarket ? marketPrice : params.execution.price,
      {
        diaLuminaEnabled: this.config.diaLuminaEnabled,
        xstocksIssuerQuoteFallback: this.config.xstocksIssuerQuoteFallback,
        xstockSymbol: resolvedXStockSymbol,
        securityMint: params.mint,
        ...(params.bypassEquityCaches
          ? { bypassDiaQuoteCache: true, bypassIssuerStatusCache: true }
          : {}),
        timeoutMs: Math.min(
          this.config.equityRefTimeoutMs ?? DEFAULT_EQUITY_REF_TIMEOUT_MS,
          params.timeoutMs,
        ),
        scaledUiAmountConfig: params.scaledUiAmountConfig,
        now: this.config.now,
        nowUnixSeconds: Math.floor(params.nowMs / 1000),
        diaCatalogCache: this.diaCatalogCache,
        diaQuoteCache: this.diaQuoteCache,
        xstockAssetCache: this.xstockAssetCache,
        xstockStatusCache: this.xstockStatusCache,
        xstockPriceCache: this.xstockPriceCache,
        diaBreaker: this.diaBreaker,
        xstocksBreaker: this.xstocksBreaker,
      },
    ).catch(() =>
      buildDegradedXStock(
        params.detection,
        params.coingecko ?? undefined,
        params.scaledUiAmountConfig,
        params.nowMs,
        {
          xstockSymbol: resolvedXStockSymbol,
          diaLuminaEnabled: this.config.diaLuminaEnabled,
          issuerFallbackEnabled: this.config.xstocksIssuerQuoteFallback,
        },
      ),
    );

    return {
      xstock: {
        ...result,
        dexPriceSource:
          result.dexPriceUsd === null
            ? null
            : useMarket
              ? 'MARKET_PROVIDER'
              : 'JUPITER_USDC_EXECUTION',
        dexPriceUnavailableReason:
          result.dexPriceUsd !== null
            ? null
            : useMarket
              ? 'INVALID_MULTIPLIER'
              : (params.execution.reason ?? 'INVALID_MULTIPLIER'),
      },
      xstockSymbol: resolvedXStockSymbol,
    };
  }

  private async resolveInputXStockEvaluation(params: {
    readonly execution: ReturnType<typeof executionPrice>;
    readonly inputMint: string;
    readonly inputMintMeta: InputMintMetadata;
    readonly inputCoinGeckoPrefetched: ParsedCoinGeckoTelemetry | null;
    readonly issuerMints: ReadonlyMap<string, IssuerListedMint> | null;
    readonly timeoutMs: number;
    readonly nowMs: number;
    readonly bypassEquityCaches?: boolean | undefined;
  }): Promise<{
    readonly xstock: EvaluatedXStockEquity;
    readonly xstockSymbol?: string | null | undefined;
    readonly xstockSourceUrl?: string | undefined;
    readonly xstockDexSourceUrl?: string | undefined;
    readonly resolvedInputSymbol: string | null;
  }> {
    let inputCoinGecko = params.inputCoinGeckoPrefetched;
    const issuerListedMint = params.issuerMints?.get(params.inputMint) ?? null;
    const hasScaledUiAmount =
      params.inputMintMeta.scaledUiAmountConfig !== null;

    const buildDetection = (cg: ParsedCoinGeckoTelemetry | null) =>
      detectXStock({
        mint: params.inputMint,
        symbol: cg?.symbol ?? params.inputMintMeta.symbol,
        gtVerified: cg?.gtVerified ?? false,
        categories: cg?.categories ?? [],
        isRwaCatalogMatch: cg?.isRwaCatalogMatch ?? false,
        metadataUri: params.inputMintMeta.metadataUri,
        hasScaledUiAmount,
        issuerListedMint,
      });

    let detection = buildDetection(inputCoinGecko);
    if (inputCoinGecko === null && (detection.isXStock || hasScaledUiAmount)) {
      inputCoinGecko = await this.market(params.inputMint, {
        mode: this.config.coingeckoMode ?? 'auto',
        proApiKey: this.config.coingeckoProApiKey,
        demoApiKey: this.config.coingeckoDemoApiKey,
        timeoutMs: params.timeoutMs,
      }).catch(() => buildDegradedCoinGecko(params.inputMint));
      detection = buildDetection(inputCoinGecko);
    }

    const resolvedInputSymbol =
      issuerListedMint?.symbol ??
      params.inputMintMeta.symbol ??
      inputCoinGecko?.symbol ??
      null;

    if (!detection.isXStock) {
      const xstock = await fetchXStockEquityPeg(detection, null, {
        nowUnixSeconds: Math.floor(params.nowMs / 1000),
      });
      return { xstock, resolvedInputSymbol };
    }

    const evaluated = await this.runEquityReferenceForMint({
      execution: params.execution,
      detection,
      mint: params.inputMint,
      coingecko: inputCoinGecko,
      scaledUiAmountConfig: params.inputMintMeta.scaledUiAmountConfig,
      fallbackSymbol: issuerListedMint?.symbol ?? params.inputMintMeta.symbol,
      timeoutMs: params.timeoutMs,
      nowMs: params.nowMs,
      bypassEquityCaches: params.bypassEquityCaches,
    });

    return {
      xstock: evaluated.xstock,
      xstockSymbol: evaluated.xstockSymbol,
      xstockSourceUrl: `https://solscan.io/token/${params.inputMint}`,
      xstockDexSourceUrl:
        inputCoinGecko?.sourceUrl ??
        `https://www.geckoterminal.com/solana/tokens/${params.inputMint}`,
      resolvedInputSymbol,
    };
  }

  private async resolveLiveXStockEvaluation(params: {
    readonly jupiter: ParsedJupiterRoundTrip;
    readonly request: SolanaGuardRequest;
    readonly pair: EligibleTradePair;
    readonly solanaMint: ParsedSolanaMintAccount;
    readonly coingecko: ParsedCoinGeckoTelemetry;
    readonly inputMintMeta: InputMintMetadata;
    readonly inputCoinGeckoPrefetched: ParsedCoinGeckoTelemetry | null;
    readonly issuerMints: ReadonlyMap<string, IssuerListedMint> | null;
    readonly timeoutMs: number;
    readonly nowMs: number;
    readonly bypassEquityCaches?: boolean | undefined;
  }): Promise<{
    readonly xstock: EvaluatedXStockEquity;
    readonly xstockSymbol?: string | null | undefined;
    readonly xstockSourceUrl?: string | undefined;
    readonly xstockDexSourceUrl?: string | undefined;
    readonly resolvedInputSymbol: string | null;
  }> {
    const hasScaledUiAmount = params.solanaMint.token2022Extensions.some(
      (ext) => ext.type === 'scaledUiAmountConfig',
    );
    const targetDetection = detectXStock({
      mint: params.request.mint,
      symbol:
        params.issuerMints?.get(params.request.mint)?.symbol ??
        params.coingecko.symbol,
      gtVerified: params.coingecko.gtVerified,
      categories: params.coingecko.categories,
      isRwaCatalogMatch: params.coingecko.isRwaCatalogMatch,
      metadataUri: params.solanaMint.metadataUri,
      hasScaledUiAmount,
      issuerListedMint: params.issuerMints?.get(params.request.mint) ?? null,
    });

    if (targetDetection.isXStock) {
      const evaluated = await this.runEquityReferenceForMint({
        execution: executionPrice(
          params.jupiter,
          params.request.inputMint === USDC_MINT,
          true,
          params.solanaMint.isMint && !params.solanaMint.degraded
            ? params.solanaMint.decimals
            : null,
        ),
        detection: targetDetection,
        mint: params.request.mint,
        coingecko: params.coingecko,
        scaledUiAmountConfig: params.solanaMint.scaledUiAmountConfig,
        fallbackSymbol:
          params.issuerMints?.get(params.request.mint)?.symbol ??
          params.coingecko.symbol,
        timeoutMs: params.timeoutMs,
        nowMs: params.nowMs,
        bypassEquityCaches: params.bypassEquityCaches,
      });
      return {
        xstock: evaluated.xstock,
        xstockSymbol: evaluated.xstockSymbol,
        xstockSourceUrl: params.solanaMint.sourceUrl,
        xstockDexSourceUrl: params.coingecko.sourceUrl,
        resolvedInputSymbol: params.inputMintMeta.symbol,
      };
    }

    if (
      params.request.inputMint !== params.request.mint &&
      !KNOWN_INPUT_MINT_META[params.request.inputMint]
    ) {
      return this.resolveInputXStockEvaluation({
        execution: executionPrice(
          params.jupiter,
          params.request.mint === USDC_MINT,
          false,
          params.inputMintMeta.decimals,
        ),
        inputMint: params.request.inputMint,
        inputMintMeta: params.inputMintMeta,
        inputCoinGeckoPrefetched: params.inputCoinGeckoPrefetched,
        issuerMints: params.issuerMints,
        timeoutMs: params.timeoutMs,
        nowMs: params.nowMs,
        bypassEquityCaches: params.bypassEquityCaches,
      });
    }

    const xstock = await fetchXStockEquityPeg(
      targetDetection,
      params.coingecko.priceUsd1e8,
      {
        nowUnixSeconds: Math.floor(params.nowMs / 1000),
        securityMint: params.pair.securityMint,
      },
    );
    return { xstock, resolvedInputSymbol: params.inputMintMeta.symbol };
  }

  private resolveLiveInputMintMeta(
    request: SolanaGuardRequest,
    coingecko: ParsedCoinGeckoTelemetry,
    solanaMint: ParsedSolanaMintAccount,
    inputMintSettled: PromiseSettledResult<InputMintMetadata | null>,
  ): InputMintMetadata {
    const knownInputMint = KNOWN_INPUT_MINT_META[request.inputMint];
    if (knownInputMint) return knownInputMint;
    if (request.inputMint === request.mint) {
      return {
        symbol: coingecko.symbol,
        decimals:
          solanaMint.isMint && !solanaMint.degraded
            ? solanaMint.decimals
            : null,
        tokenProgram:
          solanaMint.isMint && !solanaMint.degraded
            ? solanaMint.tokenProgram
            : 'unknown',
        scaledUiAmountConfig: solanaMint.scaledUiAmountConfig,
        metadataUri: solanaMint.metadataUri,
      };
    }
    if (inputMintSettled.status === 'fulfilled' && inputMintSettled.value) {
      return inputMintSettled.value;
    }
    return {
      symbol: null,
      decimals: null,
      tokenProgram: 'unknown',
      scaledUiAmountConfig: null,
      metadataUri: null,
    };
  }

  private checkEligibilityResult(
    pair: EligibleTradePair,
    securityAccount: ParsedSolanaMintAccount,
    membership: IssuerMembershipCheck,
    replay: boolean,
  ): SecurityIdentityFailure | undefined {
    const eligibility = evaluateInstrumentEligibility({
      pair,
      securityAccount,
      membership,
      replay,
    });
    if (eligibility.status === 'UNAVAILABLE') {
      throwIssuerVerificationUnavailable(
        eligibility.degradedReasonCodes,
        eligibility.message,
      );
    }
    if (eligibility.status === 'UNSUPPORTED') {
      throwUnsupportedInstrument(pair, eligibility.message);
    }
    if (eligibility.status === 'UNVERIFIED_IDENTITY') {
      return {
        code: eligibility.reasonCode,
        message: eligibility.message,
        mint: eligibility.securityMint,
      };
    }
    return undefined;
  }

  private async runColdSecurityPrecheck(
    pair: EligibleTradePair,
    rpcOptions: SolanaRpcOptions,
    timeoutMs: number,
  ): Promise<{
    readonly securityAccount: ParsedSolanaMintAccount;
    readonly membership: IssuerMembershipCheck;
    readonly securityIdentityFailure: SecurityIdentityFailure | undefined;
  }> {
    const securityAccount = await fetchParsedMintAccount(
      pair.securityMint,
      rpcOptions,
    );
    const membership = await this.resolveSecurityMembership(
      pair.securityMint,
      securityAccount.metadataUri,
      timeoutMs,
    );
    const securityIdentityFailure = this.checkEligibilityResult(
      pair,
      securityAccount,
      membership,
      false,
    );
    if (securityIdentityFailure !== undefined) {
      this.invalidateSecurityMintApprovals(
        pair.securityMint,
        securityIdentityFailure.code,
        securityIdentityFailure.message,
        securityAccount.slot,
      );
    } else {
      this.assertSecurityAccountFreshForMint(
        pair.securityMint,
        securityAccount,
        rpcOptions.minContextSlot,
      );
    }
    return { securityAccount, membership, securityIdentityFailure };
  }

  private buildLiveInputMintPromise(
    pair: EligibleTradePair,
    prefetchedSecurityAccount: ParsedSolanaMintAccount | null,
    rpcOptions: SolanaRpcOptions,
  ): Promise<InputMintMetadata | null> {
    if (pair.direction !== 'SELL') {
      return this.resolveInputMintMetadata(pair.inputMint, 'live', rpcOptions);
    }
    if (prefetchedSecurityAccount !== null) {
      return Promise.resolve(
        inputMintMetaFromAccount(pair.securityMint, prefetchedSecurityAccount),
      );
    }
    return fetchParsedMintAccount(pair.securityMint, rpcOptions).then(
      (account) => inputMintMetaFromAccount(pair.securityMint, account),
    );
  }

  private async finalizeLiveIssuerEligibility(params: {
    readonly pair: EligibleTradePair;
    readonly solanaMint: ParsedSolanaMintAccount;
    readonly baseInputMintMeta: InputMintMetadata;
    readonly prefetchedMembership: IssuerMembershipCheck | null;
    readonly prefetchedSecurityAccount: ParsedSolanaMintAccount | null;
    readonly prefetchedIdentityFailure: SecurityIdentityFailure | undefined;
    readonly cachedIssuer:
      | Awaited<ReturnType<typeof discoverStocks>>
      | undefined;
    readonly timeoutMs: number;
    readonly requiredMinSlot: number | undefined;
  }): Promise<{
    readonly issuerMints: Map<string, IssuerListedMint>;
    readonly partial: boolean;
    readonly securityIdentityFailure: SecurityIdentityFailure | undefined;
  }> {
    const finalSecurityAccount =
      params.pair.direction === 'BUY'
        ? params.solanaMint
        : (params.baseInputMintMeta.account ??
          buildDegradedSolanaMint(params.pair.securityMint));
    const membership =
      params.prefetchedMembership ??
      (await this.resolveSecurityMembership(
        params.pair.securityMint,
        finalSecurityAccount.metadataUri,
        params.timeoutMs,
      ));
    let securityIdentityFailure = this.checkEligibilityResult(
      params.pair,
      finalSecurityAccount,
      membership,
      false,
    );
    if (
      securityIdentityFailure === undefined &&
      params.pair.direction === 'BUY' &&
      params.prefetchedIdentityFailure !== undefined &&
      params.prefetchedSecurityAccount !== null &&
      isSameOrOlderSlot(
        finalSecurityAccount.slot,
        params.prefetchedSecurityAccount.slot,
      )
    ) {
      securityIdentityFailure = params.prefetchedIdentityFailure;
    }
    if (
      securityIdentityFailure === undefined &&
      params.requiredMinSlot !== undefined
    ) {
      this.assertSecurityAccountFreshForMint(
        params.pair.securityMint,
        finalSecurityAccount,
        params.requiredMinSlot,
      );
    }
    const issuerMints = new Map<string, IssuerListedMint>(
      params.cachedIssuer ? params.cachedIssuer.mints : [],
    );
    if (membership.status === 'LISTED') {
      issuerMints.set(membership.entry.mint, membership.entry);
    }
    return {
      issuerMints,
      partial:
        membership.status === 'UNAVAILABLE' &&
        securityIdentityFailure === undefined,
      securityIdentityFailure,
    };
  }

  private buildSecurityRpcOptions(
    securityMint: string,
    rpcOptions: SolanaRpcOptions,
  ): {
    readonly requiredMinSlot: number | undefined;
    readonly securityRpcOptions: SolanaRpcOptions;
  } {
    const requiredMinSlot = this.getMinContextSlotForSecurityMint(securityMint);
    return {
      requiredMinSlot,
      securityRpcOptions:
        requiredMinSlot !== undefined
          ? { ...rpcOptions, minContextSlot: requiredMinSlot }
          : rpcOptions,
    };
  }

  private shouldPrefetchInputMarket(
    request: SolanaGuardRequest,
    pair: EligibleTradePair,
  ): boolean {
    if (request.inputMint === request.mint) return false;
    const isSellSeededToUnseeded =
      OFFLINE_RWA_SEED_MINTS[request.inputMint] !== undefined &&
      OFFLINE_RWA_SEED_MINTS[request.mint] === undefined;
    const hasMarketProvider =
      this.config.coingeckoMode !== undefined ||
      this.config.marketProvider !== undefined;
    const isNonUsdcBuy =
      pair.direction === 'BUY' &&
      pair.settlementMint !== USDC_MINT &&
      hasMarketProvider;
    return isSellSeededToUnseeded || isNonUsdcBuy;
  }

  private async evaluateLiveGuard(
    request: SolanaGuardRequest,
    pair: EligibleTradePair,
    options: { readonly bypassEquityCaches?: boolean | undefined } = {},
  ): Promise<InternalGuardEntry> {
    const timeoutMs =
      this.config.collectorTimeoutMs ?? DEFAULT_COLLECTOR_TIMEOUT_MS;
    const nowMs = this.nowMs();
    const rpcOptions: SolanaRpcOptions = {
      rpcUrl: this.config.solanaRpcUrl,
      fallbackRpcUrl: this.config.solanaRpcFallbackUrl,
      timeoutMs,
      ...(this.config.now !== undefined ? { now: this.config.now } : {}),
    };
    const initialSecurityRpc = this.buildSecurityRpcOptions(
      pair.securityMint,
      rpcOptions,
    );
    const cachedIssuer = this.issuerCache.get('issuer');
    const isKnownOrWarmMint =
      OFFLINE_RWA_SEED_MINTS[pair.securityMint] !== undefined ||
      cachedIssuer?.mints.has(pair.securityMint) === true;

    const coldPrecheck = isKnownOrWarmMint
      ? null
      : await this.runColdSecurityPrecheck(
          pair,
          initialSecurityRpc.securityRpcOptions,
          timeoutMs,
        );
    const prefetchedSecurityAccount = coldPrecheck?.securityAccount ?? null;
    const prefetchedMembership = coldPrecheck?.membership ?? null;

    // Recompute slot floor after cold precheck so any rejection slot propagates
    // to both primary and fallback RPC calls on the second read.
    const { requiredMinSlot, securityRpcOptions } =
      this.buildSecurityRpcOptions(pair.securityMint, rpcOptions);

    const shouldPrefetchInputMarket = this.shouldPrefetchInputMarket(
      request,
      pair,
    );

    const cgOpts = {
      mode: this.config.coingeckoMode ?? 'auto',
      proApiKey: this.config.coingeckoProApiKey,
      demoApiKey: this.config.coingeckoDemoApiKey,
      timeoutMs,
    };

    const inputMintPromise = this.buildLiveInputMintPromise(
      pair,
      prefetchedSecurityAccount,
      pair.direction === 'SELL' ? securityRpcOptions : rpcOptions,
    );

    const [
      cgSettled,
      rpcSettled,
      jupSettled,
      inputMintSettled,
      inputCgSettled,
    ] = await Promise.allSettled([
      this.market(request.mint, cgOpts),
      fetchSolanaMintTelemetry(
        request.mint,
        pair.direction === 'BUY' ? securityRpcOptions : rpcOptions,
        this.config.coingeckoMode ? undefined : this.holders,
      ),
      simulateRoundTripOrder(
        {
          inputMint: request.inputMint,
          targetMint: request.mint,
          amountAtomic: request.amountAtomic,
        },
        { apiKey: this.config.jupiterApiKey, timeoutMs },
      ),
      inputMintPromise,
      shouldPrefetchInputMarket
        ? this.market(request.inputMint, cgOpts)
        : Promise.resolve<ParsedCoinGeckoTelemetry | null>(null),
    ]);

    const coingecko =
      cgSettled.status === 'fulfilled'
        ? cgSettled.value
        : buildDegradedCoinGecko(request.mint);
    const secondSolanaMint =
      rpcSettled.status === 'fulfilled'
        ? rpcSettled.value.mintAccount
        : buildDegradedSolanaMint(request.mint);
    const solanaMint = selectEffectiveBuyMintAccount(
      pair,
      coldPrecheck,
      secondSolanaMint,
    );
    const excludedPoolAddresses = new Set(coingecko.knownPoolAddresses);
    const largestAccounts =
      rpcSettled.status === 'fulfilled'
        ? recomputeLargestAccountsExcluding(
            rpcSettled.value.largestAccounts,
            solanaMint.supplyBigInt > 0n ? solanaMint.supplyBigInt : null,
            excludedPoolAddresses,
          )
        : buildDegradedLargestAccounts();
    const jupiter =
      jupSettled.status === 'fulfilled'
        ? jupSettled.value
        : buildDegradedJupiter(
            request.inputMint,
            request.mint,
            request.amountAtomic,
          );
    const baseInputMintMeta = this.resolveLiveInputMintMeta(
      request,
      coingecko,
      solanaMint,
      inputMintSettled,
    );
    const { issuerMints, partial, securityIdentityFailure } =
      await this.finalizeLiveIssuerEligibility({
        pair,
        solanaMint,
        baseInputMintMeta,
        prefetchedMembership,
        prefetchedSecurityAccount,
        prefetchedIdentityFailure: coldPrecheck?.securityIdentityFailure,
        cachedIssuer,
        timeoutMs,
        requiredMinSlot,
      });
    const inputCoinGeckoPrefetched =
      inputCgSettled.status === 'fulfilled'
        ? inputCgSettled.value
        : shouldPrefetchInputMarket
          ? buildDegradedCoinGecko(request.inputMint)
          : null;

    const xstockEval = await this.resolveLiveXStockEvaluation({
      jupiter,
      request,
      pair,
      solanaMint,
      coingecko,
      inputMintMeta: baseInputMintMeta,
      inputCoinGeckoPrefetched,
      issuerMints,
      timeoutMs,
      nowMs,
      bypassEquityCaches: options.bypassEquityCaches,
    });
    const inputMintMeta: InputMintMetadata =
      baseInputMintMeta.symbol === xstockEval.resolvedInputSymbol
        ? baseInputMintMeta
        : { ...baseInputMintMeta, symbol: xstockEval.resolvedInputSymbol };
    const settlementUsdPrice1e8 = resolveSettlementUsdPrice1e8(
      pair,
      coingecko,
      inputCoinGeckoPrefetched,
    );
    const { securityDecimals, settlementDecimals } = resolveTradeDecimals(
      pair,
      solanaMint,
      inputMintMeta,
    );

    const dataMode = !this.config.coingeckoMode
      ? 'LIVE'
      : resolveDataMode(
          'live',
          this.config.coingeckoMode ?? 'auto',
          coingecko.tierUsed,
        );

    return this.assembleGuardResponse({
      request,
      dataMode,
      recordedAt: null,
      evaluatedAt: new Date(nowMs).toISOString(),
      solanaMint,
      largestAccounts,
      coingecko: {
        ...coingecko,
        symbol: issuerMints?.get(request.mint)?.symbol ?? coingecko.symbol,
      },
      jupiter,
      xstock: xstockEval.xstock,
      ...(xstockEval.xstockSourceUrl !== undefined
        ? { xstockSourceUrl: xstockEval.xstockSourceUrl }
        : {}),
      ...(xstockEval.xstock.dexPriceSource === 'JUPITER_USDC_EXECUTION'
        ? {
            xstockDexSourceUrl: `https://jup.ag/swap?sell=${request.inputMint}&buy=${request.mint}`,
          }
        : xstockEval.xstockDexSourceUrl !== undefined
          ? { xstockDexSourceUrl: xstockEval.xstockDexSourceUrl }
          : {}),
      inputMintMeta,
      partial,
      listedRwaMints: new Set(issuerMints.keys()),
      ...(securityIdentityFailure ? { securityIdentityFailure } : {}),
      securityAccountSlot:
        pair.direction === 'BUY'
          ? solanaMint.slot
          : (inputMintMeta.account?.slot ?? null),
      ...(xstockEval.xstockSymbol !== undefined
        ? { xstockSymbol: xstockEval.xstockSymbol }
        : {}),
      settlementUsdPrice1e8,
      securityDecimals,
      settlementDecimals,
    });
  }

  private async evaluateReplaySnapshot(
    request: SolanaGuardRequest,
    pair: EligibleTradePair,
  ): Promise<InternalGuardEntry> {
    const loaded: LoadedReplaySnapshot | null = findReplaySnapshotByMintOrId(
      request.mint,
      this.config.replayDir,
    );
    if (
      !loaded ||
      loaded.snapshot.mint !== request.mint ||
      loaded.snapshot.inputMint !== request.inputMint
    ) {
      throw new ReplayFixtureNotFoundError(request.mint);
    }

    const { snapshot } = loaded;
    const capturedMs = Date.parse(snapshot.capturedAt);
    const nowMs = (this.config.now ?? (() => Date.now()))();

    const coingecko = parseCoinGeckoRawBundle(
      {
        mint: snapshot.mint,
        token: snapshot.sources.coingeckoToken,
        info: snapshot.sources.coingeckoInfo,
        pools: snapshot.sources.coingeckoPools,
      },
      {
        tierUsed: 'GECKOTERMINAL',
        nowMs: Number.isFinite(capturedMs) ? capturedMs : nowMs,
      },
    );

    const solanaMint = parseMintAccountRaw(
      snapshot.mint,
      snapshot.sources.solanaMintAccount,
    );
    const seed = OFFLINE_RWA_SEED_MINTS[snapshot.mint];
    const replayMembership: IssuerMembershipCheck = seed
      ? {
          status: 'LISTED',
          entry: {
            mint: seed.mint,
            symbol: seed.symbol,
            underlyingTicker: seed.underlyingTicker,
          },
          source: 'XSTOCKS_V2',
        }
      : { status: 'UNLISTED' };
    const securityIdentityFailure = this.checkEligibilityResult(
      pair,
      solanaMint,
      replayMembership,
      true,
    );

    const excludedPoolAddresses = new Set(coingecko.knownPoolAddresses);
    const largestAccounts = recomputeLargestAccountsExcluding(
      parseLargestAccountsRaw(
        snapshot.sources.solanaLargestAccounts,
        solanaMint.supplyBigInt > 0n ? solanaMint.supplyBigInt : null,
      ),
      solanaMint.supplyBigInt > 0n ? solanaMint.supplyBigInt : null,
      excludedPoolAddresses,
    );
    const jupiter = parseJupiterRoundTripRaw({
      inputMint: snapshot.inputMint,
      targetMint: snapshot.mint,
      inputAmountAtomic: snapshot.defaultAmountAtomic,
      entryRaw: snapshot.sources.jupiterEntryOrder,
      exitRaw: snapshot.sources.jupiterExitOrder,
    });
    const inputMintMeta = await this.resolveInputMintMetadata(
      snapshot.inputMint,
      'replay',
      {},
    );

    const hasScaledUiAmount = solanaMint.token2022Extensions.some(
      (ext) => ext.type === 'scaledUiAmountConfig',
    );
    const detection = detectXStock({
      mint: snapshot.mint,
      symbol: coingecko.symbol ?? loaded.symbol,
      gtVerified: coingecko.gtVerified,
      categories: coingecko.categories,
      isRwaCatalogMatch: coingecko.isRwaCatalogMatch,
      metadataUri: solanaMint.metadataUri,
      hasScaledUiAmount,
    });

    const xstock = evaluateXStockEquitySnapshot({
      isXStock: detection.isXStock,
      underlyingTicker: detection.underlyingTicker,
      xstockSymbol:
        coingecko.symbol ??
        loaded.symbol ??
        CANONICAL_RWA_REGISTRY[snapshot.mint]?.symbol ??
        null,
      diaLuminaEnabled: this.config.diaLuminaEnabled,
      issuerFallbackEnabled: this.config.xstocksIssuerQuoteFallback,
      dexPriceUsd1e8: coingecko.priceUsd1e8,
      rawSnapshot: snapshot.sources.equityReference,
      scaledUiAmountConfig: solanaMint.scaledUiAmountConfig,
      nowUnixSeconds: Math.floor(
        (Number.isFinite(capturedMs) ? capturedMs : nowMs) / 1000,
      ),
    });

    return this.assembleGuardResponse({
      request: {
        ...request,
        inputMint: request.inputMint,
        amountAtomic: snapshot.defaultAmountAtomic,
      },
      dataMode: 'RECORDED_REPLAY',
      recordedAt: snapshot.capturedAt,
      evaluatedAt: new Date(nowMs).toISOString(),
      solanaMint,
      largestAccounts,
      coingecko,
      jupiter,
      xstock,
      inputMintMeta,
      ...(securityIdentityFailure ? { securityIdentityFailure } : {}),
    });
  }

  private async assembleGuardResponse(
    params: GuardInputs,
  ): Promise<InternalGuardEntry> {
    const replay = params.dataMode === 'RECORDED_REPLAY';
    const disabled = params.dataMode === 'LIVE' && !this.config.marketProvider;
    const held = params.inputMintMeta.account;
    const settlementBlock = replay
      ? undefined
      : settlementBlockReason(
          params.xstock.referenceStatus,
          params.settlementUsdPrice1e8,
        );
    const evaluation = await evaluateSolanaSniperRules({
      settlementBlock,
      disabled,
      held,
      ...(params.securityIdentityFailure
        ? { securityIdentityFailure: params.securityIdentityFailure }
        : {}),
      replay,
      neutral: params.dataMode === 'LIVE',
      mint: params.request.mint,
      inputMint: params.request.inputMint,
      amountAtomic: params.request.amountAtomic,
      maxSlippageBps: params.request.maxSlippageBps,
      solanaMint: params.solanaMint,
      largestAccounts: params.largestAccounts,
      coingecko: params.coingecko,
      jupiter: params.jupiter,
      xstock: params.xstock,
      ...(params.xstockSourceUrl !== undefined
        ? { xstockSourceUrl: params.xstockSourceUrl }
        : {}),
      ...(params.listedRwaMints
        ? { listedRwaMints: params.listedRwaMints }
        : {}),
      scoringPolicy: this.config.scoringPolicy,
      threatIntel: this.config.threatIntel,
    });

    const telemetry: SolanaGuardResponse['telemetry'] = {
      tokenProgram: params.solanaMint.tokenProgram,
      decimals: params.solanaMint.decimals,
      supplyAtomic: params.solanaMint.supplyAtomic,
      mintAuthorityActive: params.solanaMint.mintAuthorityActive,
      freezeAuthorityActive: params.solanaMint.freezeAuthorityActive,
      token2022Extensions: [...params.solanaMint.token2022Extensions],
      top10ConcentrationBps: evaluation.top10ConcentrationBps,
      ...issuerEvidence(params, evaluation),
      market: {
        status: disabled
          ? 'DISABLED'
          : params.coingecko.degraded
            ? 'FAILED'
            : 'AVAILABLE',
        available: !params.coingecko.degraded,
        priceUsd: params.coingecko.priceUsd,
        liquidityUsd: params.coingecko.liquidityUsd,
        volume24hUsd: params.coingecko.volume24hUsd,
        fdvUsd: params.coingecko.fdvUsd,
        gtScore: params.coingecko.gtScore,
        gtVerified: params.coingecko.gtVerified,
        poolAgeHours: params.coingecko.poolAgeHours,
        attribution:
          params.dataMode === 'LIVE' ? null : params.coingecko.attribution,
        sourceUrl:
          params.dataMode === 'LIVE' && params.coingecko.degraded
            ? params.solanaMint.sourceUrl
            : params.coingecko.sourceUrl,
      },
      jupiterSimulation: {
        inputMint: params.jupiter.inputMint,
        inputMintSymbol: params.inputMintMeta.symbol,
        inputMintDecimals: params.inputMintMeta.decimals,
        inputMintDefaulted: false,
        inputAmountAtomic: params.jupiter.inputAmountAtomic,
        entryOutAmountAtomic: params.jupiter.entryOutAmountAtomic,
        exitOutAmountAtomic: params.jupiter.exitOutAmountAtomic,
        roundTripLossBps: params.jupiter.roundTripLossBps,
        spotDivergenceBps: evaluation.spotDivergenceBps,
        router: params.jupiter.router,
        exitRouteAvailable: params.jupiter.exitRouteAvailable,
        sourceUrl: params.jupiter.sourceUrl,
      },
      xstockPeg: {
        isXStock: params.xstock.isXStock,
        underlyingTicker: params.xstock.underlyingTicker,
        referenceStatus: params.xstock.referenceStatus,
        referenceSource: params.xstock.referenceSource,
        marketSession: params.xstock.marketSession,
        xstockTradingOpen: params.xstock.xstockTradingOpen,
        referenceAgeSeconds: params.xstock.ageSeconds,
        ...(params.xstock.dexPriceSource !== undefined
          ? {
              dexPriceSource: params.xstock.dexPriceSource,
              dexPriceUnavailableReason:
                params.xstock.dexPriceUnavailableReason,
            }
          : {}),
        dexPriceUsd: params.xstock.dexPriceUsd,
        referencePriceUsd: params.xstock.referencePriceUsd,
        spreadBps: params.xstock.spreadBps,
        spreadLabel: params.xstock.spreadLabel,
        scaledUiMultiplier: params.xstock.scaledUiMultiplier,
        referencePublishedAt: params.xstock.referencePublishedAt,
        referenceSourceUrl: params.xstock.referenceSourceUrl,
      },
    };

    // Exclude display/request metadata from auditHash so omitted and explicit USDC produce the same receipt hash
    const telemetryForHash = {
      ...telemetry,
      jupiterSimulation: {
        inputMint: telemetry.jupiterSimulation.inputMint,
        inputAmountAtomic: telemetry.jupiterSimulation.inputAmountAtomic,
        entryOutAmountAtomic: telemetry.jupiterSimulation.entryOutAmountAtomic,
        exitOutAmountAtomic: telemetry.jupiterSimulation.exitOutAmountAtomic,
        roundTripLossBps: telemetry.jupiterSimulation.roundTripLossBps,
        spotDivergenceBps: telemetry.jupiterSimulation.spotDivergenceBps,
        router: telemetry.jupiterSimulation.router,
        exitRouteAvailable: telemetry.jupiterSimulation.exitRouteAvailable,
        sourceUrl: telemetry.jupiterSimulation.sourceUrl,
      },
    };

    const auditHash = computeAuditHash({
      schemaVersion: '2.0.0',
      chain: 'solana',
      mint: params.request.mint,
      inputMint: params.request.inputMint,
      amountAtomic: params.request.amountAtomic,
      dataMode: params.dataMode,
      recordedAt: params.recordedAt,
      verdict: evaluation.verdict,
      riskScore: evaluation.riskScore,
      reasonCodes: evaluation.reasonCodes,
      flags: evaluation.flags,
      telemetry: telemetryForHash,
    });

    const cards = buildSignalCards({
      mint: params.request.mint,
      observedAt: params.evaluatedAt,
      solanaMint: params.solanaMint,
      coingecko: params.coingecko,
      jupiter: params.jupiter,
      xstock: params.xstock,
      ...(params.xstockDexSourceUrl !== undefined
        ? { xstockDexSourceUrl: params.xstockDexSourceUrl }
        : {}),
      top10ConcentrationBps: evaluation.top10ConcentrationBps,
      spotDivergenceBps: evaluation.spotDivergenceBps,
    });

    const willFailClosedDegraded =
      params.dataMode !== 'RECORDED_REPLAY' &&
      evaluation.verdict !== 'BLOCK_RISK' &&
      evaluation.verdict !== 'NO_POOL' &&
      getCriticalUpstreamDegradedCodes(evaluation.reasonCodes).length > 0;

    const narrative = await narrateGuardDecision({
      mint: params.request.mint,
      verdict: evaluation.verdict,
      riskScore: evaluation.riskScore,
      reasonCodes: evaluation.reasonCodes,
      flags: evaluation.flags,
      metadata: params.coingecko.rawMetadata,
      cards,
      explain: params.request.explain && !willFailClosedDegraded,
      model: this.config.narratorModel ?? null,
      fallbackModel: this.config.narratorFallbackModel,
      modelId: this.config.narratorModelId,
      fallbackModelId: this.config.narratorFallbackModelId,
    });

    const tier = resolveTierFromTelemetry(
      params.request.mint,
      params.coingecko,
      params.xstock,
    );
    const feeResolution = resolveSafeRouteFee(
      tier,
      buildFeeConfigForInputMint(params.request.inputMint, this.config, false),
    );

    const confirmedHalted =
      params.xstock.isTradingHalted ||
      params.xstock.executionEvidence?.confirmedHalted === true;
    const safeRoute: SolanaGuardResponse['safeRoute'] = {
      allowed:
        !params.securityIdentityFailure &&
        !confirmedHalted &&
        !settlementBlock &&
        evaluation.verdict !== 'BLOCK_RISK' &&
        evaluation.verdict !== 'NO_POOL',
      requiresCautionAck:
        !params.securityIdentityFailure &&
        !confirmedHalted &&
        !settlementBlock &&
        (evaluation.verdict === 'CAUTION' ||
          evaluation.verdict === 'WAIT_STALE_NAV'),
      protocolFeeBps: feeResolution.protocolFeeBps,
      protocolFeeNotice: feeResolution.notice,
      buildEndpoint: '/api/v1/swap/build',
    };

    const response = SolanaGuardResponseSchema.parse({
      schemaVersion: '2.0.0',
      chain: 'solana',
      mint: params.request.mint,
      symbol:
        CANONICAL_RWA_REGISTRY[params.request.mint]?.symbol ??
        params.coingecko.symbol ??
        displaySymbol(params.request.mint) ??
        KNOWN_INPUT_MINT_META[params.request.mint]?.symbol ??
        null,
      dataMode: params.dataMode,
      recordedAt: params.recordedAt,
      evaluatedAt: params.evaluatedAt,
      auditHash,
      verdict: evaluation.verdict,
      riskScore: evaluation.riskScore,
      reasonCodes: [...evaluation.reasonCodes],
      flags: [...evaluation.flags],
      telemetry,
      narrative: {
        status: narrative.status,
        summary: narrative.summary,
        invalidationTriggers: [...narrative.invalidationTriggers],
        citations: [...narrative.citations],
        droppedMalformedCards: narrative.droppedMalformedCards,
        metadataQuarantined: narrative.metadataQuarantined,
        llmTelemetry: narrative.llmTelemetry,
      },
      safeRoute,
    });

    return {
      response,
      slot: params.solanaMint.slot ?? 0,
      ...(params.securityAccountSlot !== undefined
        ? { securityAccountSlot: params.securityAccountSlot }
        : {}),
      inputMintMeta: params.inputMintMeta,
      ...(params.xstock.executionEvidence !== undefined
        ? { equityEvidence: params.xstock.executionEvidence }
        : {}),
      ...(params.xstockSymbol !== undefined
        ? { xstockSymbol: params.xstockSymbol }
        : {}),
      ...(params.settlementUsdPrice1e8 !== undefined
        ? { settlementUsdPrice1e8: params.settlementUsdPrice1e8 }
        : {}),
      ...(params.securityDecimals !== undefined
        ? { securityDecimals: params.securityDecimals }
        : {}),
      ...(params.settlementDecimals !== undefined
        ? { settlementDecimals: params.settlementDecimals }
        : {}),
    };
  }
}

export function createSolanaGuardService(
  config: GuardServiceConfig = {},
): SolanaGuardService {
  return new SolanaGuardService(config);
}
