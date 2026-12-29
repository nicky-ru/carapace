import {
  RpcBroadcastRejectedSchema,
  SafeRouteBroadcastRequestSchema,
  SafeRouteBroadcastResponseSchema,
  SafeRouteBuildRequestSchema,
  SafeRouteStatusResponseSchema,
  SolanaMintSchema,
  SolanaTxSignatureSchema,
  USDC_MINT,
} from '@carapace/schemas';
import { JupiterBuildRateLimitError } from '@carapace/solana-intel';
import {
  GuardEvidenceMismatchError,
  GuardUpstreamDegradedError,
  PolicyGateBlockedError,
  PreSignSimulationFailedError,
  ReplayFixtureNotFoundError,
  ReplaySwapBlockedError,
  SPL_TOKEN_PROGRAM_ID,
  type SolanaGuardService,
  SolanaRpcBroadcastError,
  SolanaRpcStatusError,
  SwapFundingError,
  UnsupportedInstrumentError,
  broadcastSignedTransaction,
  deriveAssociatedTokenAddress,
  fetchSwapTransactionStatus,
  fetchWalletSwapPreflightAccounts,
} from '@carapace/solana-intel';
import { Router } from 'express';
import { z } from 'zod';
import {
  sendGuardUpstreamDegraded,
  sendPolicyGateBlocked,
  sendPreSignSimulationFailed,
  sendSwapFundingError,
  sendUnsupportedInstrument,
} from '../errors.js';

const TelemetryModeSchema = z.enum(['live', 'replay']);

function resolveTelemetryMode(
  queryMode: unknown,
  body: unknown,
):
  | { readonly ok: true; readonly mode: 'live' | 'replay' | undefined }
  | { readonly ok: false; readonly details: unknown } {
  const bodyMode =
    body && typeof body === 'object' && 'telemetryMode' in body
      ? body.telemetryMode
      : undefined;
  if (queryMode !== undefined && typeof queryMode !== 'string') {
    return { ok: false, details: { field: 'mode' } };
  }
  const parsed = TelemetryModeSchema.optional().safeParse(
    queryMode ?? bodyMode,
  );
  if (!parsed.success) {
    return { ok: false, details: z.flattenError(parsed.error) };
  }
  // An explicit replay request must never be upgraded to a live swap.
  return { ok: true, mode: bodyMode === 'replay' ? 'replay' : parsed.data };
}

function isUpstreamBuildFailure(error: unknown): error is Error {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.startsWith('JUPITER_BUILD_FAILED_') ||
    error.message.startsWith('JUPITER_BUILD_VERSION_MISMATCH') ||
    error.message === 'JUPITER_BUILD_INVALID_COMPUTE_UNIT_PRICE' ||
    error.message === 'SOLANA_RPC_BLOCKHASH_UNAVAILABLE' ||
    error.message === 'SOLANA_RPC_SIMULATION_UNAVAILABLE' ||
    error.message.startsWith('MEMO_TRANSACTION_OVERSIZED:')
  );
}

function handleSwapBuildError(
  error: unknown,
  res: import('express').Response,
  next: import('express').NextFunction,
): void {
  if (error instanceof UnsupportedInstrumentError) {
    sendUnsupportedInstrument(res, error);
    return;
  }
  if (error instanceof GuardUpstreamDegradedError) {
    sendGuardUpstreamDegraded(res, error);
    return;
  }
  if (
    error instanceof ReplaySwapBlockedError ||
    error instanceof GuardEvidenceMismatchError
  ) {
    res
      .status(error.statusCode)
      .json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof PolicyGateBlockedError) {
    sendPolicyGateBlocked(res, error);
    return;
  }
  if (error instanceof SwapFundingError) {
    sendSwapFundingError(res, error);
    return;
  }
  if (error instanceof PreSignSimulationFailedError) {
    sendPreSignSimulationFailed(res, error);
    return;
  }
  if (error instanceof ReplayFixtureNotFoundError) {
    res.status(404).json({
      error: 'REPLAY_FIXTURE_NOT_FOUND',
      message: error.message,
    });
    return;
  }
  if (
    error instanceof Error &&
    error.message.startsWith('TX_SIZE_LIMIT_EXCEEDED:')
  ) {
    res.status(422).json({
      error: 'TX_SIZE_LIMIT_EXCEEDED',
      message: error.message,
    });
    return;
  }
  if (error instanceof JupiterBuildRateLimitError)
    res.set('Retry-After', String(error.retryAfterSeconds));
  if (isUpstreamBuildFailure(error)) {
    res.status(502).json({
      error: 'UPSTREAM_BUILD_FAILED',
      message: error.message,
    });
    return;
  }
  next(error);
}

interface SwapRouterOptions {
  readonly rpcUrl: string;
  readonly fetchFn?: typeof fetch;
}

export function createSwapRouter(
  service: SolanaGuardService,
  options: SwapRouterOptions = { rpcUrl: '' },
): Router {
  const router = Router();

  router.post('/usdc-balance', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const owner = SolanaMintSchema.safeParse(req.body?.wallet);
    if (!owner.success) {
      res
        .status(400)
        .json({ error: 'INVALID_REQUEST', message: 'Invalid wallet address.' });
      return;
    }
    let inputAtaAddress: string;
    try {
      inputAtaAddress = deriveAssociatedTokenAddress(
        owner.data,
        USDC_MINT,
        SPL_TOKEN_PROGRAM_ID,
      ).toBase58();
    } catch {
      res
        .status(400)
        .json({ error: 'INVALID_REQUEST', message: 'Invalid wallet address.' });
      return;
    }
    const result = await fetchWalletSwapPreflightAccounts(
      { takerPublicKey: owner.data, outputAtaAddress: null, inputAtaAddress },
      options,
    );
    if (result.walletInputTokenBalanceAtomic === null) {
      res.status(503).json({
        error: 'BALANCE_UNAVAILABLE',
        message: 'Unable to verify USDC balance. Retry.',
      });
      return;
    }
    res.json({
      amountAtomic: result.walletInputTokenBalanceAtomic.toString(),
      frozen: result.inputAtaFrozen,
    });
  });

  router.post('/build', async (req, res, next) => {
    try {
      const modeResolution = resolveTelemetryMode(req.query.mode, req.body);
      if (!modeResolution.ok) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid telemetry mode parameter',
          details: modeResolution.details,
        });
        return;
      }

      const parsed = SafeRouteBuildRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid Safe-Route build request payload',
          details: z.flattenError(parsed.error),
        });
        return;
      }

      const response = await service.buildSafeRouteSwap(
        parsed.data,
        modeResolution.mode !== undefined ? { mode: modeResolution.mode } : {},
      );
      res.status(200).json(response);
    } catch (error) {
      handleSwapBuildError(error, res, next);
    }
  });

  /**
   * Pass-through RPC relay only: submits wallet-signed transaction bytes
   * unchanged. This endpoint does NOT independently verify transaction
   * provenance, mints, or instructions, and must NOT be treated or advertised
   * as a stocks-only transaction verification service.
   */
  router.post('/broadcast', async (req, res, next) => {
    try {
      const parsed = SafeRouteBroadcastRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid Safe-Route broadcast request payload',
          details: z.flattenError(parsed.error),
        });
        return;
      }

      const signature = await broadcastSignedTransaction({
        rpcUrl: options.rpcUrl,
        signedTransactionBase64: parsed.data.signedTransactionBase64,
        skipPreflight: parsed.data.skipPreflight,
        maxRetries: parsed.data.maxRetries,
        ...(options.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
      });
      const response = SafeRouteBroadcastResponseSchema.safeParse({
        signature,
        explorerUrl: `https://solscan.io/tx/${signature}`,
      });
      if (!response.success) {
        res.status(502).json({
          code: 'RPC_BROADCAST_REJECTED',
          message: 'RPC returned an invalid transaction signature',
        });
        return;
      }

      res.status(200).json(response.data);
    } catch (error) {
      if (error instanceof SolanaRpcBroadcastError) {
        const payload = {
          code: 'RPC_BROADCAST_REJECTED' as const,
          message: error.message,
          ...(error.reason !== null
            ? { reason: error.reason, detail: error.detail }
            : {}),
        };
        const parsed = RpcBroadcastRejectedSchema.safeParse(payload);
        res.status(502).json(
          parsed.success
            ? parsed.data
            : {
                code: 'RPC_BROADCAST_REJECTED',
                message: 'The Solana network rejected this transaction.',
              },
        );
        return;
      }
      next(error);
    }
  });

  router.get('/status/:signature', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const parsedSig = SolanaTxSignatureSchema.safeParse(req.params.signature);
      if (!parsedSig.success) {
        res.status(400).json({
          error: 'INVALID_SIGNATURE',
          message: 'Invalid Solana transaction signature format',
          details: z.flattenError(parsedSig.error),
        });
        return;
      }
      const height = z
        .string()
        .regex(/^\d+$/)
        .transform(Number)
        .pipe(z.number().int().nonnegative())
        .optional()
        .safeParse(req.query.lastValidBlockHeight);
      if (!height.success) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid lastValidBlockHeight',
        });
        return;
      }
      const status = await fetchSwapTransactionStatus(
        parsedSig.data,
        {
          rpcUrl: options.rpcUrl,
        },
        height.data,
      );
      const response = SafeRouteStatusResponseSchema.parse(status);
      res.status(200).json(response);
    } catch (error) {
      if (error instanceof SolanaRpcStatusError) {
        res.status(502).json({
          error: 'RPC_STATUS_UNAVAILABLE',
          message: error.detail,
        });
        return;
      }
      next(error);
    }
  });

  return router;
}
