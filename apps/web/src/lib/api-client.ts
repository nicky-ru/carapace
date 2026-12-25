import type {
  AssetCatalog,
  GuardVerdict,
  SafeRouteBroadcastResponse,
  SafeRouteBuildRequestInput,
  SafeRouteBuildResponse,
  SafeRouteStatusResponse,
  SolanaGuardRequestInput,
  SolanaGuardResponse,
  SolanaTransactionVersion,
} from '@carapace/schemas';

export class CarapaceApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly verdict?: GuardVerdict | undefined;
  readonly reasonCodes?: readonly string[] | undefined;
  readonly reason?: string | undefined;
  readonly detail?: string | undefined;
  readonly transactionVersion?: SolanaTransactionVersion | undefined;

  constructor(params: {
    readonly code: string;
    readonly status: number;
    readonly message: string;
    readonly verdict?: GuardVerdict | undefined;
    readonly reasonCodes?: readonly string[] | undefined;
    readonly reason?: string | undefined;
    readonly detail?: string | undefined;
    readonly transactionVersion?: SolanaTransactionVersion | undefined;
  }) {
    super(params.message);
    this.name = 'CarapaceApiError';
    this.code = params.code;
    this.status = params.status;
    this.verdict = params.verdict;
    this.reasonCodes = params.reasonCodes;
    this.reason = params.reason;
    this.detail = params.detail;
    this.transactionVersion = params.transactionVersion;
  }
}

interface RawApiErrorBody {
  readonly error?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  readonly verdict?: unknown;
  readonly reasonCodes?: unknown;
  readonly reason?: unknown;
  readonly detail?: unknown;
  readonly transactionVersion?: unknown;
}

async function parseErrorResponse(
  response: Response,
): Promise<CarapaceApiError> {
  let body: RawApiErrorBody = {};
  try {
    body = (await response.json()) as RawApiErrorBody;
  } catch {
    body = {};
  }
  const code =
    typeof body.error === 'string' && body.error.length > 0
      ? body.error
      : typeof body.code === 'string' && body.code.length > 0
        ? body.code
        : `HTTP_${response.status}`;
  const message =
    typeof body.message === 'string' && body.message.length > 0
      ? body.message
      : `Request failed with HTTP ${response.status}.`;
  const verdict =
    typeof body.verdict === 'string'
      ? (body.verdict as GuardVerdict)
      : undefined;
  const reasonCodes = Array.isArray(body.reasonCodes)
    ? body.reasonCodes.filter(
        (item): item is string => typeof item === 'string',
      )
    : undefined;
  const reason =
    typeof body.reason === 'string' && body.reason.length > 0
      ? body.reason
      : undefined;
  const detail =
    typeof body.detail === 'string' && body.detail.length > 0
      ? body.detail
      : undefined;
  const transactionVersion =
    body.transactionVersion === 0 || body.transactionVersion === 1
      ? body.transactionVersion
      : undefined;
  return new CarapaceApiError({
    code,
    status: response.status,
    message,
    verdict,
    reasonCodes,
    reason,
    detail,
    transactionVersion,
  });
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    const msg =
      error instanceof Error && error.message
        ? error.message
        : 'API server unreachable.';
    throw new CarapaceApiError({
      code: 'API_NETWORK_UNAVAILABLE',
      status: 0,
      message: msg,
    });
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return (await response.json()) as T;
}

export function fetchUsdcBalance(wallet: string, signal: AbortSignal) {
  return requestJson<{ amountAtomic: string; frozen: boolean }>(
    '/api/v1/swap/usdc-balance',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallet }),
      signal,
    },
  );
}

export function fetchAssets(): Promise<AssetCatalog> {
  return requestJson<AssetCatalog>('/api/v1/assets');
}

export async function fetchSolanaGuard(
  payload: SolanaGuardRequestInput,
): Promise<SolanaGuardResponse> {
  return requestJson<SolanaGuardResponse>('/api/v1/guard/solana', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function broadcastSignedSwap(payload: {
  readonly signedTransactionBase64: string;
  readonly maxRetries?: number;
  readonly skipPreflight?: boolean | undefined;
}): Promise<SafeRouteBroadcastResponse> {
  return requestJson<SafeRouteBroadcastResponse>('/api/v1/swap/broadcast', {
    signal: AbortSignal.timeout(10000),
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      signedTransactionBase64: payload.signedTransactionBase64,
      maxRetries: payload.maxRetries,
      skipPreflight: payload.skipPreflight ?? false,
    }),
  });
}

export async function fetchSwapStatus(
  signature: string,
  lastValidBlockHeight?: number,
): Promise<SafeRouteStatusResponse> {
  const query =
    lastValidBlockHeight === undefined
      ? ''
      : `?lastValidBlockHeight=${lastValidBlockHeight}`;
  return requestJson<SafeRouteStatusResponse>(
    `/api/v1/swap/status/${encodeURIComponent(signature)}${query}`,
    { signal: AbortSignal.timeout(16000) },
  );
}

export async function buildSafeRouteSwap(
  payload: SafeRouteBuildRequestInput,
  mode: 'live' | 'replay',
): Promise<SafeRouteBuildResponse> {
  return requestJson<SafeRouteBuildResponse>(
    `/api/v1/swap/build?mode=${encodeURIComponent(mode)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}
