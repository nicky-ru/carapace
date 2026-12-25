import type {
  RpcBroadcastRejectReason,
  SafeRouteBroadcastResponse,
  SafeRouteStatusResponse,
} from '@carapace/schemas';
import { CarapaceApiError } from './api-client.js';

const DEFAULT_CONFIRMATION_POLL_DELAYS_MS: readonly number[] = [
  1_000,
  2_000,
  2_000,
  3_000,
  4_000,
  ...Array<number>(18).fill(5_000),
];

export type SwapConfirmationOutcome =
  | {
      readonly status: 'expired';
      readonly signature: string;
      readonly explorerUrl: string;
    }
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

export function outcomeFromTerminalStatus(
  status: SafeRouteStatusResponse,
): SwapConfirmationOutcome | null {
  if (status.state === 'expired')
    return {
      status: 'expired',
      signature: status.signature,
      explorerUrl: status.explorerUrl,
    };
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

interface Submission {
  readonly signedTransactionBase64: string;
  readonly expectedSignature: string;
  readonly lastValidBlockHeight: number;
  readonly broadcastFn: (payload: {
    readonly signedTransactionBase64: string;
    readonly skipPreflight: boolean;
    readonly maxRetries: number;
  }) => Promise<SafeRouteBroadcastResponse>;
  readonly statusFn: (
    signature: string,
    height: number,
  ) => Promise<SafeRouteStatusResponse>;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly pollDelaysMs?: readonly number[];
}

async function check(params: Submission) {
  try {
    const status = await params.statusFn(
      params.expectedSignature,
      params.lastValidBlockHeight,
    );
    return status.signature === params.expectedSignature ? status : null;
  } catch {
    return null;
  }
}

async function relay(params: Submission) {
  try {
    const result = await params.broadcastFn({
      signedTransactionBase64: params.signedTransactionBase64,
      skipPreflight: false,
      maxRetries: 5,
    });
    return result.signature === params.expectedSignature
      ? 'accepted'
      : 'mismatch';
  } catch (error) {
    if (
      error instanceof CarapaceApiError &&
      error.code === 'RPC_BROADCAST_REJECTED' &&
      error.reason !== undefined
    )
      return error;
    return 'unknown';
  }
}

export async function submitAndConfirmSwap(
  params: Submission,
): Promise<SwapConfirmationOutcome> {
  const signature = params.expectedSignature;
  const explorerUrl = buildExplorerUrl(signature);
  const sleep = params.sleepFn ?? defaultSleep;
  let status = await check(params);
  const initial = status && outcomeFromTerminalStatus(status);
  if (initial) return initial;
  if (!status || status.finalizedBlockHeight === undefined) {
    throw new Error(
      'Cannot verify transaction lifetime. Nothing was submitted. Rebuild and try again.',
    );
  }
  let canResend = status.state === 'not_found';
  if (canResend) {
    const result = await relay(params);
    if (result instanceof CarapaceApiError)
      return {
        status: 'rejected',
        signature,
        explorerUrl,
        reason: result.reason,
        technical: result.detail ?? result.message,
      };
    if (result === 'mismatch') canResend = false;
  }
  const retries = [5000, 12000];
  let elapsed = 0;
  for (const delay of params.pollDelaysMs ??
    DEFAULT_CONFIRMATION_POLL_DELAYS_MS) {
    await sleep(delay);
    elapsed += delay;
    status = await check(params);
    if (!status) continue;
    const terminal = outcomeFromTerminalStatus(status);
    if (terminal) return terminal;
    if (status.state !== 'not_found') canResend = false;
    if (
      canResend &&
      retries[0] !== undefined &&
      elapsed >= retries[0] &&
      status.finalizedBlockHeight !== undefined &&
      status.finalizedBlockHeight <= params.lastValidBlockHeight
    ) {
      retries.shift();
      // A rejected resend cannot rule out the original landing.
      const result = await relay(params);
      if (result instanceof CarapaceApiError || result === 'mismatch')
        canResend = false;
    }
  }
  return {
    status: 'uncertain',
    signature,
    explorerUrl,
    message: !status
      ? 'Verification unavailable. Check the signature before retrying.'
      : status.state === 'pending'
        ? 'Transaction processed. Waiting for confirmation.'
        : 'Submission unverified. Check this signature before retrying.',
  };
}
