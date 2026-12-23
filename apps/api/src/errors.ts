import type { GuardUpstreamDegradedError } from '@carapace/solana-intel';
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
