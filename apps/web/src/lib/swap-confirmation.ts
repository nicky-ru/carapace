import type {
  RpcBroadcastRejectReason,
  SafeRouteBroadcastResponse,
  SafeRouteStatusResponse,
} from '@carapace/schemas';
import { CarapaceApiError } from './api-client.js';

const DEFAULT_CONFIRMATION_POLL_DELAYS_MS: readonly number[] = [
  1_000, 1_500, 2_000, 2_500, 3_000, 4_000, 4_000, 5_000, 5_000, 5_000,
];

export type SwapConfirmationOutcome =
  | {
      readonly status: 'confirmed';
      readonly signature: string;
      readonly explorerUrl: string;
      readonly confirmationStatus: 'confirmed' | 'finalized';
      readonly slot: number | null;
      readonly transactionVersion: 'legacy' | 0 | 1 | null;
    }
  | {
      readonly status: 'failed';
      readonly signature: string;
      readonly explorerUrl: string;
      readonly err: string | null;
      readonly reason: RpcBroadcastRejectReason | null;
    }
  | {
      readonly status: 'rejected';
      readonly signature: string;
      readonly explorerUrl: string;
      readonly reason: string | undefined;
      readonly technical: string;
    }
  | {
      readonly status: 'uncertain';
      readonly signature: string;
      readonly explorerUrl: string;
      readonly message: string;
    };

function buildExplorerUrl(signature: string): string {
  return `https://solscan.io/tx/${signature}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function safeCheckStatus(
  statusFn: (signature: string) => Promise<SafeRouteStatusResponse>,
  signature: string,
): Promise<SafeRouteStatusResponse | null> {
  try {
    return await statusFn(signature);
  } catch {
    return null;
  }
}

function outcomeFromTerminalStatus(
  status: SafeRouteStatusResponse,
): SwapConfirmationOutcome | null {
  if (
    (status.state === 'confirmed' || status.state === 'finalized') &&
    status.err === null
  ) {
    return {
      status: 'confirmed',
      signature: status.signature,
      explorerUrl: status.explorerUrl,
      confirmationStatus: status.state,
      slot: status.slot,
      transactionVersion: status.transactionVersion,
    };
  }
  if (status.state === 'failed') {
    return {
      status: 'failed',
      signature: status.signature,
      explorerUrl: status.explorerUrl,
      err: status.err,
      reason: status.reason,
    };
  }
  return null;
}

async function pollUntilTerminal(params: {
  readonly signature: string;
  readonly explorerUrl: string;
  readonly statusFn: (signature: string) => Promise<SafeRouteStatusResponse>;
  readonly sleepFn: (ms: number) => Promise<void>;
  readonly pollDelaysMs: readonly number[];
}): Promise<SwapConfirmationOutcome> {
  for (const delayMs of params.pollDelaysMs) {
    await params.sleepFn(delayMs);
    const status = await safeCheckStatus(params.statusFn, params.signature);
    if (!status) {
      continue;
    }
    const terminal = outcomeFromTerminalStatus(status);
    if (terminal) {
      return terminal;
    }
  }
  return {
    status: 'uncertain',
    signature: params.signature,
    explorerUrl: params.explorerUrl,
    message:
      'Transaction broadcast result is still pending confirmation. Check this signature before retrying so you do not submit a duplicate swap.',
  };
}

export async function submitAndConfirmSwap(params: {
  readonly signedTransactionBase64: string;
  readonly expectedSignature: string;
  readonly broadcastFn: (payload: {
    readonly signedTransactionBase64: string;
    readonly skipPreflight: boolean;
  }) => Promise<SafeRouteBroadcastResponse>;
  readonly statusFn: (signature: string) => Promise<SafeRouteStatusResponse>;
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
  readonly pollDelaysMs?: readonly number[] | undefined;
}): Promise<SwapConfirmationOutcome> {
  const sleepFn = params.sleepFn ?? defaultSleep;
  const pollDelaysMs =
    params.pollDelaysMs ?? DEFAULT_CONFIRMATION_POLL_DELAYS_MS;
  const expectedExplorerUrl = buildExplorerUrl(params.expectedSignature);

  let signature = params.expectedSignature;
  let explorerUrl = expectedExplorerUrl;

  try {
    const broadcast = await params.broadcastFn({
      signedTransactionBase64: params.signedTransactionBase64,
      skipPreflight: false,
    });
    signature = broadcast.signature;
    explorerUrl = broadcast.explorerUrl;
  } catch (error) {
    const isClassifiedReject =
      error instanceof CarapaceApiError &&
      error.code === 'RPC_BROADCAST_REJECTED' &&
      error.reason !== undefined;
    const technical =
      error instanceof CarapaceApiError && error.detail
        ? error.detail
        : error instanceof Error
          ? error.message
          : 'RPC broadcast rejected';

    if (isClassifiedReject) {
      return {
        status: 'rejected',
        signature: params.expectedSignature,
        explorerUrl: expectedExplorerUrl,
        reason: error.reason,
        technical,
      };
    }

    const checked = await safeCheckStatus(
      params.statusFn,
      params.expectedSignature,
    );
    if (checked) {
      const terminal = outcomeFromTerminalStatus(checked);
      if (terminal) {
        return terminal;
      }
      if (checked.state === 'pending') {
        return pollUntilTerminal({
          signature: params.expectedSignature,
          explorerUrl: checked.explorerUrl,
          statusFn: params.statusFn,
          sleepFn,
          pollDelaysMs,
        });
      }
      if (
        checked.state === 'not_found' &&
        error instanceof CarapaceApiError &&
        error.code === 'RPC_BROADCAST_REJECTED'
      ) {
        return {
          status: 'rejected',
          signature: params.expectedSignature,
          explorerUrl: expectedExplorerUrl,
          reason: error.reason,
          technical,
        };
      }
    }

    return {
      status: 'uncertain',
      signature: params.expectedSignature,
      explorerUrl: expectedExplorerUrl,
      message:
        'Broadcast outcome is uncertain (network or RPC timeout). Check the existing signature before retrying.',
    };
  }

  return pollUntilTerminal({
    signature,
    explorerUrl,
    statusFn: params.statusFn,
    sleepFn,
    pollDelaysMs,
  });
}
