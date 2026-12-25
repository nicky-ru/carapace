import type { SafeRouteStatusResponse } from '@carapace/schemas';
import { describe, expect, it, vi } from 'vitest';
import { CarapaceApiError } from './api-client.js';
import { submitAndConfirmSwap } from './swap-confirmation.js';

const SIG = '5'.repeat(88);
const EXPLORER = `https://solscan.io/tx/${SIG}`;

function makeStatus(
  overrides: Partial<SafeRouteStatusResponse>,
): SafeRouteStatusResponse {
  return {
    signature: SIG,
    state: 'pending',
    confirmationStatus: 'processed',
    slot: 500_000,
    transactionVersion: 1,
    err: null,
    reason: null,
    explorerUrl: EXPLORER,
    ...overrides,
  };
}

describe('submitAndConfirmSwap', () => {
  it('broadcasts with skipPreflight: false and confirms only at confirmed/finalized with no error', async () => {
    const broadcastFn = vi.fn(async (payload: { skipPreflight: boolean }) => {
      expect(payload.skipPreflight).toBe(false);
      return { signature: SIG, explorerUrl: EXPLORER };
    });
    const statusFn = vi
      .fn<() => Promise<SafeRouteStatusResponse>>()
      .mockResolvedValueOnce(makeStatus({ state: 'pending' }))
      .mockResolvedValueOnce(
        makeStatus({ state: 'confirmed', confirmationStatus: 'confirmed' }),
      );
    const sleepFn = vi.fn(async () => undefined);

    const outcome = await submitAndConfirmSwap({
      signedTransactionBase64: 'A'.repeat(128),
      expectedSignature: SIG,
      broadcastFn,
      statusFn,
      sleepFn,
      pollDelaysMs: [10, 10, 10],
    });

    expect(broadcastFn).toHaveBeenCalledTimes(1);
    expect(statusFn).toHaveBeenCalledTimes(2);
    expect(outcome).toEqual({
      status: 'confirmed',
      signature: SIG,
      explorerUrl: EXPLORER,
      confirmationStatus: 'confirmed',
      slot: 500_000,
      transactionVersion: 1,
    });
  });

  it('checks the existing signature on uncertain broadcast failure and recovers confirmed', async () => {
    const broadcastFn = vi.fn(async () => {
      throw new CarapaceApiError({
        code: 'API_NETWORK_UNAVAILABLE',
        status: 0,
        message: 'timeout',
      });
    });
    const statusFn = vi.fn(async () =>
      makeStatus({ state: 'finalized', confirmationStatus: 'finalized' }),
    );

    const outcome = await submitAndConfirmSwap({
      signedTransactionBase64: 'A'.repeat(128),
      expectedSignature: SIG,
      broadcastFn,
      statusFn,
      sleepFn: async () => undefined,
      pollDelaysMs: [10],
    });

    expect(statusFn).toHaveBeenCalledWith(SIG);
    expect(outcome.status).toBe('confirmed');
  });

  it('returns failed when status reports an on-chain error', async () => {
    const outcome = await submitAndConfirmSwap({
      signedTransactionBase64: 'A'.repeat(128),
      expectedSignature: SIG,
      broadcastFn: async () => ({ signature: SIG, explorerUrl: EXPLORER }),
      statusFn: async () =>
        makeStatus({
          state: 'failed',
          confirmationStatus: 'confirmed',
          err: '{"Custom":6001}',
          reason: 'SLIPPAGE_TOLERANCE_EXCEEDED',
        }),
      sleepFn: async () => undefined,
      pollDelaysMs: [10],
    });

    expect(outcome).toEqual({
      status: 'failed',
      signature: SIG,
      explorerUrl: EXPLORER,
      err: '{"Custom":6001}',
      reason: 'SLIPPAGE_TOLERANCE_EXCEEDED',
    });
  });

  it('returns rejected immediately on classified RPC_BROADCAST_REJECTED', async () => {
    const statusFn = vi.fn();
    const outcome = await submitAndConfirmSwap({
      signedTransactionBase64: 'A'.repeat(128),
      expectedSignature: SIG,
      broadcastFn: async () => {
        throw new CarapaceApiError({
          code: 'RPC_BROADCAST_REJECTED',
          status: 502,
          message: 'Insufficient funds',
          reason: 'INSUFFICIENT_FUNDS',
          detail: 'custom 6024',
        });
      },
      statusFn,
      sleepFn: async () => undefined,
      pollDelaysMs: [10],
    });

    expect(statusFn).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      status: 'rejected',
      reason: 'INSUFFICIENT_FUNDS',
    });
  });

  it('returns uncertain when polling exhausts without confirmed/finalized', async () => {
    const outcome = await submitAndConfirmSwap({
      signedTransactionBase64: 'A'.repeat(128),
      expectedSignature: SIG,
      broadcastFn: async () => ({ signature: SIG, explorerUrl: EXPLORER }),
      statusFn: async () => makeStatus({ state: 'pending' }),
      sleepFn: async () => undefined,
      pollDelaysMs: [10, 10],
    });

    expect(outcome.status).toBe('uncertain');
    expect(outcome.signature).toBe(SIG);
  });
});
