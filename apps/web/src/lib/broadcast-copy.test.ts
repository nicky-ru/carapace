import { describe, expect, it, vi } from 'vitest';
import { CarapaceApiError, buildSafeRouteSwap } from './api-client.js';
import {
  classifyWalletActionError,
  describeBroadcastRejection,
  describeFirstTimeTokenSetup,
  describeInsufficientInputBalancePreflight,
  describeInsufficientSolPreflight,
  describePreSignSimulationFailure,
  formatLamportsAsSol,
  needsRentReview,
} from './broadcast-copy.js';

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const TECHNICAL =
  'HTTP 200 code -32002: Transaction simulation failed: custom program error: 0x1789';

const BANNED_UI_WORDS = [
  /\bdeposit\b/i,
  /\bvault\b/i,
  /\bwithdraw\b/i,
  /\byield\b/i,
  /\bstake\b/i,
  /\bdegen\b/i,
];

describe('describeBroadcastRejection', () => {
  it.each(['TOKEN_ACCOUNT_NOT_INITIALIZED', 'INVALID_TOKEN_ACCOUNT'])(
    'avoids guessing the failed account for %s',
    (reason) => {
      const copy = describeBroadcastRejection({
        reason,
        technical: TECHNICAL,
        symbol: 'JUP',
        mint: JUP_MINT,
      });
      expect(copy.code).toBe(reason);
      expect(copy.message).not.toMatch(/JUP|jup.ag|tiny swap/);
      expect(copy.detail).toBe(TECHNICAL);
    },
  );
  it('writes short copy for slippage, insufficient funds, and insufficient SOL for rent', () => {
    const slippage = describeBroadcastRejection({
      reason: 'SLIPPAGE_TOLERANCE_EXCEEDED',
      technical: 'HTTP 200 code -32002: custom program error: 0x1771',
    });
    expect(slippage.code).toBe('SLIPPAGE_TOLERANCE_EXCEEDED');
    expect(slippage.message).toContain('1.5%');
    expect(slippage.detail).toContain('0x1771');

    const funds = describeBroadcastRejection({
      reason: 'INSUFFICIENT_FUNDS',
      technical: 'HTTP 200 code -32002: custom program error: 0x1788',
    });
    expect(funds.code).toBe('INSUFFICIENT_FUNDS');
    expect(funds.message).toContain('SOL');
    expect(funds.detail).toContain('0x1788');

    const rent = describeBroadcastRejection({
      reason: 'INSUFFICIENT_SOL_FOR_RENT',
      technical:
        'HTTP 200 code -32002: Transfer: insufficient lamports 500000, need 754475',
      symbol: 'JUP',
      mint: JUP_MINT,
    });
    expect(rent.code).toBe('INSUFFICIENT_SOL_FOR_RENT');
    expect(rent.message).toContain('JUP');
    expect(rent.message).toContain('refundable reserve');
    expect(rent.message).toContain('not a Carapace fee');
    expect(rent.detail).toContain('insufficient lamports');
    for (const pattern of BANNED_UI_WORDS) {
      expect(pattern.test(rent.message)).toBe(false);
    }
  });

  it('keeps an unknown rejection as the technical headline', () => {
    const copy = describeBroadcastRejection({
      reason: undefined,
      technical: TECHNICAL,
      symbol: 'JUP',
      mint: JUP_MINT,
    });
    expect(copy.code).toBe('RPC_BROADCAST_REJECTED');
    expect(copy.message).toContain('0x1789');
    expect(copy.detail).toBeNull();
  });
});

describe('first-time token setup notices and SOL preflight copy', () => {
  it('formats lamports as SOL using exact BigInt math', () => {
    expect(formatLamportsAsSol('754475', 'ceil')).toBe('0.00076 SOL');
    expect(formatLamportsAsSol('1545000', 'ceil')).toBe('0.00155 SOL');
    expect(formatLamportsAsSol('2039280', 'ceil')).toBe('0.00204 SOL');
    expect(formatLamportsAsSol('500000', 'floor')).toBe('0.00050 SOL');
    expect(formatLamportsAsSol('2985160', 'ceil')).toBe('0.00299 SOL');
    expect(formatLamportsAsSol('0', 'floor')).toBe('0.00000 SOL');
  });

  it('writes beginner-friendly non-fee copy for first-time token setup', () => {
    const defaultNotice = describeFirstTimeTokenSetup({
      symbol: 'JUP',
      mint: JUP_MINT,
    });
    expect(defaultNotice.title).toContain('Not a Carapace Fee');
    expect(defaultNotice.message).toContain('JUP');
    expect(defaultNotice.message).toContain('0.00076 SOL');
    expect(defaultNotice.message).toContain('Carapace takes $0');
    expect(defaultNotice.message).toContain('refundable');

    const confirmedNotice = describeFirstTimeTokenSetup({
      symbol: 'NVDAx',
      preflight: {
        outputAtaAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
        outputAtaExists: false,
        outputAtaInstructionAdded: true,
        outputTokenProgram: 'token-2022',
        walletSolLamports: '10000000',
        estimatedAtaRentLamports: '2157600',
        estimatedNetworkFeeLamports: '55000',
        minimumRequiredLamports: '3103480',
        hasSufficientSol: true,
        inputAtaAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        walletInputBalanceAtomic: '100000000',
        requiredInputAmountAtomic: '100000000',
        hasSufficientInputBalance: true,
      },
    });
    expect(confirmedNotice.message).toContain('First time buying NVDAx');
    expect(confirmedNotice.message).toContain('0.00216 SOL');
    expect(confirmedNotice.message).toContain('Carapace takes $0');
    for (const pattern of BANNED_UI_WORDS) {
      expect(pattern.test(defaultNotice.message)).toBe(false);
      expect(pattern.test(confirmedNotice.message)).toBe(false);
    }
  });

  it('formats preflight insufficient SOL errors and classifies wallet rent errors', () => {
    const preflightCopy = describeInsufficientSolPreflight({
      symbol: 'JUP',
      mint: JUP_MINT,
      preflight: {
        outputAtaAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
        outputAtaExists: false,
        outputAtaInstructionAdded: true,
        outputTokenProgram: 'spl-token',
        walletSolLamports: '500000',
        estimatedAtaRentLamports: '2039280',
        estimatedNetworkFeeLamports: '55000',
        minimumRequiredLamports: '2985160',
        hasSufficientSol: false,
        inputAtaAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        walletInputBalanceAtomic: '100000000',
        requiredInputAmountAtomic: '100000000',
        hasSufficientInputBalance: true,
      },
    });
    expect(preflightCopy.code).toBe('INSUFFICIENT_SOL_FOR_RENT');
    expect(preflightCopy.message).toContain('0.00050 SOL');
    expect(preflightCopy.message).toContain('0.00299 SOL');
    expect(preflightCopy.message).toContain('not a Carapace fee');
    expect(preflightCopy.detail).toContain('500000 lamports');

    const walletRentError = classifyWalletActionError(
      new Error(
        'Simulation failed: Transfer: insufficient lamports 500000, need 2039280',
      ),
      { symbol: 'JUP', mint: JUP_MINT },
    );
    expect(walletRentError.code).toBe('INSUFFICIENT_SOL_FOR_RENT');
    expect(walletRentError.message).toContain('not a Carapace fee');
    expect(walletRentError.detail).toContain('insufficient lamports');

    const declined = classifyWalletActionError(
      new Error('User rejected the request.'),
    );
    expect(declined.code).toBe('WALLET_SIGNATURE_REJECTED');
  });

  it('formats preflight insufficient input token balance copy cleanly for SPL, SOL, and unknown decimals', () => {
    const basePreflight = {
      outputAtaAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
      outputAtaExists: false,
      outputAtaInstructionAdded: true,
      outputTokenProgram: 'spl-token' as const,
      walletSolLamports: '10000000',
      estimatedAtaRentLamports: '754475',
      estimatedNetworkFeeLamports: '5000',
      minimumRequiredLamports: '1089075',
      hasSufficientSol: true,
      inputAtaAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      hasSufficientInputBalance: false,
    };

    const zeroUsdc = describeInsufficientInputBalancePreflight({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      preflight: {
        ...basePreflight,
        walletInputBalanceAtomic: '0',
        requiredInputAmountAtomic: '17400000',
      },
    });
    expect(zeroUsdc.code).toBe('INSUFFICIENT_FUNDS');
    expect(zeroUsdc.message).toContain('0.00 USDC');
    expect(zeroUsdc.message).toContain('17.40 USDC');
    expect(zeroUsdc.detail).toContain('0 base units');
    expect(zeroUsdc.detail).toContain('17400000 base units');

    const partialUsdc = describeInsufficientInputBalancePreflight({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      preflight: {
        ...basePreflight,
        walletInputBalanceAtomic: '5000000',
        requiredInputAmountAtomic: '17400000',
      },
    });
    expect(partialUsdc.message).toContain('5.00 USDC');
    expect(partialUsdc.message).toContain('17.40 USDC');

    const solCopy = describeInsufficientInputBalancePreflight({
      inputMint: WSOL_MINT,
      inputMintSymbol: 'SOL',
      inputMintDecimals: 9,
      preflight: {
        ...basePreflight,
        inputAtaAddress: null,
        walletInputBalanceAtomic: '123450000',
        requiredInputAmountAtomic: '500000000',
      },
    });
    expect(solCopy.message).toContain('0.12345 SOL');
    expect(solCopy.message).toContain('0.50 SOL');

    const unknownDecimals = describeInsufficientInputBalancePreflight({
      inputMint: JUP_MINT,
      inputMintSymbol: null,
      inputMintDecimals: null,
      preflight: {
        ...basePreflight,
        walletInputBalanceAtomic: '10',
        requiredInputAmountAtomic: '100',
      },
    });
    expect(unknownDecimals.message).toContain(JUP_MINT);
    expect(unknownDecimals.message).toContain('10 base units');
    expect(unknownDecimals.message).toContain('100 base units');

    for (const copy of [zeroUsdc, partialUsdc, solCopy, unknownDecimals]) {
      for (const pattern of BANNED_UI_WORDS) {
        expect(pattern.test(copy.message)).toBe(false);
      }
    }
  });
});

it('requires review before signing when a rebuild changes intermediate rent or accounts', () => {
  const account = {
    address: JUP_MINT,
    mint: USDC_MINT,
    rentLamports: '754475',
  };
  expect(needsRentReview(undefined)).toBe(false);
  expect(needsRentReview([], [account])).toBe(false);
  expect(needsRentReview([account])).toBe(true);
  expect(needsRentReview([account], [{ ...account }])).toBe(false);
  expect(
    needsRentReview([account], [{ ...account, rentLamports: '754476' }]),
  ).toBe(true);
  expect(needsRentReview([account], [{ ...account, address: WSOL_MINT }])).toBe(
    true,
  );
});

it('parses structured 422 SwapFundingError preflight and preserves intermediate ATA rent copy', async () => {
  const preflightPayload = {
    outputAtaAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
    outputAtaExists: false,
    outputAtaInstructionAdded: true,
    outputTokenProgram: 'token-2022' as const,
    walletSolLamports: '500000',
    intermediateAtasCreated: [
      {
        address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        mint: USDC_MINT,
        rentLamports: '2039280',
      },
    ],
    estimatedIntermediateAtaRentLamports: '2039280',
    estimatedAtaRentLamports: '4196880',
    estimatedNetworkFeeLamports: '5000',
    minimumRequiredLamports: '5092760',
    hasSufficientSol: false,
    inputAtaAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    walletInputBalanceAtomic: '10000000',
    requiredInputAmountAtomic: '5000000',
    hasSufficientInputBalance: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: 'INSUFFICIENT_SOL',
            message: 'Insufficient SOL.',
            verdict: 'EXECUTE',
            auditHash: 'a'.repeat(64),
            inputMint: USDC_MINT,
            inputMintSymbol: 'USDC',
            inputMintDecimals: 6,
            walletInputBalanceAtomic: '10000000',
            requiredInputAmountAtomic: '5000000',
            walletSolLamports: '500000',
            minimumRequiredLamports: '5092760',
            preflight: preflightPayload,
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    ),
  );

  try {
    await buildSafeRouteSwap(
      {
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '5000000',
        takerPublicKey: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      },
      'live',
    );
    expect.unreachable('Expected buildSafeRouteSwap to throw');
  } catch (error) {
    expect(error).toBeInstanceOf(CarapaceApiError);
    const apiErr = error as CarapaceApiError;
    expect(apiErr.code).toBe('INSUFFICIENT_SOL');
    expect(apiErr.status).toBe(422);
    expect(apiErr.inputMint).toBe(USDC_MINT);
    expect(apiErr.inputMintSymbol).toBe('USDC');
    expect(apiErr.inputMintDecimals).toBe(6);
    expect(apiErr.preflight).toEqual(preflightPayload);
    if (!apiErr.preflight) {
      throw new Error('Expected preflight on CarapaceApiError');
    }
    const copy = describeInsufficientSolPreflight({
      preflight: apiErr.preflight,
      symbol: 'JUP',
      mint: JUP_MINT,
    });
    expect(copy.message).toContain('intermediate accounts');
    expect(copy.message).toContain('refundable');
    expect(copy.detail).toContain('500000 lamports');
    for (const pattern of BANNED_UI_WORDS) {
      expect(pattern.test(copy.message)).toBe(false);
    }
  }
});

it('parses retryable 503 PRE_SIGN_SIMULATION_FAILED and renders calm retry copy', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: 'PRE_SIGN_SIMULATION_FAILED',
            pass: 'final',
            message:
              'Pre-sign simulation could not verify a fresh Solana blockhash after refreshing from RPC. Retry in 2s.',
            verdict: 'CAUTION',
            auditHash: 'b'.repeat(64),
            transactionVersion: 1,
            detail: 'BlockhashNotFound',
            blockhashRefreshed: true,
            blockhashRefreshAttempts: 2,
            retryable: true,
            retryAfterSeconds: 2,
          }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        ),
    ),
  );

  try {
    await buildSafeRouteSwap(
      {
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '5000000',
        takerPublicKey: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        transactionVersion: 1,
      },
      'live',
    );
    expect.unreachable('Expected buildSafeRouteSwap to throw');
  } catch (error) {
    expect(error).toBeInstanceOf(CarapaceApiError);
    const apiErr = error as CarapaceApiError;
    expect(apiErr.code).toBe('PRE_SIGN_SIMULATION_FAILED');
    expect(apiErr.status).toBe(503);
    expect(apiErr.retryable).toBe(true);
    const copy = describePreSignSimulationFailure({
      message: apiErr.message,
      detail: apiErr.detail,
      retryable: apiErr.retryable,
      transactionVersion: apiErr.transactionVersion,
    });
    expect(copy.code).toBe('PRE_SIGN_SIMULATION_FAILED');
    expect(copy.message).toContain('Temporary Solana RPC sync issue (v1)');
    expect(copy.message).not.toContain('Blocked before wallet prompt');
    for (const pattern of BANNED_UI_WORDS) {
      expect(pattern.test(copy.message)).toBe(false);
    }
  }
});
