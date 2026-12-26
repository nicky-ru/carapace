import {
  type PreSignSimulationFailed,
  PreSignSimulationFailedSchema,
  type SwapFundingErrorPayload,
  SwapFundingErrorSchema,
} from '@carapace/schemas';
import type {
  GuardUpstreamDegradedError,
  PreSignSimulationFailedError,
  SwapFundingError,
} from '@carapace/solana-intel';
import type { Response } from 'express';

export function formatGuardUpstreamDegradedPayload(
  error: GuardUpstreamDegradedError,
): Record<string, unknown> {
  return {
    error: error.code,
    message: error.message,
    retryable: error.retryable,
    retryAfterSeconds: error.retryAfterSeconds,
    degradedReasonCodes: [...error.degradedReasonCodes],
    reasonCodes: [...error.reasonCodes],
  };
}

export function sendGuardUpstreamDegraded(
  res: Response,
  error: GuardUpstreamDegradedError,
): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Retry-After', String(error.retryAfterSeconds));
  res.status(error.statusCode).json(formatGuardUpstreamDegradedPayload(error));
}

export function formatSwapFundingErrorPayload(
  error: SwapFundingError,
): SwapFundingErrorPayload {
  return SwapFundingErrorSchema.parse({
    error: error.code,
    message: error.message,
    verdict: error.verdict,
    auditHash: error.auditHash,
    inputMint: error.inputMint,
    inputMintSymbol: error.inputMintSymbol,
    inputMintDecimals: error.inputMintDecimals,
    walletInputBalanceAtomic: error.walletInputBalanceAtomic,
    requiredInputAmountAtomic: error.requiredInputAmountAtomic,
    walletSolLamports: error.walletSolLamports,
    minimumRequiredLamports: error.minimumRequiredLamports,
    preflight: error.preflight,
  });
}

export function sendSwapFundingError(
  res: Response,
  error: SwapFundingError,
): void {
  if (error.statusCode === 503) {
    res.setHeader('Cache-Control', 'no-store');
  }
  res.status(error.statusCode).json(formatSwapFundingErrorPayload(error));
}

export function formatPreSignSimulationFailedPayload(
  error: PreSignSimulationFailedError,
): PreSignSimulationFailed {
  return PreSignSimulationFailedSchema.parse({
    error: 'PRE_SIGN_SIMULATION_FAILED',
    pass: error.pass,
    message: error.message,
    verdict: error.verdict,
    auditHash: error.auditHash,
    transactionVersion: error.transactionVersion,
    ...(error.reason !== null ? { reason: error.reason } : {}),
    ...(error.detail !== null ? { detail: error.detail } : {}),
    blockhashRefreshed: error.blockhashRefreshed,
    blockhashRefreshAttempts: error.blockhashRefreshAttempts,
    ...(error.retryable ? { retryable: true } : {}),
    ...(error.retryAfterSeconds !== null
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {}),
  });
}

export function sendPreSignSimulationFailed(
  res: Response,
  error: PreSignSimulationFailedError,
): void {
  if (error.statusCode === 503) {
    res.setHeader('Cache-Control', 'no-store');
    if (error.retryAfterSeconds !== null) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
  }
  res
    .status(error.statusCode)
    .json(formatPreSignSimulationFailedPayload(error));
}
