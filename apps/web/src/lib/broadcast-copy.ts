interface BroadcastRejectionCopy {
  readonly code: string;
  readonly message: string;
  readonly detail: string | null;
}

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

  if (params.reason === 'TOKEN_ACCOUNT_NOT_INITIALIZED') {
    const label = tokenLabel(params.symbol, params.mint);
    return {
      code: params.reason,
      message: `Your wallet has no token account for ${label} yet. Receive a small amount of it, or make a tiny swap into it in your wallet or on jup.ag (about 0.002 SOL refundable rent), then retry.`,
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
