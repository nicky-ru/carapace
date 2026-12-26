import type { SafeRoutePreflight } from '@carapace/schemas';

interface BroadcastRejectionCopy {
  readonly code: string;
  readonly message: string;
  readonly detail: string | null;
}

const LAMPORTS_PER_DISPLAY_STEP = 10_000n;
const DISPLAY_STEPS_PER_SOL = 100_000n;

const WALLET_RENT_OR_FEE_PATTERNS: readonly RegExp[] = [
  /insufficient lamports/i,
  /insufficient funds for rent/i,
  /insufficientfundsforrent/i,
  /insufficient funds for fee/i,
  /insufficientfundsforfee/i,
  /no record of a prior credit/i,
];

function tokenLabel(
  symbol: string | null | undefined,
  mint: string | null | undefined,
): string {
  const trimmedSymbol = symbol?.trim() ?? '';
  const trimmedMint = mint?.trim() ?? '';
  if (trimmedSymbol.length > 0 && trimmedMint.length > 0) {
    return `${trimmedSymbol} (${trimmedMint})`;
  }
  if (trimmedSymbol.length > 0) {
    return trimmedSymbol;
  }
  if (trimmedMint.length > 0) {
    return trimmedMint;
  }
  return 'this token';
}

function shortTokenLabel(symbol: string | null | undefined): string {
  const trimmedSymbol = symbol?.trim() ?? '';
  return trimmedSymbol.length > 0 ? trimmedSymbol : 'this token';
}

export function formatLamportsAsSol(
  lamports: string,
  rounding: 'floor' | 'ceil' = 'ceil',
): string {
  const trimmed = lamports.trim();
  if (!/^[0-9]+$/.test(trimmed)) {
    return '0.00076 SOL';
  }
  const value = BigInt(trimmed);
  const units =
    rounding === 'floor'
      ? value / LAMPORTS_PER_DISPLAY_STEP
      : (value + (LAMPORTS_PER_DISPLAY_STEP - 1n)) / LAMPORTS_PER_DISPLAY_STEP;
  const whole = units / DISPLAY_STEPS_PER_SOL;
  const frac = String(units % DISPLAY_STEPS_PER_SOL).padStart(5, '0');
  return `${whole.toString()}.${frac} SOL`;
}

export function describeFirstTimeTokenSetup(params: {
  readonly preflight?: SafeRoutePreflight | undefined;
  readonly symbol?: string | null | undefined;
  readonly mint?: string | null | undefined;
}): { readonly title: string; readonly message: string } {
  const label = shortTokenLabel(params.symbol);
  if (params.preflight?.outputAtaExists === false) {
    if (params.preflight.intermediateAtasCreated?.length) {
      return {
        title: 'First-Time Token Setup',
        message: `Your first purchase of ${label} requires a refundable token account reserve in addition to the intermediate accounts listed above. Total estimated account rent is ~${formatLamportsAsSol(params.preflight.estimatedAtaRentLamports, 'ceil')}.`,
      };
    }
    const rentSol =
      BigInt(params.preflight.estimatedAtaRentLamports) > 0n
        ? formatLamportsAsSol(params.preflight.estimatedAtaRentLamports, 'ceil')
        : '0.00076 SOL';
    return {
      title: 'First-Time Token Setup · Not a Carapace Fee',
      message: `First time buying ${label} with this wallet: your wallet approval will include a one-time refundable Solana network reserve (~${rentSol}) to open a storage slot for this token in your wallet. Carapace takes $0 of it—it stays yours and is returned if you later close the empty token account.`,
    };
  }
  return {
    title: 'First-Time Token Setup · Not a Carapace Fee',
    message: `Buying ${label} for the first time? Solana needs a small one-time refundable reserve (~0.00076 SOL) to open a storage slot for this token in your wallet. Carapace takes $0 of it—it stays yours and is returned if you later close the empty token account.`,
  };
}

export function describeInsufficientSolPreflight(params: {
  readonly preflight: SafeRoutePreflight;
  readonly symbol?: string | null | undefined;
  readonly mint?: string | null | undefined;
}): BroadcastRejectionCopy {
  const label = tokenLabel(params.symbol, params.mint);
  const availableSol = formatLamportsAsSol(
    params.preflight.walletSolLamports ?? '0',
    'floor',
  );
  const requiredSol = formatLamportsAsSol(
    params.preflight.minimumRequiredLamports,
    'ceil',
  );
  const detail = `Wallet balance: ${params.preflight.walletSolLamports ?? '0'} lamports; minimum needed: ${params.preflight.minimumRequiredLamports} lamports (refundable token slot reserve: ${params.preflight.estimatedAtaRentLamports}, network fee buffer: ${params.preflight.estimatedNetworkFeeLamports}).`;

  if (params.preflight.intermediateAtasCreated?.length) {
    return {
      code: 'INSUFFICIENT_SOL_FOR_RENT',
      message: `Your wallet holds ${availableSol} and needs at least ${requiredSol}, including ~${formatLamportsAsSol(params.preflight.estimatedIntermediateAtaRentLamports ?? '0', 'ceil')} for intermediate accounts. This reserve is refundable.`,
      detail,
    };
  }
  if (params.preflight.outputAtaExists === false) {
    const rentSol =
      BigInt(params.preflight.estimatedAtaRentLamports) > 0n
        ? formatLamportsAsSol(params.preflight.estimatedAtaRentLamports, 'ceil')
        : '0.00076 SOL';
    return {
      code: 'INSUFFICIENT_SOL_FOR_RENT',
      message: `Not enough SOL to set up ${label} for the first time. Solana needs a one-time refundable reserve (~${rentSol}) to create a storage slot in your wallet—not a Carapace fee—plus a small network fee. Your wallet holds ${availableSol} and needs at least ${requiredSol}. Add a little SOL, then try again.`,
      detail,
    };
  }

  return {
    code: 'INSUFFICIENT_SOL_FOR_RENT',
    message: `Not enough SOL to cover Solana network fees for ${label}. Your wallet holds ${availableSol} and needs at least ${requiredSol}. Add a little SOL, then try again.`,
    detail,
  };
}

function formatAtomicAmountForDisplay(
  atomic: string,
  decimals: number | null | undefined,
  symbol: string | null | undefined,
): string {
  const trimmed = atomic.trim();
  const suffix = symbol && symbol.trim().length > 0 ? ` ${symbol.trim()}` : '';
  if (!/^[0-9]+$/.test(trimmed)) {
    return `0${suffix || ' base units'}`;
  }
  const value = BigInt(trimmed);
  if (decimals === null || decimals === undefined || decimals <= 0) {
    return `${value.toLocaleString('en-US')}${suffix || ' base units'}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = value / factor;
  const fracRaw = String(value % factor).padStart(decimals, '0');
  const trimmedFrac = fracRaw.replace(/0+$/, '');
  const frac =
    trimmedFrac.length >= 2
      ? trimmedFrac.slice(0, 6)
      : fracRaw.slice(0, Math.min(2, decimals));
  return `${whole.toLocaleString('en-US')}.${frac}${suffix}`;
}

export function describeInsufficientInputBalancePreflight(params: {
  readonly preflight: SafeRoutePreflight;
  readonly inputMint: string;
  readonly inputMintSymbol?: string | null | undefined;
  readonly inputMintDecimals?: number | null | undefined;
}): BroadcastRejectionCopy {
  const label = tokenLabel(params.inputMintSymbol, params.inputMint);
  const available = formatAtomicAmountForDisplay(
    params.preflight.walletInputBalanceAtomic ?? '0',
    params.inputMintDecimals,
    params.inputMintSymbol,
  );
  const required = formatAtomicAmountForDisplay(
    params.preflight.requiredInputAmountAtomic,
    params.inputMintDecimals,
    params.inputMintSymbol,
  );
  const detail = `Wallet balance: ${params.preflight.walletInputBalanceAtomic ?? '0'} base units; required: ${params.preflight.requiredInputAmountAtomic} base units for ${params.inputMint}.`;
  return {
    code: 'INSUFFICIENT_FUNDS',
    message: `Not enough ${label} to place this swap. Your wallet holds ${available} and needs ${required}. Add funds or choose a smaller trade size, then try again.`,
    detail,
  };
}

export function describeBroadcastRejection(params: {
  readonly reason: string | undefined;
  readonly technical: string;
  readonly symbol?: string | null | undefined;
  readonly mint?: string | null | undefined;
}): BroadcastRejectionCopy {
  const technical =
    params.technical.trim().length > 0
      ? params.technical.trim()
      : 'RPC broadcast rejected';

  if (
    params.reason === 'TOKEN_ACCOUNT_NOT_INITIALIZED' ||
    params.reason === 'INVALID_TOKEN_ACCOUNT'
  ) {
    return {
      code: params.reason,
      message:
        params.reason === 'INVALID_TOKEN_ACCOUNT'
          ? 'The route uses an invalid token account. Refresh the quote and retry.'
          : 'A token account required by the swap is uninitialized. Refresh the quote and retry.',
      detail: technical,
    };
  }
  if (params.reason === 'INSUFFICIENT_SOL_FOR_RENT') {
    const label = tokenLabel(params.symbol, params.mint);
    return {
      code: params.reason,
      message: `Not enough SOL to set up ${label} for the first time. Solana requires a one-time refundable reserve (~0.00076 SOL) to open a storage slot in your wallet—not a Carapace fee—plus network fees. Add a little SOL, then retry.`,
      detail: technical,
    };
  }
  if (params.reason === 'SLIPPAGE_TOLERANCE_EXCEEDED') {
    return {
      code: params.reason,
      message: 'The price moved past the 1.5% slippage limit. Retry the swap.',
      detail: technical,
    };
  }
  if (params.reason === 'INSUFFICIENT_FUNDS') {
    return {
      code: params.reason,
      message:
        'This wallet does not have enough of the input token or SOL for the swap. Add funds, then retry.',
      detail: technical,
    };
  }
  return {
    code: 'RPC_BROADCAST_REJECTED',
    message: `Wallet signature succeeded, but RPC broadcast rejected: ${technical}`,
    detail: null,
  };
}

export function describePreSignSimulationFailure(params: {
  readonly message: string;
  readonly reason?: string | undefined;
  readonly detail?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly symbol?: string | null | undefined;
  readonly mint?: string | null | undefined;
  readonly transactionVersion?: 0 | 1 | undefined;
}): BroadcastRejectionCopy {
  const versionSuffix =
    params.transactionVersion !== undefined
      ? ` (v${params.transactionVersion})`
      : '';
  const baseMessage = params.message.trim();
  if (params.reason) {
    const mapped = describeBroadcastRejection({
      reason: params.reason,
      technical: params.detail ?? baseMessage,
      symbol: params.symbol,
      mint: params.mint,
    });
    return {
      code: 'PRE_SIGN_SIMULATION_FAILED',
      message: `Blocked before wallet prompt${versionSuffix}: ${mapped.message}`,
      detail: mapped.detail ?? params.detail ?? null,
    };
  }
  if (params.retryable === true) {
    return {
      code: 'PRE_SIGN_SIMULATION_FAILED',
      message: `Temporary Solana RPC sync issue${versionSuffix}: ${baseMessage || 'Could not verify a fresh blockhash. Please retry.'}`,
      detail: params.detail ?? null,
    };
  }
  return {
    code: 'PRE_SIGN_SIMULATION_FAILED',
    message: `Blocked before wallet prompt${versionSuffix}: ${baseMessage || 'Pre-sign simulation failed.'}`,
    detail: params.detail ?? null,
  };
}

export function describeSwapExecutionFailure(params: {
  readonly reason: string | null | undefined;
  readonly err: string | null | undefined;
  readonly symbol?: string | null | undefined;
  readonly mint?: string | null | undefined;
}): BroadcastRejectionCopy {
  const technical =
    params.err && params.err.trim().length > 0
      ? params.err.trim()
      : 'On-chain execution failed';
  if (params.reason) {
    const mapped = describeBroadcastRejection({
      reason: params.reason,
      technical,
      symbol: params.symbol,
      mint: params.mint,
    });
    return {
      code: 'SWAP_EXECUTION_FAILED',
      message: `Transaction landed with an error: ${mapped.message}`,
      detail: mapped.detail ?? technical,
    };
  }
  return {
    code: 'SWAP_EXECUTION_FAILED',
    message: `Transaction landed on Solana with an execution error: ${technical}`,
    detail: technical,
  };
}

export function classifyWalletActionError(
  error: unknown,
  context: {
    readonly symbol?: string | null | undefined;
    readonly mint?: string | null | undefined;
  } = {},
): BroadcastRejectionCopy {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.code.length > 0 &&
    error.message.length > 0
  ) {
    const detail =
      'detail' in error &&
      typeof error.detail === 'string' &&
      error.detail.length > 0
        ? error.detail
        : null;
    return { code: error.code, message: error.message, detail };
  }

  const msg = error instanceof Error ? error.message : String(error);
  const lower = msg.toLowerCase();
  if (
    lower.includes('reject') ||
    lower.includes('declin') ||
    lower.includes('cancel') ||
    lower.includes('user denied')
  ) {
    return {
      code: 'WALLET_SIGNATURE_REJECTED',
      message: 'Wallet signature request was declined in your wallet.',
      detail: null,
    };
  }
  if (WALLET_RENT_OR_FEE_PATTERNS.some((pattern) => pattern.test(msg))) {
    const label = tokenLabel(context.symbol, context.mint);
    return {
      code: 'INSUFFICIENT_SOL_FOR_RENT',
      message: `Not enough SOL to set up ${label} for the first time. Solana requires a one-time refundable reserve (~0.00076 SOL) to open a storage slot in your wallet—not a Carapace fee—plus network fees. Add a little SOL, then retry.`,
      detail: msg.trim().length > 0 ? msg.trim() : null,
    };
  }
  return {
    code: 'WALLET_EXECUTION_ERROR',
    message: msg || 'Transaction build or signing failed.',
    detail: null,
  };
}

export function needsRentReview(
  current: SafeRoutePreflight['intermediateAtasCreated'],
  reviewed?: SafeRoutePreflight['intermediateAtasCreated'],
): boolean {
  if (!current?.length) return false;
  return (
    current.length !== reviewed?.length ||
    current.some(
      ({ address, mint, rentLamports }) =>
        !reviewed.some(
          (previous) =>
            previous.address === address &&
            previous.mint === mint &&
            previous.rentLamports === rentLamports,
        ),
    )
  );
}
