import {
  type SwapFundingErrorPayload,
  SwapFundingErrorSchema,
} from '@carapace/schemas';
import type {
  GuardUpstreamDegradedError,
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
