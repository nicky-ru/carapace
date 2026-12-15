import { describe, expect, it } from 'vitest';
import { describeBroadcastRejection } from './broadcast-copy.js';

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const TECHNICAL =
  'HTTP 200 code -32002: Transaction simulation failed: custom program error: 0x1789';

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
    expect(copy.message).toContain('0.002 SOL');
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

  it('writes short copy for slippage and insufficient funds', () => {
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
