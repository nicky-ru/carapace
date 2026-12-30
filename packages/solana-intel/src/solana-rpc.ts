import {
  type FlagSeverity,
  type RpcBroadcastRejectReason,
  type SafeRouteStatusResponse,
  type Token2022ExtensionSummary,
  WSOL_MINT,
} from '@carapace/schemas';
import { z } from 'zod';
import {
  computeTop10ConcentrationBps,
  parseAtomicBigInt,
} from './bigint-math.js';
import {
  broadcastRejectSummary,
  classifyRpcBroadcastError,
} from './broadcast-error.js';

export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
export const SPL_TOKEN_PROGRAM_ID =
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID =
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const DEFAULT_SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com';

const DEFAULT_TIMEOUT_MS = 4_500;

export interface ParsedScaledUiAmountConfig {
  readonly authority: string | null;
  readonly multiplier: string | null;
  readonly newMultiplier: string | null;
  readonly newMultiplierEffectiveTimestamp: number | null;
}

export interface ParsedSolanaMintAccount {
  readonly exists: boolean;
  readonly isMint: boolean;
  readonly degraded: boolean;
  readonly slot: number | null;
  readonly accountOwner: string | null;
  readonly accountType: string | null;
  readonly tokenProgram: 'spl-token' | 'token-2022' | 'unknown';
  readonly decimals: number;
  readonly supplyAtomic: string;
  readonly supplyBigInt: bigint;
  readonly mintAuthority: string | null;
  readonly mintAuthorityActive: boolean;
  readonly freezeAuthority: string | null;
  readonly freezeAuthorityActive: boolean;
  readonly token2022Extensions: readonly Token2022ExtensionSummary[];
  readonly scaledUiAmountConfig: ParsedScaledUiAmountConfig | null;
  readonly metadataUri: string | null;
  readonly sourceUrl: string;
}

export interface LargestAccountBalance {
  readonly address: string;
  readonly amount: bigint;
}

export interface ParsedLargestAccounts {
  readonly slot?: number | null;
  readonly observedAt?: string | null;
  readonly top10ConcentrationBps: number | null;
  readonly top1ConcentrationBps: number | null;
  readonly accountCount: number;
  readonly excludedPoolAccountCount: number;
  readonly rawAccounts: readonly LargestAccountBalance[];
  readonly degraded: boolean;
}

export interface SolanaBlockhashInfo {
  readonly blockhash: string;
  readonly lastValidBlockHeight: number;
  readonly slot: number;
}

export interface SolanaRpcOptions {
  readonly rpcUrl?: string | undefined;
  readonly fallbackRpcUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly minContextSlot?: number | undefined;
  readonly now?: (() => number) | undefined;
}

const rawExtensionSchema = z
  .object({
    extension: z.string().min(1),
    state: z.unknown().optional(),
  })
  .passthrough();

const rawMintInfoSchema = z
  .object({
    decimals: z.number().int().min(0).max(18),
    supply: z.union([z.string(), z.number()]),
    mintAuthority: z.string().nullable().optional(),
    freezeAuthority: z.string().nullable().optional(),
    isInitialized: z.boolean().optional(),
    extensions: z.array(rawExtensionSchema).optional(),
  })
  .passthrough();

const rawParsedAccountDataSchema = z
  .object({
    program: z.string().optional(),
    parsed: z
      .object({
        type: z.string().optional(),
        info: z.unknown().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const rawAccountInfoResponseSchema = z
  .object({
    jsonrpc: z.string().optional(),
    result: z
      .object({
        context: z
          .object({
            slot: z.number().int().nonnegative().optional(),
          })
          .passthrough()
          .optional(),
        value: z
          .object({
            owner: z.string(),
            data: z.unknown(),
          })
          .passthrough()
          .nullable(),
      })
      .passthrough()
      .optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

const rawLargestAccountsResponseSchema = z
  .object({
    jsonrpc: z.string().optional(),
    result: z
      .object({
        value: z.array(
          z
            .object({
              address: z.string(),
              amount: z.union([z.string(), z.number()]),
            })
            .passthrough(),
        ),
      })
      .passthrough()
      .optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

const rawLatestBlockhashResponseSchema = z
  .object({
    result: z
      .object({
        context: z
          .object({
            slot: z.number().int().nonnegative(),
          })
          .passthrough()
          .optional(),
        value: z
          .object({
            blockhash: z.string().min(1),
            lastValidBlockHeight: z.number().int().nonnegative(),
          })
          .passthrough(),
      })
      .passthrough()
      .optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

const rawTokenAccountInfoResponseSchema = z
  .object({
    result: z
      .object({
        value: z
          .object({
            owner: z.string(),
            data: z
              .object({
                parsed: z
                  .object({
                    type: z.string().optional(),
                    info: z
                      .object({
                        state: z.string().optional(),
                      })
                      .passthrough()
                      .optional(),
                  })
                  .passthrough()
                  .optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .nullable(),
      })
      .passthrough()
      .optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

function asMultiplierString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value.toString();
  }
  return asNullableString(value);
}

function asOptionalUnixTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function decodePermanentDelegate(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const delegate = asNullableString(state?.delegate);
  return {
    type: 'permanentDelegate',
    risk: delegate !== null ? 'CRITICAL' : 'INFO',
    details: { delegate },
  };
}

function decodeTransferHook(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const authority = asNullableString(state?.authority);
  const programId = asNullableString(state?.programId);
  const active = programId !== null;
  return {
    type: 'transferHook',
    risk: active ? 'CRITICAL' : 'INFO',
    details: {
      authority,
      programId,
      active,
    },
  };
}

function decodeTransferFeeConfig(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const newer = asRecord(state?.newerTransferFee);
  const rawBps = newer?.transferFeeBasisPoints;
  const parsedBps =
    typeof rawBps === 'number' && Number.isSafeInteger(rawBps) && rawBps >= 0
      ? rawBps
      : typeof rawBps === 'string' && /^\d+$/.test(rawBps)
        ? Number.parseInt(rawBps, 10)
        : 0;
  const transferFeeConfigAuthority = asNullableString(
    state?.transferFeeConfigAuthority,
  );
  const withdrawWithheldAuthority = asNullableString(
    state?.withdrawWithheldAuthority,
  );
  const mutable = transferFeeConfigAuthority !== null;

  let risk: FlagSeverity = 'INFO';
  if (parsedBps > 500) {
    risk = 'CRITICAL';
  } else if (parsedBps > 100) {
    risk = 'HIGH';
  } else if (parsedBps > 0 || mutable) {
    risk = 'MEDIUM';
  }

  return {
    type: 'transferFeeConfig',
    risk,
    details: {
      transferFeeBasisPoints: parsedBps,
      transferFeeConfigAuthority,
      withdrawWithheldAuthority,
      mutable,
    },
  };
}

function decodeDefaultAccountState(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const accountState = asNullableString(state?.accountState);
  return {
    type: 'defaultAccountState',
    risk: accountState === 'frozen' ? 'CRITICAL' : 'INFO',
    details: { accountState },
  };
}

function decodePausable(
  extName: string,
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const authority = asNullableString(state?.authority);
  const paused = state?.paused === true;
  const risk: FlagSeverity = paused
    ? 'CRITICAL'
    : authority !== null
      ? 'MEDIUM'
      : 'INFO';
  return {
    type: extName,
    risk,
    details: { authority, paused },
  };
}

function decodeMintCloseAuthority(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const closeAuthority =
    asNullableString(state?.closeAuthority) ??
    asNullableString(state?.authority);
  return {
    type: 'mintCloseAuthority',
    risk: closeAuthority !== null ? 'MEDIUM' : 'INFO',
    details: { closeAuthority },
  };
}

function decodeConfidentialTransferMint(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const authority = asNullableString(state?.authority);
  const autoApproveNewAccounts = state?.autoApproveNewAccounts === true;
  const auditorElgamalPubkey = asNullableString(state?.auditorElgamalPubkey);
  return {
    type: 'confidentialTransferMint',
    risk: autoApproveNewAccounts ? 'MEDIUM' : 'HIGH',
    details: {
      authority,
      autoApproveNewAccounts,
      auditorElgamalPubkey,
    },
  };
}

function decodeConfidentialTransferFeeConfig(
  state: Record<string, unknown> | null,
): Token2022ExtensionSummary {
  const authority = asNullableString(state?.authority);
  const withdrawWithheldAuthorityElgamalPubkey = asNullableString(
    state?.withdrawWithheldAuthorityElgamalPubkey,
  );
  const harvestToMintEnabled = state?.harvestToMintEnabled === true;
  return {
    type: 'confidentialTransferFeeConfig',
    risk: 'MEDIUM',
    details: {
      authority,
      withdrawWithheldAuthorityElgamalPubkey,
      harvestToMintEnabled,
    },
  };
}

function decodeScaledUiAmountConfig(state: Record<string, unknown> | null): {
  readonly summary: Token2022ExtensionSummary;
  readonly config: ParsedScaledUiAmountConfig;
} {
  const config: ParsedScaledUiAmountConfig = {
    authority: asNullableString(state?.authority),
    multiplier: asMultiplierString(state?.multiplier),
    newMultiplier: asMultiplierString(state?.newMultiplier),
    newMultiplierEffectiveTimestamp: asOptionalUnixTimestamp(
      state?.newMultiplierEffectiveTimestamp,
    ),
  };
  return {
    summary: {
      type: 'scaledUiAmountConfig',
      risk: 'INFO',
      details: {
        authority: config.authority,
        multiplier: config.multiplier,
        newMultiplier: config.newMultiplier,
        newMultiplierEffectiveTimestamp: config.newMultiplierEffectiveTimestamp,
      },
    },
    config,
  };
}

function decodeToken2022Extension(ext: z.infer<typeof rawExtensionSchema>): {
  summary: Token2022ExtensionSummary;
  metadataUri: string | null;
  scaledUiAmountConfig: ParsedScaledUiAmountConfig | null;
} {
  const state = asRecord(ext.state);
  switch (ext.extension) {
    case 'permanentDelegate':
      return {
        summary: decodePermanentDelegate(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'transferHook':
      return {
        summary: decodeTransferHook(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'transferFeeConfig':
      return {
        summary: decodeTransferFeeConfig(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'nonTransferable':
      return {
        summary: {
          type: 'nonTransferable',
          risk: 'CRITICAL',
          details: { nonTransferable: true },
        },
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'defaultAccountState':
      return {
        summary: decodeDefaultAccountState(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'pausableConfig':
    case 'pausable':
      return {
        summary: decodePausable(ext.extension, state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'mintCloseAuthority':
      return {
        summary: decodeMintCloseAuthority(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'confidentialTransferMint':
      return {
        summary: decodeConfidentialTransferMint(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'confidentialTransferFeeConfig':
      return {
        summary: decodeConfidentialTransferFeeConfig(state),
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
    case 'scaledUiAmountConfig': {
      const decoded = decodeScaledUiAmountConfig(state);
      return {
        summary: decoded.summary,
        metadataUri: null,
        scaledUiAmountConfig: decoded.config,
      };
    }
    case 'tokenMetadata': {
      const uri = asNullableString(state?.uri);
      return {
        summary: {
          type: 'tokenMetadata',
          risk: 'INFO',
          details: {
            name: asNullableString(state?.name),
            symbol: asNullableString(state?.symbol),
            updateAuthority: asNullableString(state?.updateAuthority),
            uri,
          },
        },
        metadataUri: uri,
        scaledUiAmountConfig: null,
      };
    }
    default:
      return {
        summary: {
          type: ext.extension,
          risk: 'INFO',
          details: {
            authority: asNullableString(state?.authority),
          },
        },
        metadataUri: null,
        scaledUiAmountConfig: null,
      };
  }
}

function buildEmptyMintAccount(params: {
  readonly exists: boolean;
  readonly degraded: boolean;
  readonly slot: number | null;
  readonly accountOwner: string | null;
  readonly accountType: string | null;
  readonly sourceUrl: string;
}): ParsedSolanaMintAccount {
  return {
    exists: params.exists,
    isMint: false,
    degraded: params.degraded,
    slot: params.slot,
    accountOwner: params.accountOwner,
    accountType: params.accountType,
    tokenProgram: 'unknown',
    decimals: 0,
    supplyAtomic: '0',
    supplyBigInt: 0n,
    mintAuthority: null,
    mintAuthorityActive: false,
    freezeAuthority: null,
    freezeAuthorityActive: false,
    token2022Extensions: [],
    scaledUiAmountConfig: null,
    metadataUri: null,
    sourceUrl: params.sourceUrl,
  };
}

export function parseMintAccountRaw(
  mint: string,
  raw: unknown,
): ParsedSolanaMintAccount {
  const tokenSourceUrl = `https://solscan.io/token/${mint}`;
  const parsed = rawAccountInfoResponseSchema.safeParse(raw);

  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    !parsed.data.result
  ) {
    return buildEmptyMintAccount({
      exists: false,
      degraded: true,
      slot: null,
      accountOwner: null,
      accountType: null,
      sourceUrl: tokenSourceUrl,
    });
  }

  const slot = parsed.data.result.context?.slot ?? null;
  const accountValue = parsed.data.result.value;

  if (accountValue === null) {
    return buildEmptyMintAccount({
      exists: false,
      degraded: false,
      slot,
      accountOwner: null,
      accountType: null,
      sourceUrl: tokenSourceUrl,
    });
  }

  const owner = accountValue.owner;
  const ownerTokenProgram: ParsedSolanaMintAccount['tokenProgram'] =
    owner === TOKEN_2022_PROGRAM_ID
      ? 'token-2022'
      : owner === SPL_TOKEN_PROGRAM_ID
        ? 'spl-token'
        : 'unknown';

  const parsedData = rawParsedAccountDataSchema.safeParse(accountValue.data);
  const accountType = parsedData.success
    ? asNullableString(parsedData.data.parsed?.type)
    : null;
  const mintInfoParsed =
    parsedData.success && accountType === 'mint'
      ? rawMintInfoSchema.safeParse(parsedData.data.parsed?.info)
      : null;

  const isValidMint =
    ownerTokenProgram !== 'unknown' &&
    mintInfoParsed !== null &&
    mintInfoParsed.success &&
    mintInfoParsed.data.isInitialized !== false;

  if (!isValidMint) {
    return buildEmptyMintAccount({
      exists: true,
      degraded: false,
      slot,
      accountOwner: owner,
      accountType,
      sourceUrl: `https://solscan.io/account/${mint}`,
    });
  }

  const mintInfo = mintInfoParsed.data;
  const supplyBigInt = parseAtomicBigInt(mintInfo.supply) ?? 0n;
  const mintAuthority = asNullableString(mintInfo.mintAuthority);
  const freezeAuthority = asNullableString(mintInfo.freezeAuthority);

  const token2022Extensions: Token2022ExtensionSummary[] = [];
  let metadataUri: string | null = null;
  let scaledUiAmountConfig: ParsedScaledUiAmountConfig | null = null;
  for (const ext of mintInfo.extensions ?? []) {
    const decoded = decodeToken2022Extension(ext);
    token2022Extensions.push(decoded.summary);
    if (decoded.metadataUri) {
      metadataUri = decoded.metadataUri;
    }
    if (decoded.scaledUiAmountConfig) {
      scaledUiAmountConfig = decoded.scaledUiAmountConfig;
    }
  }

  return {
    exists: true,
    isMint: true,
    degraded: false,
    slot,
    accountOwner: owner,
    accountType: 'mint',
    tokenProgram: ownerTokenProgram,
    decimals: mintInfo.decimals,
    supplyAtomic: supplyBigInt.toString(),
    supplyBigInt,
    mintAuthority,
    mintAuthorityActive: mintAuthority !== null,
    freezeAuthority,
    freezeAuthorityActive: freezeAuthority !== null,
    token2022Extensions,
    scaledUiAmountConfig,
    metadataUri,
    sourceUrl: tokenSourceUrl,
  };
}

function summarizeLargestAccounts(
  rawAccounts: readonly LargestAccountBalance[],
  totalSupplyAtomic: bigint | null,
  excludedAddresses?: ReadonlySet<string>,
): ParsedLargestAccounts {
  const nonExcluded = excludedAddresses
    ? rawAccounts.filter((entry) => !excludedAddresses.has(entry.address))
    : rawAccounts;
  const excludedPoolAccountCount = rawAccounts.length - nonExcluded.length;

  if (totalSupplyAtomic === null || totalSupplyAtomic <= 0n) {
    return {
      top10ConcentrationBps: null,
      top1ConcentrationBps: null,
      accountCount: nonExcluded.length,
      excludedPoolAccountCount,
      rawAccounts,
      degraded: false,
    };
  }

  const balances = nonExcluded
    .map((entry) => entry.amount)
    .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));

  const top10ConcentrationBps =
    balances.length > 0
      ? computeTop10ConcentrationBps(balances, totalSupplyAtomic)
      : null;
  const top1Balance = balances[0];
  const top1ConcentrationBps =
    top1Balance !== undefined
      ? computeTop10ConcentrationBps([top1Balance], totalSupplyAtomic)
      : null;

  return {
    top10ConcentrationBps,
    top1ConcentrationBps,
    accountCount: balances.length,
    excludedPoolAccountCount,
    rawAccounts,
    degraded: false,
  };
}

export function recomputeLargestAccountsExcluding(
  largest: ParsedLargestAccounts,
  totalSupplyAtomic: bigint | null,
  excludedAddresses: ReadonlySet<string>,
): ParsedLargestAccounts {
  if (largest.degraded || excludedAddresses.size === 0) {
    return largest;
  }
  const recomputed = summarizeLargestAccounts(
    largest.rawAccounts,
    totalSupplyAtomic,
    excludedAddresses,
  );
  return {
    ...recomputed,
    ...(largest.slot !== undefined ? { slot: largest.slot } : {}),
    ...(largest.observedAt !== undefined
      ? { observedAt: largest.observedAt }
      : {}),
  };
}

export function parseLargestAccountsRaw(
  raw: unknown,
  totalSupplyAtomic: bigint | null,
  excludedAddresses?: ReadonlySet<string>,
): ParsedLargestAccounts {
  const parsed = rawLargestAccountsResponseSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    !parsed.data.result
  ) {
    return {
      top10ConcentrationBps: null,
      top1ConcentrationBps: null,
      accountCount: 0,
      excludedPoolAccountCount: 0,
      rawAccounts: [],
      degraded: true,
    };
  }

  const rawAccounts: LargestAccountBalance[] = [];
  for (const entry of parsed.data.result.value) {
    const amount = parseAtomicBigInt(entry.amount);
    if (amount !== null) {
      rawAccounts.push({ address: entry.address, amount });
    }
  }

  return summarizeLargestAccounts(
    rawAccounts,
    totalSupplyAtomic,
    excludedAddresses,
  );
}

async function callJsonRpc(
  rpcUrl: string,
  method: string,
  params: readonly unknown[],
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly body: unknown }> {
  try {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    return { ok: response.ok, body };
  } catch {
    return { ok: false, body: null };
  }
}

function extractSafeRpcHost(rpcUrl: string): string {
  try {
    return new URL(rpcUrl).host || 'unknown';
  } catch {
    return 'unknown';
  }
}

async function callRpcWithFallbackResult(
  method: string,
  params: readonly unknown[],
  options: SolanaRpcOptions,
  beforeAttempt?: (
    url: string,
    endpoint: 'primary' | 'fallback',
  ) => Promise<void>,
): Promise<{ readonly body: unknown; readonly rpcUrl: string }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const primaryUrl = options.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
  if (beforeAttempt) await beforeAttempt(primaryUrl, 'primary');
  const primary = await callJsonRpc(primaryUrl, method, params, timeoutMs);
  if (primary.ok && primary.body !== null) {
    return { body: primary.body, rpcUrl: primaryUrl };
  }

  const fallbackUrl = options.fallbackRpcUrl?.trim();
  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    if (beforeAttempt) await beforeAttempt(fallbackUrl, 'fallback');
    const fallback = await callJsonRpc(fallbackUrl, method, params, timeoutMs);
    if (fallback.ok && fallback.body !== null) {
      return { body: fallback.body, rpcUrl: fallbackUrl };
    }
    if (fallback.body !== null) {
      return { body: fallback.body, rpcUrl: fallbackUrl };
    }
  }

  return { body: primary.body, rpcUrl: primaryUrl };
}

export async function callRpcWithFallback(
  method: string,
  params: readonly unknown[],
  options: SolanaRpcOptions,
  beforeAttempt?: (
    url: string,
    endpoint: 'primary' | 'fallback',
  ) => Promise<void>,
): Promise<unknown> {
  const { body } = await callRpcWithFallbackResult(
    method,
    params,
    options,
    beforeAttempt,
  );
  return body;
}

function buildAccountInfoParams(
  pubkey: string,
  minContextSlot?: number,
): readonly unknown[] {
  if (minContextSlot !== undefined && minContextSlot > 0) {
    return [
      pubkey,
      { encoding: 'jsonParsed', commitment: 'confirmed', minContextSlot },
    ];
  }
  return [pubkey, { encoding: 'jsonParsed', commitment: 'confirmed' }];
}

function extractRpcContextSlot(raw: unknown): number | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const record = raw as {
    readonly error?: unknown;
    readonly result?: { readonly context?: { readonly slot?: unknown } };
  };
  if (record.error !== undefined) {
    return null;
  }
  const slot = record.result?.context?.slot;
  return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0
    ? slot
    : null;
}

async function fetchAccountInfoRaw(
  pubkey: string,
  options: SolanaRpcOptions,
): Promise<unknown> {
  const minSlot = options.minContextSlot;
  const params = buildAccountInfoParams(pubkey, minSlot);
  if (minSlot === undefined || minSlot <= 0) {
    return callRpcWithFallback('getAccountInfo', params, options);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const primaryUrl = options.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
  const primary = await callJsonRpc(
    primaryUrl,
    'getAccountInfo',
    params,
    timeoutMs,
  );
  const primarySlot =
    primary.ok && primary.body !== null
      ? extractRpcContextSlot(primary.body)
      : null;
  if (primarySlot !== null && primarySlot >= minSlot) {
    return primary.body;
  }
  const fallbackUrl = options.fallbackRpcUrl?.trim();
  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const fallback = await callJsonRpc(
      fallbackUrl,
      'getAccountInfo',
      params,
      timeoutMs,
    );
    const fallbackSlot =
      fallback.ok && fallback.body !== null
        ? extractRpcContextSlot(fallback.body)
        : null;
    if (fallbackSlot !== null && fallbackSlot >= minSlot) {
      return fallback.body;
    }
    if (
      fallbackSlot !== null &&
      (primarySlot === null || fallbackSlot > primarySlot)
    ) {
      return fallback.body;
    }
  }
  return primary.body;
}

export type HolderSample = { raw: unknown; observedAt: string };
export async function fetchSolanaMintTelemetry(
  mint: string,
  options: SolanaRpcOptions = {},
  cache?: import('@carapace/agent-core').SwrCache<HolderSample>,
): Promise<{
  readonly mintAccount: ParsedSolanaMintAccount;
  readonly largestAccounts: ParsedLargestAccounts;
}> {
  if (mint === WSOL_MINT) {
    const mintRaw = await fetchAccountInfoRaw(mint, options).catch(() => null);
    return {
      mintAccount: parseMintAccountRaw(mint, mintRaw),
      largestAccounts: {
        top10ConcentrationBps: null,
        top1ConcentrationBps: null,
        accountCount: 0,
        excludedPoolAccountCount: 0,
        rawAccounts: [],
        degraded: false,
      },
    };
  }

  const now = options.now ?? Date.now;
  const load = async () => ({
    raw: await callRpcWithFallback(
      'getTokenLargestAccounts',
      [mint, { commitment: 'confirmed' }],
      options,
    ),
    observedAt: new Date(now()).toISOString(),
  });
  const [accountSettled, largestSettled] = await Promise.allSettled([
    fetchAccountInfoRaw(mint, options),
    cache
      ? cache
          .getOrLoad(mint, load, {
            ttlMs: 60000,
            swrMs: 0,
            shouldCache: (s) =>
              parseLargestAccountsRaw(s.raw, null).accountCount > 0,
          })
          .then((x) => x.value)
      : load(),
  ]);

  const mintRaw =
    accountSettled.status === 'fulfilled' ? accountSettled.value : null;
  const largestRaw =
    largestSettled.status === 'fulfilled' ? largestSettled.value.raw : null;

  const mintAccount = parseMintAccountRaw(mint, mintRaw);
  const largestAccounts = parseLargestAccountsRaw(
    largestRaw,
    mintAccount.supplyBigInt > 0n ? mintAccount.supplyBigInt : null,
  );

  const slot = largestAccounts.degraded
    ? null
    : extractRpcContextSlot(largestRaw);
  const observedAt =
    !largestAccounts.degraded && largestSettled.status === 'fulfilled'
      ? largestSettled.value.observedAt
      : null;
  return {
    mintAccount,
    largestAccounts: {
      ...largestAccounts,
      slot,
      observedAt,
    },
  };
}

export async function getLatestBlockhash(
  options: SolanaRpcOptions = {},
  commitment: 'confirmed' | 'finalized' = 'confirmed',
): Promise<SolanaBlockhashInfo> {
  const raw = await callRpcWithFallback(
    'getLatestBlockhash',
    [{ commitment }],
    options,
  );
  const parsed = rawLatestBlockhashResponseSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    !parsed.data.result
  ) {
    throw new Error('SOLANA_RPC_BLOCKHASH_UNAVAILABLE');
  }
  return {
    blockhash: parsed.data.result.value.blockhash,
    lastValidBlockHeight: parsed.data.result.value.lastValidBlockHeight,
    slot: parsed.data.result.context?.slot ?? 0,
  };
}

export async function isTokenAccountInitialized(
  pubkey: string,
  options: SolanaRpcOptions = {},
): Promise<boolean> {
  const raw = await callRpcWithFallback(
    'getAccountInfo',
    [pubkey, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    options,
  );
  const parsed = rawTokenAccountInfoResponseSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    !parsed.data.result?.value
  ) {
    return false;
  }
  const value = parsed.data.result.value;
  if (
    value.owner !== SPL_TOKEN_PROGRAM_ID &&
    value.owner !== TOKEN_2022_PROGRAM_ID
  ) {
    return false;
  }
  const parsedData = value.data?.parsed;
  if (parsedData?.type !== 'account') {
    return false;
  }
  const state = parsedData.info?.state;
  return state === undefined || state === 'initialized';
}

const rawMultipleAccountsEntrySchema = z
  .object({
    lamports: z.number().int().nonnegative(),
    owner: z.string(),
    data: z.unknown().optional(),
  })
  .passthrough();

const rawMultipleAccountsResponseSchema = z
  .object({
    result: z
      .object({
        value: z.array(rawMultipleAccountsEntrySchema.nullable()),
      })
      .passthrough()
      .optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

const rawMinimumBalanceResponseSchema = z
  .object({
    result: z.number().int().nonnegative().optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

function parseInitializedTokenAccountEntry(
  entry: z.infer<typeof rawMultipleAccountsEntrySchema> | null | undefined,
): boolean | null {
  if (entry === undefined) {
    return null;
  }
  if (entry === null) {
    return false;
  }
  if (
    entry.owner !== SPL_TOKEN_PROGRAM_ID &&
    entry.owner !== TOKEN_2022_PROGRAM_ID
  ) {
    return null;
  }
  const dataRecord = asRecord(entry.data);
  const parsedRecord = asRecord(dataRecord?.parsed);
  if (parsedRecord?.type !== 'account') {
    return null;
  }
  const infoRecord = asRecord(parsedRecord.info);
  const state = infoRecord?.state;
  if (state === undefined || state === 'initialized') {
    return true;
  }
  return false;
}

function parseTokenAccountBalanceEntry(
  entry: z.infer<typeof rawMultipleAccountsEntrySchema> | null | undefined,
): {
  readonly balanceAtomic: bigint | null;
  readonly frozen: boolean;
} {
  if (entry === undefined) {
    return { balanceAtomic: null, frozen: false };
  }
  if (entry === null) {
    return { balanceAtomic: 0n, frozen: false };
  }
  if (
    entry.owner !== SPL_TOKEN_PROGRAM_ID &&
    entry.owner !== TOKEN_2022_PROGRAM_ID
  ) {
    return { balanceAtomic: null, frozen: false };
  }
  const dataRecord = asRecord(entry.data);
  const parsedRecord = asRecord(dataRecord?.parsed);
  if (parsedRecord?.type !== 'account') {
    return { balanceAtomic: null, frozen: false };
  }
  const infoRecord = asRecord(parsedRecord.info);
  const frozen = infoRecord?.state === 'frozen';
  const tokenAmountRecord = asRecord(infoRecord?.tokenAmount);
  const balanceAtomic = parseAtomicBigInt(
    tokenAmountRecord?.amount as string | number | null | undefined,
  );
  return { balanceAtomic, frozen };
}

function parseToken2022MintExtensionsFromEntry(
  entry: z.infer<typeof rawMultipleAccountsEntrySchema> | null | undefined,
): readonly Token2022ExtensionSummary[] | undefined {
  if (!entry || entry.owner !== TOKEN_2022_PROGRAM_ID) {
    return undefined;
  }
  const dataRecord = asRecord(entry.data);
  const parsedRecord = asRecord(dataRecord?.parsed);
  if (parsedRecord?.type !== 'mint') {
    return undefined;
  }
  const infoRecord = asRecord(parsedRecord.info);
  const rawExtensions = infoRecord?.extensions;
  if (!Array.isArray(rawExtensions)) {
    return [];
  }
  const summaries: Token2022ExtensionSummary[] = [];
  for (const item of rawExtensions) {
    const parsedExt = rawExtensionSchema.safeParse(item);
    if (parsedExt.success) {
      summaries.push(decodeToken2022Extension(parsedExt.data).summary);
    }
  }
  return summaries;
}

function buildPreflightAddressIndex(params: {
  readonly takerPublicKey: string;
  readonly outputAtaAddress: string | null;
  readonly inputAtaAddress?: string | null | undefined;
  readonly ataAddresses?: readonly string[] | undefined;
  readonly mintAddresses?: readonly string[] | undefined;
}): {
  readonly addresses: string[];
  readonly indexByAddress: Map<string, number>;
  readonly uniqueAtas: string[];
  readonly uniqueMints: string[];
} {
  const addresses: string[] = [];
  const indexByAddress = new Map<string, number>();
  const register = (addr: string): number => {
    const existing = indexByAddress.get(addr);
    if (existing !== undefined) {
      return existing;
    }
    const idx = addresses.length;
    addresses.push(addr);
    indexByAddress.set(addr, idx);
    return idx;
  };

  register(params.takerPublicKey);
  if (params.outputAtaAddress !== null) {
    register(params.outputAtaAddress);
  }
  if (params.inputAtaAddress !== null && params.inputAtaAddress !== undefined) {
    register(params.inputAtaAddress);
  }
  const uniqueAtas: string[] = [];
  const seenAtas = new Set<string>();
  for (const ata of params.ataAddresses ?? []) {
    if (!seenAtas.has(ata)) {
      seenAtas.add(ata);
      uniqueAtas.push(ata);
      register(ata);
    }
  }
  const uniqueMints: string[] = [];
  const seenMints = new Set<string>();
  for (const mint of params.mintAddresses ?? []) {
    if (!seenMints.has(mint)) {
      seenMints.add(mint);
      uniqueMints.push(mint);
      register(mint);
    }
  }
  return { addresses, indexByAddress, uniqueAtas, uniqueMints };
}

export async function fetchMinimumBalanceForRentExemption(
  dataLengthBytes: number,
  options: SolanaRpcOptions = {},
): Promise<bigint | null> {
  const safeBytes = Math.max(0, Math.trunc(dataLengthBytes));
  const raw = await callRpcWithFallback(
    'getMinimumBalanceForRentExemption',
    [safeBytes, { commitment: 'confirmed' }],
    options,
  );
  const parsed = rawMinimumBalanceResponseSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    parsed.data.result === undefined
  ) {
    return null;
  }
  return BigInt(parsed.data.result);
}

export async function fetchWalletSwapPreflightAccounts(
  params: {
    readonly takerPublicKey: string;
    readonly outputAtaAddress: string | null;
    readonly inputAtaAddress?: string | null | undefined;
    readonly ataAddresses?: readonly string[] | undefined;
    readonly mintAddresses?: readonly string[] | undefined;
  },
  options: SolanaRpcOptions = {},
): Promise<{
  readonly walletSolLamports: bigint | null;
  readonly outputAtaExists: boolean | null;
  readonly walletInputTokenBalanceAtomic: bigint | null;
  readonly inputAtaFrozen: boolean;
  readonly ataExistsByAddress: Readonly<Record<string, boolean | null>>;
  readonly mintExtensionsByAddress: Readonly<
    Record<string, readonly Token2022ExtensionSummary[]>
  >;
}> {
  const emptyResult = {
    walletSolLamports: null,
    outputAtaExists: null,
    walletInputTokenBalanceAtomic: null,
    inputAtaFrozen: false,
    ataExistsByAddress: {},
    mintExtensionsByAddress: {},
  };
  const { addresses, indexByAddress, uniqueAtas, uniqueMints } =
    buildPreflightAddressIndex(params);
  const raw = await callRpcWithFallback(
    'getMultipleAccounts',
    [addresses, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    options,
  );
  const parsed = rawMultipleAccountsResponseSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    !parsed.data.result
  ) {
    return emptyResult;
  }
  const values = parsed.data.result.value;
  if (values.length < addresses.length) {
    return emptyResult;
  }

  const walletEntry = values[0];
  const walletSolLamports =
    walletEntry === undefined
      ? null
      : walletEntry === null
        ? 0n
        : BigInt(walletEntry.lamports);
  const outputAtaIndex =
    params.outputAtaAddress === null
      ? undefined
      : indexByAddress.get(params.outputAtaAddress);
  const outputAtaExists =
    outputAtaIndex === undefined
      ? null
      : parseInitializedTokenAccountEntry(values[outputAtaIndex]);
  const inputAtaIndex =
    params.inputAtaAddress === null || params.inputAtaAddress === undefined
      ? undefined
      : indexByAddress.get(params.inputAtaAddress);
  const inputBalance =
    inputAtaIndex === undefined
      ? { balanceAtomic: null, frozen: false }
      : parseTokenAccountBalanceEntry(values[inputAtaIndex]);

  const ataExistsByAddress: Record<string, boolean | null> = {};
  for (const ata of uniqueAtas) {
    const idx = indexByAddress.get(ata);
    ataExistsByAddress[ata] =
      idx === undefined ? null : parseInitializedTokenAccountEntry(values[idx]);
  }

  const mintExtensionsByAddress: Record<
    string,
    readonly Token2022ExtensionSummary[]
  > = {};
  for (const mint of uniqueMints) {
    const idx = indexByAddress.get(mint);
    const extensions =
      idx === undefined
        ? undefined
        : parseToken2022MintExtensionsFromEntry(values[idx]);
    if (extensions !== undefined) {
      mintExtensionsByAddress[mint] = extensions;
    }
  }

  return {
    walletSolLamports,
    outputAtaExists,
    walletInputTokenBalanceAtomic: inputBalance.balanceAtomic,
    inputAtaFrozen: inputBalance.frozen,
    ataExistsByAddress,
    mintExtensionsByAddress,
  };
}

export async function fetchMintProgramAndExtensions(
  mint: string,
  options: SolanaRpcOptions = {},
): Promise<{
  readonly tokenProgram: ParsedSolanaMintAccount['tokenProgram'];
  readonly token2022Extensions: readonly Token2022ExtensionSummary[];
}> {
  const raw = await callRpcWithFallback(
    'getAccountInfo',
    [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    options,
  );
  const parsed = parseMintAccountRaw(mint, raw);
  return {
    tokenProgram: parsed.tokenProgram,
    token2022Extensions: parsed.token2022Extensions,
  };
}

export async function fetchMintTokenProgram(
  mint: string,
  options: SolanaRpcOptions = {},
): Promise<ParsedSolanaMintAccount['tokenProgram']> {
  const meta = await fetchMintProgramAndExtensions(mint, options);
  return meta.tokenProgram;
}

export async function fetchMintDecimalsAndSymbol(
  mint: string,
  options: SolanaRpcOptions = {},
): Promise<{
  readonly account?: ParsedSolanaMintAccount;
  readonly decimals: number | null;
  readonly symbol: string | null;
  readonly tokenProgram: ParsedSolanaMintAccount['tokenProgram'];
  readonly scaledUiAmountConfig: ParsedScaledUiAmountConfig | null;
  readonly metadataUri: string | null;
}> {
  const raw = await fetchAccountInfoRaw(mint, options);
  const parsed = parseMintAccountRaw(mint, raw);
  if (!parsed.exists || !parsed.isMint || parsed.degraded) {
    return {
      decimals: null,
      symbol: null,
      tokenProgram: 'unknown',
      scaledUiAmountConfig: null,
      metadataUri: null,
    };
  }
  const metadataExt = parsed.token2022Extensions.find(
    (ext) => ext.type === 'tokenMetadata',
  );
  const rawSymbol = metadataExt?.details.symbol;
  const symbol =
    typeof rawSymbol === 'string' && rawSymbol.trim().length > 0
      ? rawSymbol.trim()
      : null;
  return {
    account: parsed,
    decimals: parsed.decimals,
    symbol,
    tokenProgram: parsed.tokenProgram,
    scaledUiAmountConfig: parsed.scaledUiAmountConfig,
    metadataUri: parsed.metadataUri,
  };
}

/**
 * Fetches and parses a Solana mint account via `getAccountInfo(jsonParsed)`,
 * preserving `degraded: true` on RPC/parse errors versus `exists: false` or
 * `isMint: false` on confirmed account reads.
 */
export async function fetchParsedMintAccount(
  mint: string,
  rpcOptions: SolanaRpcOptions = {},
): Promise<ParsedSolanaMintAccount> {
  const raw = await fetchAccountInfoRaw(mint, rpcOptions).catch(() => null);
  return parseMintAccountRaw(mint, raw);
}

const BROADCAST_TIMEOUT_MS = 4_500;
const URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
const SECRET_QUERY_PATTERN =
  /([?&#][A-Za-z0-9_.-]*(?:key|token|secret)[A-Za-z0-9_.-]*=)[^&#\s"'<>]*/gi;

const rpcErrorSchema = z
  .object({
    code: z.number().optional(),
    message: z.string().optional(),
  })
  .passthrough();

const sendTransactionResponseSchema = z
  .object({
    result: z.string().optional(),
    error: rpcErrorSchema.optional(),
  })
  .passthrough();

export class SolanaRpcBroadcastError extends Error {
  readonly httpStatus: number | null;
  readonly rpcCode: number | null;
  readonly reason: RpcBroadcastRejectReason | null;
  readonly detail: string;

  constructor(params: {
    readonly httpStatus: number | null;
    readonly rpcCode: number | null;
    readonly message: string;
    readonly detail: string;
    readonly reason: RpcBroadcastRejectReason | null;
  }) {
    super(params.message);
    this.name = 'SolanaRpcBroadcastError';
    this.httpStatus = params.httpStatus;
    this.rpcCode = params.rpcCode;
    this.reason = params.reason;
    this.detail = params.detail;
  }
}

export interface BroadcastSignedTransactionParams {
  readonly rpcUrl: string;
  readonly signedTransactionBase64: string;
  readonly skipPreflight?: boolean;
  readonly maxRetries?: number;
  readonly fetchFn?: typeof fetch;
}

function redactLiteral(text: string, fragment: string): string {
  if (fragment.length < 4) {
    return text;
  }
  return text.split(fragment).join('[redacted]');
}

function sanitizeRpcErrorMessage(
  raw: string,
  rpcUrl: string,
  fallback = 'broadcast rejected',
): string {
  URL_PATTERN.lastIndex = 0;
  SECRET_QUERY_PATTERN.lastIndex = 0;
  let text = raw;
  const fragments: string[] = [];
  if (rpcUrl.length > 0) {
    fragments.push(rpcUrl);
  }
  try {
    const parsed = new URL(rpcUrl);
    if (parsed.search.length > 1) {
      fragments.push(parsed.search);
      fragments.push(parsed.search.slice(1));
    }
    for (const value of parsed.searchParams.values()) {
      fragments.push(value);
    }
  } catch {
    const queryIndex = rpcUrl.indexOf('?');
    if (queryIndex >= 0) {
      fragments.push(rpcUrl.slice(queryIndex));
    }
  }
  fragments.sort((left, right) => right.length - left.length);
  for (const fragment of fragments) {
    text = redactLiteral(text, fragment);
  }
  text = text.replace(URL_PATTERN, '[redacted]');
  text = text.replace(SECRET_QUERY_PATTERN, '$1[redacted]');
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > 0 ? compact.slice(0, 240) : fallback;
}

function describeThrown(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'RPC request failed';
  }
  const cause = error.cause instanceof Error ? error.cause.message : '';
  return cause.length > 0 ? `${error.message} ${cause}` : error.message;
}

function failBroadcast(params: {
  readonly httpStatus: number | null;
  readonly rpcCode: number | null;
  readonly detail: string;
  readonly rpcUrl: string;
  readonly rpcError?: unknown;
}): never {
  const detail = sanitizeRpcErrorMessage(params.detail, params.rpcUrl);
  const statusLabel =
    params.httpStatus === null ? 'RPC' : `HTTP ${params.httpStatus}`;
  const codeLabel = params.rpcCode === null ? '' : ` code ${params.rpcCode}`;
  const technical = `${statusLabel}${codeLabel}: ${detail}`;
  const reason = classifyRpcBroadcastError(params.rpcError);
  throw new SolanaRpcBroadcastError({
    httpStatus: params.httpStatus,
    rpcCode: params.rpcCode,
    reason,
    detail: technical,
    message: reason === null ? technical : broadcastRejectSummary(reason),
  });
}

function readRpcPayload(body: unknown): {
  readonly result: string | null;
  readonly rpcCode: number | null;
  readonly rpcMessage: string | null;
} {
  const parsed = sendTransactionResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { result: null, rpcCode: null, rpcMessage: null };
  }
  const result = parsed.data.result?.trim() ?? '';
  return {
    result: result.length > 0 ? result : null,
    rpcCode: parsed.data.error?.code ?? null,
    rpcMessage: parsed.data.error?.message?.trim() ?? null,
  };
}

function hasRpcError(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === 'object' &&
    'error' in body &&
    body.error !== undefined &&
    body.error !== null
  );
}

/**
 * Pass-through RPC relay only. Submits pre-signed transaction bytes via
 * JSON-RPC `sendTransaction` without independently verifying transaction
 * provenance, mints, or instructions; must not be treated or advertised as a
 * stocks-only transaction verification service.
 */
export async function broadcastSignedTransaction(
  params: BroadcastSignedTransactionParams,
): Promise<string> {
  const fetchImpl = params.fetchFn ?? fetch;
  const skipPreflight = params.skipPreflight ?? false;
  const maxRetries = params.maxRetries ?? 2;
  const rpcUrl = params.rpcUrl.trim();
  if (rpcUrl.length === 0) {
    failBroadcast({
      httpStatus: null,
      rpcCode: null,
      detail: 'Solana RPC endpoint is not configured',
      rpcUrl,
    });
  }

  let response: Response;
  try {
    response = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'sendTransaction',
        params: [
          params.signedTransactionBase64,
          {
            encoding: 'base64',
            skipPreflight,
            preflightCommitment: 'confirmed',
            maxRetries,
          },
        ],
      }),
      signal: AbortSignal.timeout(BROADCAST_TIMEOUT_MS),
    });
  } catch (error) {
    failBroadcast({
      httpStatus: null,
      rpcCode: null,
      detail: describeThrown(error),
      rpcUrl,
    });
  }

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }

  const payload = readRpcPayload(body);
  if (!response.ok || hasRpcError(body) || payload.result === null) {
    const detail =
      payload.rpcMessage ??
      (body === null && text.length > 0 ? text : 'broadcast rejected');
    const rpcError =
      body !== null && typeof body === 'object' && 'error' in body
        ? body.error
        : undefined;
    failBroadcast({
      httpStatus: response.status,
      rpcCode: payload.rpcCode,
      detail,
      rpcUrl,
      ...(rpcError !== undefined ? { rpcError } : {}),
    });
  }

  return payload.result;
}

const rawSimulateResponseSchema = z
  .object({
    result: z
      .object({
        value: z
          .object({
            err: z.unknown().nullable().optional(),
            logs: z.array(z.string()).nullable().optional(),
            unitsConsumed: z
              .union([z.number(), z.string()])
              .nullable()
              .optional(),
          })
          .passthrough(),
      })
      .passthrough()
      .optional(),
    error: rpcErrorSchema.optional(),
  })
  .passthrough();

export interface SimulateUnsignedTransactionParams {
  readonly beforeAttempt?:
    | ((
        probe: (hash: string) => Promise<boolean | null>,
        endpoint: 'primary' | 'fallback',
        replaceRecentBlockhash: boolean,
      ) => Promise<void>)
    | undefined;
  readonly unsignedTransactionBase64: string;
  readonly replaceRecentBlockhash: boolean;
  readonly rpcOptions?: SolanaRpcOptions | undefined;
}

export interface SimulateUnsignedTransactionResult {
  readonly ok: boolean;
  readonly transportFailed: boolean;
  readonly err: unknown;
  readonly unitsConsumed: bigint | null;
  readonly logs: readonly string[];
  readonly reason: RpcBroadcastRejectReason | null;
  readonly detail: string | null;
  readonly rpcHost: string;
}

function formatSimulationErr(err: unknown, rpcUrl: string): string {
  if (typeof err === 'string') {
    return sanitizeRpcErrorMessage(err, rpcUrl, 'simulation failed');
  }
  try {
    return sanitizeRpcErrorMessage(
      JSON.stringify(err),
      rpcUrl,
      'simulation failed',
    );
  } catch {
    return 'simulation failed';
  }
}

export function sanitizeSimulationRawError(
  err: unknown,
  rpcUrl: string,
): string {
  return formatSimulationErr(err, rpcUrl);
}

function parseSimulationUnits(raw: unknown): bigint | null {
  return typeof raw === 'number' || typeof raw === 'string'
    ? parseAtomicBigInt(raw)
    : null;
}

function redactRpcUrlInLogs(
  logs: readonly string[] | null | undefined,
  rpcUrl: string,
): string[] {
  if (!logs) {
    return [];
  }
  return logs.map((line) => sanitizeRpcErrorMessage(line, rpcUrl, ''));
}

export async function simulateUnsignedTransaction(
  params: SimulateUnsignedTransactionParams,
): Promise<SimulateUnsignedTransactionResult> {
  const rpcOptions = params.rpcOptions ?? {};
  const config: Record<string, unknown> = {
    encoding: 'base64',
    commitment: 'confirmed',
    sigVerify: false,
  };
  if (params.replaceRecentBlockhash) {
    config.replaceRecentBlockhash = true;
  }

  const { body: raw, rpcUrl: effectiveRpcUrl } =
    await callRpcWithFallbackResult(
      'simulateTransaction',
      [params.unsignedTransactionBase64, config],
      rpcOptions,
      params.beforeAttempt
        ? async (url, endpoint) => {
            try {
              await params.beforeAttempt?.(
                async (hash) => {
                  const response = await callJsonRpc(
                    url,
                    'isBlockhashValid',
                    [hash, { commitment: config.commitment }],
                    Math.min(500, rpcOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS),
                  );
                  const value = asRecord(
                    asRecord(response.body)?.result,
                  )?.value;
                  return response.ok && typeof value === 'boolean'
                    ? value
                    : null;
                },
                endpoint,
                params.replaceRecentBlockhash,
              );
            } catch {
              /* Diagnostic failures must not affect pre-sign enforcement. */
            }
          }
        : undefined,
    );
  const rpcHost = extractSafeRpcHost(effectiveRpcUrl);
  const parsed = rawSimulateResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      transportFailed: true,
      err: null,
      unitsConsumed: null,
      logs: [],
      reason: null,
      detail: 'Simulation RPC returned an unreadable response',
      rpcHost,
    };
  }

  if (parsed.data.error !== undefined) {
    const rpcErr = parsed.data.error;
    const dataRecord = asRecord(rpcErr.data);
    const hasSimulationErr =
      rpcErr.code === -32002 ||
      (dataRecord !== null &&
        dataRecord.err !== undefined &&
        dataRecord.err !== null);
    if (!hasSimulationErr) {
      return {
        ok: false,
        transportFailed: true,
        err: rpcErr,
        unitsConsumed: null,
        logs: [],
        reason: null,
        detail: sanitizeRpcErrorMessage(
          rpcErr.message ?? 'Simulation RPC error',
          effectiveRpcUrl,
          'simulation RPC error',
        ),
        rpcHost,
      };
    }
    const rawLogs = Array.isArray(dataRecord?.logs)
      ? dataRecord.logs.filter(
          (line): line is string => typeof line === 'string',
        )
      : [];
    return {
      ok: false,
      transportFailed: false,
      err: dataRecord?.err ?? rpcErr,
      unitsConsumed: parseSimulationUnits(dataRecord?.unitsConsumed),
      logs: redactRpcUrlInLogs(rawLogs, effectiveRpcUrl),
      reason: classifyRpcBroadcastError(rpcErr),
      detail: sanitizeRpcErrorMessage(
        rpcErr.message ??
          formatSimulationErr(dataRecord?.err ?? rpcErr, effectiveRpcUrl),
        effectiveRpcUrl,
        'simulation failed',
      ),
      rpcHost,
    };
  }

  const value = parsed.data.result?.value;
  if (!value) {
    return {
      ok: false,
      transportFailed: true,
      err: null,
      unitsConsumed: null,
      logs: [],
      reason: null,
      detail: 'Simulation RPC returned no result',
      rpcHost,
    };
  }

  const unitsConsumed = parseSimulationUnits(value.unitsConsumed);
  const logs = redactRpcUrlInLogs(value.logs, effectiveRpcUrl);
  if (value.err === null || value.err === undefined) {
    return {
      ok: true,
      transportFailed: false,
      err: null,
      unitsConsumed,
      logs,
      reason: null,
      detail: null,
      rpcHost,
    };
  }

  const errDetail = formatSimulationErr(value.err, effectiveRpcUrl);
  const reason = classifyRpcBroadcastError({
    message: errDetail,
    data: { err: value.err, logs },
  });
  return {
    ok: false,
    transportFailed: false,
    err: value.err,
    unitsConsumed,
    logs,
    reason,
    detail: errDetail,
    rpcHost,
  };
}

export class SolanaRpcStatusError extends Error {
  readonly code = 'RPC_STATUS_UNAVAILABLE';
  readonly detail: string;

  constructor(detail: string) {
    super(detail);
    this.name = 'SolanaRpcStatusError';
    this.detail = detail;
  }
}

const rawSignatureStatusesSchema = z
  .object({
    result: z
      .object({
        value: z.array(
          z
            .object({
              slot: z.number().int().nonnegative().optional(),
              err: z.unknown().nullable().optional(),
              confirmationStatus: z
                .enum(['processed', 'confirmed', 'finalized'])
                .nullable()
                .optional(),
            })
            .passthrough()
            .nullable(),
        ),
      })
      .passthrough()
      .optional(),
    error: rpcErrorSchema.optional(),
  })
  .passthrough();

const rawGetTransactionResponseSchema = z
  .object({
    result: z
      .object({
        slot: z.number().int().nonnegative().optional(),
        blockTime: z.number().nullable().optional(),
        version: z
          .union([z.literal('legacy'), z.literal(0), z.literal(1)])
          .nullable()
          .optional(),
        meta: z
          .object({
            err: z.unknown().nullable().optional(),
            logMessages: z.array(z.string()).nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    error: rpcErrorSchema.optional(),
  })
  .passthrough();

export interface ParsedTransactionRecord {
  readonly slot: number | null;
  readonly blockTime: number | null;
  readonly version: 'legacy' | 0 | 1 | null;
  readonly err: unknown;
  readonly logs: readonly string[];
}

export async function getTransactionBySignature(
  signature: string,
  options: SolanaRpcOptions = {},
): Promise<ParsedTransactionRecord | null> {
  const rpcUrl = options.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
  const raw = await callRpcWithFallback(
    'getTransaction',
    [
      signature,
      {
        encoding: 'json',
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 1,
      },
    ],
    options,
  );
  const parsed = rawGetTransactionResponseSchema.safeParse(raw);
  if (!parsed.success || parsed.data.error !== undefined) {
    const message = parsed.success
      ? (parsed.data.error?.message ?? 'getTransaction RPC error')
      : 'getTransaction RPC unavailable';
    throw new SolanaRpcStatusError(
      sanitizeRpcErrorMessage(
        message,
        rpcUrl,
        'transaction lookup unavailable',
      ),
    );
  }
  const result = parsed.data.result;
  if (result === null || result === undefined) {
    return null;
  }
  return {
    slot: result.slot ?? null,
    blockTime: result.blockTime ?? null,
    version: result.version ?? null,
    err: result.meta?.err ?? null,
    logs: redactRpcUrlInLogs(result.meta?.logMessages, rpcUrl),
  };
}

async function finalizedHeight(options: SolanaRpcOptions): Promise<number> {
  const raw = await callRpcWithFallback(
    'getBlockHeight',
    [{ commitment: 'finalized' }],
    options,
  );
  const parsed = z
    .object({
      result: z.number().int().nonnegative(),
      error: z.never().optional(),
    })
    .safeParse(raw);
  if (!parsed.success)
    throw new SolanaRpcStatusError('Block height unavailable');
  return parsed.data.result;
}

export async function fetchSwapTransactionStatus(
  signature: string,
  options: SolanaRpcOptions = {},
  lastValidBlockHeight?: number,
): Promise<SafeRouteStatusResponse> {
  // Read history after the finalized height so a late landing wins over expiry.
  const height =
    lastValidBlockHeight === undefined
      ? undefined
      : await finalizedHeight(options);
  const status = await readSignatureStatus(signature, options);
  if (height === undefined || lastValidBlockHeight === undefined) return status;
  return {
    ...status,
    finalizedBlockHeight: height,
    state:
      status.state === 'not_found' && height > lastValidBlockHeight
        ? 'expired'
        : status.state,
  };
}

async function readSignatureStatus(
  signature: string,
  options: SolanaRpcOptions,
): Promise<SafeRouteStatusResponse> {
  const rpcUrl = options.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
  const explorerUrl = `https://solscan.io/tx/${signature}`;
  const raw = await callRpcWithFallback(
    'getSignatureStatuses',
    [[signature], { searchTransactionHistory: true }],
    options,
  );
  const parsed = rawSignatureStatusesSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.error !== undefined ||
    parsed.data.result?.value.length !== 1
  ) {
    const message = parsed.success
      ? (parsed.data.error?.message ?? 'getSignatureStatuses RPC error')
      : 'getSignatureStatuses RPC unavailable';
    throw new SolanaRpcStatusError(
      sanitizeRpcErrorMessage(message, rpcUrl, 'status lookup unavailable'),
    );
  }

  const statusEntry = parsed.data.result.value[0] ?? null;
  if (statusEntry === null) {
    return {
      signature,
      state: 'not_found',
      confirmationStatus: null,
      slot: null,
      transactionVersion: null,
      err: null,
      reason: null,
      explorerUrl,
    };
  }

  const confirmationStatus = statusEntry.confirmationStatus ?? null;
  const slot = statusEntry.slot ?? null;
  const statusErr = statusEntry.err ?? null;

  if (statusErr !== null) {
    const tx = await getTransactionBySignature(signature, options).catch(
      () => null,
    );
    const errText = formatSimulationErr(statusErr, rpcUrl);
    return {
      signature,
      state: 'failed',
      confirmationStatus,
      slot: slot ?? tx?.slot ?? null,
      transactionVersion: tx?.version ?? null,
      err: errText,
      reason: classifyRpcBroadcastError({
        message: errText,
        data: { err: statusErr, logs: tx?.logs ?? [] },
      }),
      explorerUrl,
    };
  }

  if (
    confirmationStatus === 'confirmed' ||
    confirmationStatus === 'finalized'
  ) {
    const tx = await getTransactionBySignature(signature, options).catch(
      () => null,
    );
    if (tx !== null && tx.err !== null) {
      const errText = formatSimulationErr(tx.err, rpcUrl);
      return {
        signature,
        state: 'failed',
        confirmationStatus,
        slot: slot ?? tx.slot ?? null,
        transactionVersion: tx.version,
        err: errText,
        reason: classifyRpcBroadcastError({
          message: errText,
          data: { err: tx.err, logs: tx.logs },
        }),
        explorerUrl,
      };
    }
    return {
      signature,
      state: confirmationStatus,
      confirmationStatus,
      slot: slot ?? tx?.slot ?? null,
      transactionVersion: tx?.version ?? null,
      err: null,
      reason: null,
      explorerUrl,
    };
  }

  return {
    signature,
    state: 'pending',
    confirmationStatus,
    slot,
    transactionVersion: null,
    err: null,
    reason: null,
    explorerUrl,
  };
}
