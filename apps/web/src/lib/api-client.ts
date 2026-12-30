import type {
  AssetCatalog,
  GuardVerdict,
  PresetsResponse,
  SafeRouteBroadcastResponse,
  SafeRouteBuildRequestInput,
  SafeRouteBuildResponse,
  SafeRoutePreflight,
  SafeRouteStatusResponse,
  SolanaGuardRequestInput,
  SolanaGuardResponse,
  SolanaTransactionVersion,
} from '@carapace/schemas';

export class CarapaceApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly verdict?: GuardVerdict | undefined;
  readonly reasonCode?: string | undefined;
  readonly degradedReasonCodes?: readonly string[] | undefined;
  readonly supportedSettlementAssets?: readonly string[] | undefined;
  readonly supportedIssuers?: readonly string[] | undefined;
  readonly requiresCautionAck?: boolean | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly reasonCodes?: readonly string[] | undefined;
  readonly reason?: string | undefined;
  readonly detail?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly transactionVersion?: SolanaTransactionVersion | undefined;
  readonly inputMint?: string | undefined;
  readonly inputMintSymbol?: string | null | undefined;
  readonly inputMintDecimals?: number | null | undefined;
  readonly preflight?: SafeRoutePreflight | undefined;

  constructor(params: {
    readonly code: string;
    readonly status: number;
    readonly message: string;
    readonly verdict?: GuardVerdict | undefined;
    readonly reasonCode?: string | undefined;
    readonly degradedReasonCodes?: readonly string[] | undefined;
    readonly supportedSettlementAssets?: readonly string[] | undefined;
    readonly supportedIssuers?: readonly string[] | undefined;
    readonly requiresCautionAck?: boolean | undefined;
    readonly retryAfterSeconds?: number | undefined;
    readonly reasonCodes?: readonly string[] | undefined;
    readonly reason?: string | undefined;
    readonly detail?: string | undefined;
    readonly retryable?: boolean | undefined;
    readonly transactionVersion?: SolanaTransactionVersion | undefined;
    readonly inputMint?: string | undefined;
    readonly inputMintSymbol?: string | null | undefined;
    readonly inputMintDecimals?: number | null | undefined;
    readonly preflight?: SafeRoutePreflight | undefined;
  }) {
    super(params.message);
    this.name = 'CarapaceApiError';
    this.code = params.code;
    this.status = params.status;
    this.reasonCode = params.reasonCode;
    this.degradedReasonCodes = params.degradedReasonCodes;
    this.supportedSettlementAssets = params.supportedSettlementAssets;
    this.supportedIssuers = params.supportedIssuers;
    this.requiresCautionAck = params.requiresCautionAck;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.verdict = params.verdict;
    this.reasonCodes = params.reasonCodes;
    this.reason = params.reason;
    this.detail = params.detail;
    this.retryable = params.retryable;
    this.transactionVersion = params.transactionVersion;
    this.inputMint = params.inputMint;
    this.inputMintSymbol = params.inputMintSymbol;
    this.inputMintDecimals = params.inputMintDecimals;
    this.preflight = params.preflight;
  }
}

interface RawApiErrorBody {
  readonly reasonCode?: unknown;
  readonly degradedReasonCodes?: unknown;
  readonly supportedSettlementAssets?: unknown;
  readonly supportedIssuers?: unknown;
  readonly requiresCautionAck?: unknown;
  readonly retryAfterSeconds?: unknown;
  readonly error?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  readonly verdict?: unknown;
  readonly reasonCodes?: unknown;
  readonly reason?: unknown;
  readonly detail?: unknown;
  readonly retryable?: unknown;
  readonly transactionVersion?: unknown;
  readonly inputMint?: unknown;
  readonly inputMintSymbol?: unknown;
  readonly inputMintDecimals?: unknown;
  readonly preflight?: unknown;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === 'boolean';
}

function parseIntermediateAtas(
  value: unknown,
): SafeRoutePreflight['intermediateAtasCreated'] {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parsed: NonNullable<SafeRoutePreflight['intermediateAtasCreated']> = [];
  for (const item of value) {
    if (
      item !== null &&
      typeof item === 'object' &&
      'address' in item &&
      typeof item.address === 'string' &&
      'mint' in item &&
      typeof item.mint === 'string' &&
      'rentLamports' in item &&
      typeof item.rentLamports === 'string'
    ) {
      parsed.push({
        address: item.address,
        mint: item.mint,
        rentLamports: item.rentLamports,
      });
    }
  }
  return parsed;
}

function parseSafeRoutePreflight(raw: unknown): SafeRoutePreflight | undefined {
  if (raw === null || typeof raw !== 'object') {
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  const outputTokenProgram = r.outputTokenProgram;
  if (
    outputTokenProgram !== 'spl-token' &&
    outputTokenProgram !== 'token-2022' &&
    outputTokenProgram !== 'unknown'
  ) {
    return undefined;
  }
  if (
    !isNullableString(r.outputAtaAddress) ||
    !isNullableBoolean(r.outputAtaExists) ||
    typeof r.outputAtaInstructionAdded !== 'boolean' ||
    !isNullableString(r.walletSolLamports) ||
    typeof r.estimatedAtaRentLamports !== 'string' ||
    typeof r.estimatedNetworkFeeLamports !== 'string' ||
    typeof r.minimumRequiredLamports !== 'string' ||
    !isNullableBoolean(r.hasSufficientSol) ||
    !isNullableString(r.inputAtaAddress) ||
    !isNullableString(r.walletInputBalanceAtomic) ||
    typeof r.requiredInputAmountAtomic !== 'string' ||
    !isNullableBoolean(r.hasSufficientInputBalance)
  ) {
    return undefined;
  }
  const intermediateAtasCreated = parseIntermediateAtas(
    r.intermediateAtasCreated,
  );
  const estimatedIntermediateAtaRentLamports =
    typeof r.estimatedIntermediateAtaRentLamports === 'string'
      ? r.estimatedIntermediateAtaRentLamports
      : undefined;
  return {
    outputAtaAddress: r.outputAtaAddress,
    outputAtaExists: r.outputAtaExists,
    outputAtaInstructionAdded: r.outputAtaInstructionAdded,
    outputTokenProgram,
    walletSolLamports: r.walletSolLamports,
    ...(intermediateAtasCreated !== undefined
      ? { intermediateAtasCreated }
      : {}),
    ...(estimatedIntermediateAtaRentLamports !== undefined
      ? { estimatedIntermediateAtaRentLamports }
      : {}),
    estimatedAtaRentLamports: r.estimatedAtaRentLamports,
    estimatedNetworkFeeLamports: r.estimatedNetworkFeeLamports,
    minimumRequiredLamports: r.minimumRequiredLamports,
    hasSufficientSol: r.hasSufficientSol,
    inputAtaAddress: r.inputAtaAddress,
    walletInputBalanceAtomic: r.walletInputBalanceAtomic,
    requiredInputAmountAtomic: r.requiredInputAmountAtomic,
    hasSufficientInputBalance: r.hasSufficientInputBalance,
  };
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : undefined;
}

function policyFields(body: RawApiErrorBody, response: Response) {
  const retry =
    body.retryAfterSeconds ?? Number(response.headers.get('Retry-After'));
  return {
    reasonCode:
      typeof body.reasonCode === 'string' ? body.reasonCode : undefined,
    degradedReasonCodes: strings(body.degradedReasonCodes),
    supportedSettlementAssets: strings(body.supportedSettlementAssets),
    supportedIssuers: strings(body.supportedIssuers),
    requiresCautionAck:
      typeof body.requiresCautionAck === 'boolean'
        ? body.requiresCautionAck
        : undefined,
    retryAfterSeconds:
      typeof retry === 'number' && Number.isSafeInteger(retry) && retry > 0
        ? retry
        : undefined,
  };
}

async function parseErrorResponse(
  response: Response,
): Promise<CarapaceApiError> {
  let body: RawApiErrorBody = {};
  try {
    body = (await response.json()) ?? {};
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
  const reasonCodes = strings(body.reasonCodes);
  const reason =
    typeof body.reason === 'string' && body.reason.length > 0
      ? body.reason
      : undefined;
  const detail =
    typeof body.detail === 'string' && body.detail.length > 0
      ? body.detail
      : undefined;
  const retryable =
    typeof body.retryable === 'boolean' ? body.retryable : undefined;
  const transactionVersion =
    body.transactionVersion === 0 || body.transactionVersion === 1
      ? body.transactionVersion
      : undefined;
  const inputMint =
    typeof body.inputMint === 'string' && body.inputMint.length > 0
      ? body.inputMint
      : undefined;
  const inputMintSymbol = isNullableString(body.inputMintSymbol)
    ? body.inputMintSymbol
    : undefined;
  const inputMintDecimals =
    body.inputMintDecimals === null ||
    (typeof body.inputMintDecimals === 'number' &&
      Number.isInteger(body.inputMintDecimals))
      ? body.inputMintDecimals
      : undefined;
  const preflight = parseSafeRoutePreflight(body.preflight);
  return new CarapaceApiError({
    code,
    status: response.status,
    ...policyFields(body, response),
    message,
    verdict,
    reasonCodes,
    reason,
    detail,
    retryable,
    transactionVersion,
    inputMint,
    inputMintSymbol,
    inputMintDecimals,
    preflight,
  });
}

async function request(url: string, init?: RequestInit): Promise<Response> {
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

  return response;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  return (await request(url, init)).json() as Promise<T>;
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

export async function fetchAssets() {
  const response = await request('/api/v1/assets');
  const assets = (await response.json()) as AssetCatalog;
  if (!Array.isArray(assets) || !assets.length)
    throw new Error('Catalog unavailable');
  return {
    assets,
    partial: response.headers.get('X-Registry-Status') !== 'complete',
  };
}

export function fetchPresets() {
  return requestJson<PresetsResponse>('/api/v1/presets?mode=live');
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
