import { describe, expect, it } from 'vitest';
import {
  classifyWalletActionError,
  describeBroadcastRejection,
  describeFirstTimeTokenSetup,
  describeInsufficientSolPreflight,
  formatLamportsAsSol,
} from './broadcast-copy.js';

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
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
  it('explains an uninitialized token account with the symbol and mint', () => {
    const copy = describeBroadcastRejection({
      reason: 'TOKEN_ACCOUNT_NOT_INITIALIZED',
      technical: TECHNICAL,
      symbol: 'JUP',
      mint: JUP_MINT,
    });
    expect(copy.code).toBe('TOKEN_ACCOUNT_NOT_INITIALIZED');
    expect(copy.message).toContain('JUP');
    expect(copy.message).toContain(JUP_MINT);
    expect(copy.message).toContain('0.00076 SOL');
    expect(copy.message).not.toContain('0x1789');
    expect(copy.detail).toBe(TECHNICAL);
  });

  it('uses the mint when the symbol is missing', () => {
    const copy = describeBroadcastRejection({
      reason: 'TOKEN_ACCOUNT_NOT_INITIALIZED',
      technical: TECHNICAL,
      symbol: null,
      mint: JUP_MINT,
    });
    expect(copy.message).toContain(JUP_MINT);
    expect(copy.message).not.toContain('null');
  });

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
});
