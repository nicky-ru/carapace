import type {
  EquityPriceCheckReason,
  SafeRouteBuildResponse,
  SafeRoutePreflight,
  SolanaGuardResponse,
} from '@carapace/schemas';
import { CarapaceApiError } from './api-client.js';
import { needsRentReview } from './broadcast-copy.js';
import {
  USDC_INPUT_MINT,
  canSignSwap,
  getVerdictUiConfig,
  parseDecimalToAtomicString,
} from './format.js';

export const WEB_SWAP_SLIPPAGE_BPS = 150;

export interface EquityPriceCheckNotice {
  readonly reason: EquityPriceCheckReason;
  readonly message: string;
}

export const equityExamples = [
  {
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    symbol: 'NVDAx',
    aliases: ['NVDA', 'NVIDIA'],
  },
  {
    mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
    symbol: 'TSLAx',
    aliases: ['TSLA', 'Tesla'],
  },
  {
    mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
    symbol: 'AAPLx',
    aliases: ['AAPL', 'Apple'],
  },
  {
    mint: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
    symbol: 'SPYx',
    aliases: ['SPY', 'S&P 500'],
  },
];

export function securityEvidence(guard: SolanaGuardResponse) {
  const { issuerVerification, heldToken, xstockPeg, jupiterSimulation } =
    guard.telemetry;
  const sell = guard.mint === USDC_INPUT_MINT;
  const mint = sell ? jupiterSimulation.inputMint : guard.mint;
  const held = heldToken?.mint === mint ? heldToken : undefined;
  const status = sell ? held?.issuerStatus : issuerVerification?.status;
  const mismatch =
    guard.reasonCodes.includes('ISSUER_AUTHORITY_MISMATCH') ||
    status === 'REJECTED';
  const unavailable =
    guard.reasonCodes.includes('ISSUER_VERIFICATION_UNAVAILABLE') ||
    status === 'UNAVAILABLE';
  const verified =
    !mismatch &&
    !unavailable &&
    !guard.reasonCodes.includes('UNVERIFIED_INSTRUMENT_IDENTITY') &&
    xstockPeg.isXStock &&
    status === 'VERIFIED' &&
    (sell
      ? mint !== USDC_INPUT_MINT
      : issuerVerification?.issuer === 'xstocks-ecosystem' &&
        jupiterSimulation.inputMint === USDC_INPUT_MINT);
  return {
    sell,
    mint,
    verified,
    status: mismatch
      ? 'MISMATCH'
      : unavailable
        ? 'UNAVAILABLE'
        : verified
          ? 'VERIFIED'
          : 'UNVERIFIED',
    symbol: sell
      ? (held?.symbol ?? jupiterSimulation.inputMintSymbol)
      : guard.symbol,
    extensions: sell
      ? (held?.extensions ?? [])
      : guard.telemetry.token2022Extensions,
    url: `https://solscan.io/token/${mint}`,
  };
}

export function hasSpread(peg: SolanaGuardResponse['telemetry']['xstockPeg']) {
  return (
    peg.spreadBps !== null &&
    peg.dexPriceUsd !== null &&
    peg.referencePriceUsd !== null
  );
}

export function matchesTrade(
  guard: SolanaGuardResponse,
  mint: string,
  inputMint: string,
  amountAtomic: string | null,
) {
  const sim = guard.telemetry.jupiterSimulation;
  return (
    guard.recordedAt === null &&
    ['LIVE', 'LIVE_ANALYST', 'LIVE_DEMO'].includes(guard.dataMode) &&
    guard.mint === mint &&
    sim.inputMint === inputMint &&
    amountAtomic !== null &&
    amountAtomic === sim.inputAmountAtomic
  );
}

export function isCurrentTrade(
  guard: SolanaGuardResponse,
  securityMint: string,
  side: 'buy' | 'sell',
  amount: string,
) {
  const buy = side === 'buy';
  const decimals = buy
    ? 6
    : guard.telemetry.jupiterSimulation.inputMintDecimals;
  return (
    decimals != null &&
    matchesTrade(
      guard,
      buy ? securityMint : USDC_INPUT_MINT,
      buy ? USDC_INPUT_MINT : securityMint,
      parseDecimalToAtomicString(amount, decimals),
    )
  );
}

export function routeActions(
  guard: SolanaGuardResponse,
  current: boolean,
  ack: boolean,
) {
  const security = securityEvidence(guard);
  const eligible =
    current &&
    guard.recordedAt === null &&
    ['LIVE', 'LIVE_ANALYST', 'LIVE_DEMO'].includes(guard.dataMode) &&
    security.verified;
  const config = getVerdictUiConfig(guard.verdict);
  const swapBlocked =
    !config.swapAllowed || !guard.safeRoute.allowed || !security.verified;
  return {
    security,
    swapBlocked,
    requireFreshReference:
      guard.telemetry.xstockPeg.referenceStatus === 'FRESH',
    needsAck:
      eligible &&
      !swapBlocked &&
      (config.requiresAck || guard.safeRoute.requiresCautionAck),
    memo: eligible,
    swap:
      eligible &&
      guard.safeRoute.allowed &&
      (!guard.safeRoute.requiresCautionAck || ack) &&
      canSignSwap(guard, ack),
  };
}

export function policyNotice(error: unknown): string | null {
  if (!(error instanceof CarapaceApiError)) return null;
  switch (error.code) {
    case 'UNSUPPORTED_INSTRUMENT':
      return `${error.reasonCode ?? error.code} · Select a supported Backed stock or ETF paired with USDC. HTTP and MCP support ${error.supportedSettlementAssets?.join(', ') ?? 'USDC, USDT, SOL'}.`;
    case 'GUARD_UPSTREAM_DEGRADED':
      return `${error.degradedReasonCodes?.join(', ') || error.code} · Verification is temporarily unavailable. ${error.retryAfterSeconds ? `Retry after ${error.retryAfterSeconds} seconds.` : 'Please retry.'}`;
    case 'POLICY_GATE_BLOCKED':
      return `${error.reasonCodes?.join(', ') || error.code} · ${error.requiresCautionAck ? 'Run a new check and review the warnings before acknowledging.' : 'This action is blocked. Check the instrument and run the guard again.'}`;
    case 'REPLAY_SWAP_BLOCKED':
    case 'GUARD_EVIDENCE_MISMATCH':
      return `${error.code} · Run a new live check for the exact trade before signing.`;
    default:
      return null;
  }
}

export function uncheckedEquityPriceNotice(
  guard: SolanaGuardResponse,
  slippageBps = WEB_SWAP_SLIPPAGE_BPS,
): EquityPriceCheckNotice | null {
  const { isXStock, referenceStatus, marketSession } =
    guard.telemetry.xstockPeg;
  if (!isXStock || referenceStatus === 'FRESH') {
    return null;
  }
  const safeSlippage = Math.max(1, Math.trunc(slippageBps));
  const reason: EquityPriceCheckReason =
    referenceStatus === 'STALE'
      ? 'EQUITY_REFERENCE_STALE'
      : referenceStatus === 'UNVERIFIED_AGE'
        ? 'ISSUER_QUOTE_UNVERIFIED_AGE'
        : marketSession === 'CLOSED' ||
            guard.reasonCodes.includes('EQUITY_MARKET_CLOSED')
          ? 'EQUITY_MARKET_CLOSED'
          : 'EQUITY_REFERENCE_UNAVAILABLE';
  const cause =
    reason === 'EQUITY_MARKET_CLOSED'
      ? 'equity markets are closed'
      : reason === 'ISSUER_QUOTE_UNVERIFIED_AGE'
        ? 'the issuer quote age is unverified'
        : reason === 'EQUITY_REFERENCE_STALE'
          ? 'the equity reference price is stale'
          : 'equity reference pricing is unavailable';
  return {
    reason,
    message: `Swap fill is not checked against a fresh equity reference because ${cause}. Only transaction structure and the ${safeSlippage} bps slippage limit are checked (70 bps fresh-price cap inactive).`,
  };
}

export function extractBuildEquityPriceNotice(
  built: SafeRouteBuildResponse,
): EquityPriceCheckNotice | null {
  if (
    built.equityPriceChecked === false &&
    built.equityPriceCheckReason &&
    built.equityPriceCheckMessage
  ) {
    return {
      reason: built.equityPriceCheckReason,
      message: built.equityPriceCheckMessage,
    };
  }
  return null;
}

export function needsEquityPriceReview(
  builtNotice: EquityPriceCheckNotice | null,
  guardNotice: EquityPriceCheckNotice | null,
  reviewedReason?: EquityPriceCheckReason,
): boolean {
  return Boolean(
    builtNotice &&
      builtNotice.reason !== guardNotice?.reason &&
      builtNotice.reason !== reviewedReason,
  );
}

export interface TrackedSwapPreflight {
  readonly guard: SolanaGuardResponse;
  readonly reviewPending: boolean;
  readonly equityPriceNotice?: EquityPriceCheckNotice | null | undefined;
  readonly priceCheckReviewPending?: boolean | undefined;
  readonly reviewedEquityReason?: EquityPriceCheckReason | undefined;
  readonly mint: string;
  readonly inputMint: string;
  readonly taker: string;
  readonly preflight: SafeRoutePreflight | null;
}

export function evaluateSwapBuildReview(params: {
  readonly guard: SolanaGuardResponse;
  readonly built: SafeRouteBuildResponse;
  readonly simInputMint: string;
  readonly taker: string;
  readonly requireFreshReference: boolean;
  readonly reviewedAccounts: SafeRoutePreflight['intermediateAtasCreated'];
  readonly reviewedEquityReason: EquityPriceCheckReason | undefined;
}):
  | { readonly kind: 'stale_freshness'; readonly notice: string }
  | { readonly kind: 'review_pending'; readonly state: TrackedSwapPreflight }
  | { readonly kind: 'proceed'; readonly state: TrackedSwapPreflight } {
  const builtEquityNotice = extractBuildEquityPriceNotice(params.built);
  if (
    params.requireFreshReference &&
    params.built.equityPriceChecked === false
  ) {
    return {
      kind: 'stale_freshness',
      notice: `${builtEquityNotice?.reason ?? 'EQUITY_REFERENCE_UNAVAILABLE'} · ${builtEquityNotice?.message ?? 'Fresh equity pricing is no longer available. Run the guard again before signing.'}`,
    };
  }
  const equityPriceNotice: EquityPriceCheckNotice | null | undefined =
    params.built.equityPriceChecked === true
      ? null
      : params.built.equityPriceChecked === false
        ? (builtEquityNotice ?? uncheckedEquityPriceNotice(params.guard))
        : undefined;
  const reviewPending = needsRentReview(
    params.built.preflight?.intermediateAtasCreated,
    params.reviewedAccounts,
  );
  const priceCheckReviewPending = needsEquityPriceReview(
    builtEquityNotice,
    uncheckedEquityPriceNotice(params.guard),
    params.reviewedEquityReason,
  );
  const state: TrackedSwapPreflight = {
    guard: params.guard,
    reviewPending,
    equityPriceNotice,
    priceCheckReviewPending,
    reviewedEquityReason: priceCheckReviewPending
      ? builtEquityNotice?.reason
      : params.reviewedEquityReason,
    mint: params.guard.mint,
    inputMint: params.simInputMint,
    taker: params.taker,
    preflight: params.built.preflight ?? null,
  };
  if (reviewPending || priceCheckReviewPending) {
    return { kind: 'review_pending', state };
  }
  return { kind: 'proceed', state };
}
