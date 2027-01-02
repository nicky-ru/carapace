import type { SolanaGuardResponse } from '@carapace/schemas';
import { CarapaceApiError } from './api-client.js';
import {
  USDC_INPUT_MINT,
  canSignSwap,
  getVerdictUiConfig,
  parseDecimalToAtomicString,
} from './format.js';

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
