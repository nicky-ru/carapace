import type { SafeRouteStatusResponse } from '@carapace/schemas';
import { describe, expect, it, vi } from 'vitest';
import {
  CarapaceApiError,
  broadcastSignedSwap,
  fetchSwapStatus,
} from './api-client.js';
import {
  outcomeFromTerminalStatus,
  submitAndConfirmSwap,
} from './swap-confirmation.js';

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

const absent = makeStatus({
  state: 'not_found',
  finalizedBlockHeight: 99,
  slot: null,
  confirmationStatus: null,
});
const expired = makeStatus({
  ...absent,
  state: 'expired',
  finalizedBlockHeight: 101,
});
const base = {
  signedTransactionBase64: 'A'.repeat(128),
  expectedSignature: SIG,
  lastValidBlockHeight: 100,
  sleepFn: async () => undefined,
  pollDelaysMs: [5000, 7000, 5000],
};
function afterCheck(next: () => Promise<SafeRouteStatusResponse>) {
  return vi.fn(() => next()).mockResolvedValueOnce(absent);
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
      lastValidBlockHeight: 100,
      broadcastFn,
      statusFn: afterCheck(statusFn),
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
      lastValidBlockHeight: 100,
      broadcastFn,
      statusFn: afterCheck(statusFn),
      sleepFn: async () => undefined,
      pollDelaysMs: [10],
    });

    expect(broadcastFn).toHaveBeenCalledOnce();
    expect(outcome.status).toBe('confirmed');
  });

  it('returns failed when status reports an on-chain error', async () => {
    const outcome = await submitAndConfirmSwap({
      signedTransactionBase64: 'A'.repeat(128),
      expectedSignature: SIG,
      lastValidBlockHeight: 100,
      broadcastFn: async () => ({ signature: SIG, explorerUrl: EXPLORER }),
      statusFn: afterCheck(async () =>
        makeStatus({
          state: 'failed',
          confirmationStatus: 'confirmed',
          err: '{"Custom":6001}',
          reason: 'SLIPPAGE_TOLERANCE_EXCEEDED',
        }),
      ),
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
      lastValidBlockHeight: 100,
      broadcastFn: async () => {
        throw new CarapaceApiError({
          code: 'RPC_BROADCAST_REJECTED',
          status: 502,
          message: 'Insufficient funds',
          reason: 'INSUFFICIENT_FUNDS',
          detail: 'custom 6024',
        });
      },
      statusFn: afterCheck(statusFn),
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
      lastValidBlockHeight: 100,
      broadcastFn: async () => ({ signature: SIG, explorerUrl: EXPLORER }),
      statusFn: afterCheck(async () => makeStatus({ state: 'pending' })),
      sleepFn: async () => undefined,
      pollDelaysMs: [10, 10],
    });

    expect(outcome.status).toBe('uncertain');
    expect(outcome.signature).toBe(SIG);
  });

  it('stops before sending when wallet review outlasts the blockhash', async () => {
    const broadcastFn = vi.fn();
    expect(
      (
        await submitAndConfirmSwap({
          ...base,
          broadcastFn,
          statusFn: async () => expired,
        })
      ).status,
    ).toBe('expired');
    expect(broadcastFn).not.toHaveBeenCalled();
  });
  it('resends identical bytes only twice then resolves expiry', async () => {
    const broadcastFn = vi.fn(async () => ({
      signature: SIG,
      explorerUrl: EXPLORER,
    }));
    const statusFn = vi
      .fn(async () => expired)
      .mockResolvedValueOnce(absent)
      .mockResolvedValueOnce(absent)
      .mockResolvedValueOnce(absent);
    expect(
      (await submitAndConfirmSwap({ ...base, broadcastFn, statusFn })).status,
    ).toBe('expired');
    expect(statusFn).toHaveBeenCalledWith(SIG, 100);
    expect(broadcastFn).toHaveBeenCalledTimes(3);
    for (const attempt of [1, 2, 3])
      expect(broadcastFn).toHaveBeenNthCalledWith(attempt, {
        signedTransactionBase64: base.signedTransactionBase64,
        skipPreflight: false,
        maxRetries: 5,
      });
  });
  it('never resends after processing even if a later read misses the signature', async () => {
    const broadcastFn = vi.fn(async () => ({
      signature: SIG,
      explorerUrl: EXPLORER,
    }));
    const statusFn = vi
      .fn(async () => makeStatus({ state: 'confirmed' }))
      .mockResolvedValueOnce(absent)
      .mockResolvedValueOnce(makeStatus({}))
      .mockResolvedValueOnce(absent);
    expect(
      (await submitAndConfirmSwap({ ...base, broadcastFn, statusFn })).status,
    ).toBe('confirmed');
    expect(broadcastFn).toHaveBeenCalledOnce();
  });
  it('keeps a timed out submission unresolved during a status outage', async () => {
    const broadcastFn = vi.fn().mockRejectedValue(new Error('timeout'));
    const statusFn = afterCheck(async () => {
      throw new Error('offline');
    });
    expect(
      (await submitAndConfirmSwap({ ...base, broadcastFn, statusFn })).status,
    ).toBe('uncertain');
    expect(broadcastFn).toHaveBeenCalledOnce();
  });
  it('does not adopt a mismatched relay signature', async () => {
    const broadcastFn = vi.fn(async () => ({
      signature: '6'.repeat(88),
      explorerUrl: EXPLORER,
    }));
    expect(
      await submitAndConfirmSwap({
        ...base,
        broadcastFn,
        statusFn: async () => absent,
      }),
    ).toMatchObject({ status: 'uncertain', signature: SIG });
    expect(broadcastFn).toHaveBeenCalledOnce();
  });
});

it('keeps manual checks locked on a history miss until expiry is verified', () => {
  expect(outcomeFromTerminalStatus(absent)).toBeNull();
  expect(outcomeFromTerminalStatus(expired)?.status).toBe('expired');
});

it('never sends when the pre-submit check fails', async () => {
  const broadcastFn = vi.fn();
  await expect(
    submitAndConfirmSwap({
      ...base,
      broadcastFn,
      statusFn: vi.fn().mockRejectedValue(new Error('offline')),
    }),
  ).rejects.toThrow('Nothing was submitted');
  expect(broadcastFn).not.toHaveBeenCalled();
});

it.each([
  '4WFryyGVvrGvZfRrp5Km4Cdadq5cPUtow8S9RSTXBRATR7xU2xRoTqkte1idiSUdDsRbAYgBdTso2NvWtZ6QcjW9',
  '5NJQNriwxi9G4JaDo3GxqJaKaYgrFdvg2qbvL91vXwDkeHxJpVVrh8u6canXQSQQW99s8zas9UruQMLjBnZKAznJ',
])(
  'resolves an unlanded issue #48 signature through the web API client (%s)',
  async (signature) => {
    const explorerUrl = `https://solscan.io/tx/${signature}`;
    const missing = () => Response.json({ ...absent, signature, explorerUrl });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(Response.json({ signature, explorerUrl }))
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(
        Response.json({ ...expired, signature, explorerUrl }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const outcome = await submitAndConfirmSwap({
      ...base,
      expectedSignature: signature,
      broadcastFn: broadcastSignedSwap,
      statusFn: fetchSwapStatus,
      pollDelaysMs: [1000, 2000],
    });
    expect(outcome.status).toBe('expired');
    const statusPath = `/api/v1/swap/status/${signature}?lastValidBlockHeight=100`;
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      statusPath,
      '/api/v1/swap/broadcast',
      statusPath,
      statusPath,
    ]);
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toEqual({
      signedTransactionBase64: base.signedTransactionBase64,
      skipPreflight: false,
      maxRetries: 5,
    });
  },
);
