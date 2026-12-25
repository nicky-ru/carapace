import {
  type RpcBroadcastRejectReason,
  RpcBroadcastRejectReasonSchema,
} from '@carapace/schemas';

const CUSTOM_REASON: Readonly<Record<number, RpcBroadcastRejectReason>> = {
  3012: 'TOKEN_ACCOUNT_NOT_INITIALIZED',
  6001: 'SLIPPAGE_TOLERANCE_EXCEEDED',
  6024: 'INSUFFICIENT_FUNDS',
  6025: 'INVALID_TOKEN_ACCOUNT',
};

const HEX_REASON: Readonly<Record<string, RpcBroadcastRejectReason>> = {
  '0xbc4': 'TOKEN_ACCOUNT_NOT_INITIALIZED',
  '0x1771': 'SLIPPAGE_TOLERANCE_EXCEEDED',
  '0x1788': 'INSUFFICIENT_FUNDS',
  '0x1789': 'INVALID_TOKEN_ACCOUNT',
};

const REJECT_SUMMARY: Readonly<Record<RpcBroadcastRejectReason, string>> = {
  TOKEN_ACCOUNT_NOT_INITIALIZED:
    'A token account required by the swap is uninitialized. Refresh the quote and retry.',
  INVALID_TOKEN_ACCOUNT:
    'The swap route uses an invalid token account. Refresh the quote and retry.',
  SLIPPAGE_TOLERANCE_EXCEEDED:
    'The price moved past the slippage limit. Retry the swap.',
  INSUFFICIENT_FUNDS:
    'The wallet does not have enough of the input token or SOL for this swap. Add funds, then retry.',
  INSUFFICIENT_SOL_FOR_RENT:
    'Not enough SOL to set up a first-time token slot in your wallet (~0.00204 SOL one-time refundable Solana network reserve, not a Carapace fee) plus network fees. Add a little SOL, then retry.',
};

const RENT_OR_FEE_PATTERNS: readonly RegExp[] = [
  /\bInsufficientFundsForRent\b/i,
  /insufficient funds for rent/i,
  /\bInsufficientFundsForFee\b/i,
  /insufficient funds for fee/i,
  /\bAccountNotFound\b/i,
  /Transfer:\s*insufficient lamports\s+\d+,\s*need\s+\d+/i,
  /Attempt to debit an account but found no record of a prior credit/i,
];

function reasonFromCustomNumber(
  value: number,
): RpcBroadcastRejectReason | null {
  return CUSTOM_REASON[value] ?? null;
}

function reasonFromProgramErrorToken(
  token: string,
): RpcBroadcastRejectReason | null {
  const trimmed = token.trim().toLowerCase();
  if (trimmed.startsWith('0x')) {
    return HEX_REASON[trimmed] ?? null;
  }
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? reasonFromCustomNumber(parsed) : null;
}

function reasonFromName(name: string): RpcBroadcastRejectReason | null {
  switch (name) {
    case 'InvalidTokenAccount':
      return 'INVALID_TOKEN_ACCOUNT';
    case 'AccountNotInitialized':
      return 'TOKEN_ACCOUNT_NOT_INITIALIZED';
    case 'SlippageToleranceExceeded':
      return 'SLIPPAGE_TOLERANCE_EXCEEDED';
    case 'InsufficientFunds':
      return 'INSUFFICIENT_FUNDS';
    default:
      return null;
  }
}

function matchesRentOrFeeText(text: string): boolean {
  return RENT_OR_FEE_PATTERNS.some((pattern) => pattern.test(text));
}

function firstReasonInText(text: string): RpcBroadcastRejectReason | null {
  const matches: Array<{ index: number; reason: RpcBroadcastRejectReason }> =
    [];
  const patterns = [
    /custom program error:\s*(0x[0-9a-f]+|\d+)/gi,
    /\bCustom\b\s*:\s*(\d+)/g,
  ];
  for (const pattern of patterns) {
    let match = pattern.exec(text);
    while (match) {
      const token = match[1];
      const reason = token ? reasonFromProgramErrorToken(token) : null;
      if (reason) {
        matches.push({ index: match.index, reason });
      }
      match = pattern.exec(text);
    }
  }
  if (matches.length > 0) {
    matches.sort((left, right) => left.index - right.index);
    return matches[0]?.reason ?? null;
  }

  const named =
    /\b(InvalidTokenAccount|AccountNotInitialized|SlippageToleranceExceeded|InsufficientFunds)\b/.exec(
      text,
    );
  if (named?.[1]) {
    return reasonFromName(named[1]);
  }
  return matchesRentOrFeeText(text) ? 'INSUFFICIENT_SOL_FOR_RENT' : null;
}

function reasonFromStructuredErr(
  err: unknown,
  depth: number,
): RpcBroadcastRejectReason | null {
  if (depth > 8 || err === null || err === undefined) {
    return null;
  }
  if (typeof err === 'string') {
    return firstReasonInText(err);
  }
  if (Array.isArray(err)) {
    for (const item of err) {
      const found = reasonFromStructuredErr(item, depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (typeof err !== 'object') {
    return null;
  }
  const record = err as Record<string, unknown>;
  if (
    'InsufficientFundsForRent' in record ||
    'InsufficientFundsForFee' in record
  ) {
    return 'INSUFFICIENT_SOL_FOR_RENT';
  }
  if ('Custom' in record && typeof record.Custom === 'number') {
    const custom = reasonFromCustomNumber(record.Custom);
    if (custom) {
      return custom;
    }
  }
  for (const value of Object.values(record)) {
    const found = reasonFromStructuredErr(value, depth + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

function reasonFromLogs(logs: unknown): RpcBroadcastRejectReason | null {
  if (typeof logs === 'string') {
    return firstReasonInText(logs);
  }
  if (!Array.isArray(logs)) {
    return null;
  }
  for (const line of logs) {
    if (typeof line !== 'string') {
      continue;
    }
    const found = firstReasonInText(line);
    if (found) {
      return found;
    }
  }
  return null;
}

export function classifyRpcBroadcastError(
  rpcError: unknown,
): RpcBroadcastRejectReason | null {
  if (typeof rpcError === 'string') {
    return firstReasonInText(rpcError);
  }
  if (rpcError === null || typeof rpcError !== 'object') {
    return null;
  }
  const record = rpcError as Record<string, unknown>;
  const data = record.data;
  if (data !== null && typeof data === 'object') {
    const dataRecord = data as Record<string, unknown>;
    const fromErr = reasonFromStructuredErr(dataRecord.err, 0);
    if (fromErr) {
      return fromErr;
    }
    const fromLogs = reasonFromLogs(dataRecord.logs);
    if (fromLogs) {
      return fromLogs;
    }
  }
  if (typeof record.message === 'string') {
    return firstReasonInText(record.message);
  }
  return null;
}

export function broadcastRejectSummary(
  reason: RpcBroadcastRejectReason,
): string {
  const parsed = RpcBroadcastRejectReasonSchema.parse(reason);
  return REJECT_SUMMARY[parsed];
}
