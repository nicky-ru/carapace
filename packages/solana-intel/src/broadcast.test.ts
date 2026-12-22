import { describe, expect, it, vi } from 'vitest';
import { classifyRpcBroadcastError } from './broadcast-error.js';
import {
  SolanaRpcBroadcastError,
  broadcastSignedTransaction,
} from './solana-rpc.js';

const SIGNATURE = '5'.repeat(88);
const SIGNED_TX = 'A'.repeat(128);
const RPC_URL = 'https://rpc.example.com/?api-key=SUPER_SECRET';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('broadcastSignedTransaction', () => {
  it('posts sendTransaction and returns a non-empty signature', async () => {
    const fetchFn = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({ jsonrpc: '2.0', id: 1, result: SIGNATURE }),
    );

    const signature = await broadcastSignedTransaction({
      rpcUrl: RPC_URL,
      signedTransactionBase64: SIGNED_TX,
      skipPreflight: true,
      maxRetries: 0,
      fetchFn,
    });

    expect(signature).toBe(SIGNATURE);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const call = fetchFn.mock.calls[0];
    if (!call) {
      throw new Error('expected sendTransaction fetch');
    }
    const [url, init] = call;
    expect(url).toBe(RPC_URL);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'sendTransaction',
      params: [
        SIGNED_TX,
        {
          encoding: 'base64',
          skipPreflight: true,
          preflightCommitment: 'confirmed',
          maxRetries: 0,
        },
      ],
    });
  });

  it('strips the RPC URL and api key from HTTP 403 and simulation errors', async () => {
    const forbidden = vi.fn(async () =>
      jsonResponse(
        {
          jsonrpc: '2.0',
          error: {
            code: 403,
            message: `Access forbidden at ${RPC_URL}`,
          },
        },
        403,
      ),
    );

    await expect(
      broadcastSignedTransaction({
        rpcUrl: RPC_URL,
        signedTransactionBase64: SIGNED_TX,
        fetchFn: forbidden,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(SolanaRpcBroadcastError);
      const typed = error as SolanaRpcBroadcastError;
      expect(typed.httpStatus).toBe(403);
      expect(typed.rpcCode).toBe(403);
      expect(typed.message).not.toContain('SUPER_SECRET');
      expect(typed.message).not.toContain(RPC_URL);
      expect(typed.message).toContain('Access forbidden');
      return true;
    });

    const simulation = vi.fn(async () =>
      jsonResponse({
        jsonrpc: '2.0',
        error: {
          code: -32002,
          message: `Transaction simulation failed via ${RPC_URL}`,
        },
      }),
    );

    await expect(
      broadcastSignedTransaction({
        rpcUrl: RPC_URL,
        signedTransactionBase64: SIGNED_TX,
        fetchFn: simulation,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(SolanaRpcBroadcastError);
      const typed = error as SolanaRpcBroadcastError;
      expect(typed.httpStatus).toBe(200);
      expect(typed.rpcCode).toBe(-32002);
      expect(typed.message).not.toContain('SUPER_SECRET');
      expect(typed.message).toContain('Transaction simulation failed');
      expect(typed.reason).toBeNull();
      return true;
    });
  });

  it('classifies Jupiter 6025, 6001, and 6024 and leaves unknown errors unclassified', () => {
    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1789',
        data: {
          err: { InstructionError: [2, { Custom: 6025 }] },
          logs: [
            'Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1789',
          ],
        },
      }),
    ).toBe('TOKEN_ACCOUNT_NOT_INITIALIZED');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message: 'Transaction simulation failed: custom program error: 0x1771',
      }),
    ).toBe('SLIPPAGE_TOLERANCE_EXCEEDED');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message: 'Transaction simulation failed',
        data: {
          err: { InstructionError: [1, { Custom: 6024 }] },
        },
      }),
    ).toBe('INSUFFICIENT_FUNDS');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1',
        data: { err: { InstructionError: [0, { Custom: 1 }] } },
      }),
    ).toBeNull();
  });

  it('maps a 6025 simulation failure without leaking the RPC api key', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        jsonrpc: '2.0',
        error: {
          code: -32002,
          message: `Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1789 via ${RPC_URL}`,
          data: {
            err: { InstructionError: [2, { Custom: 6025 }] },
            logs: ['Program log: Error: InvalidTokenAccount'],
          },
        },
      }),
    );

    await expect(
      broadcastSignedTransaction({
        rpcUrl: RPC_URL,
        signedTransactionBase64: SIGNED_TX,
        fetchFn,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(SolanaRpcBroadcastError);
      const typed = error as SolanaRpcBroadcastError;
      expect(typed.reason).toBe('TOKEN_ACCOUNT_NOT_INITIALIZED');
      expect(typed.message).toContain('token account');
      expect(typed.detail).toContain('0x1789');
      expect(typed.message).not.toContain('SUPER_SECRET');
      expect(typed.detail).not.toContain('SUPER_SECRET');
      expect(typed.detail).not.toContain(RPC_URL);
      return true;
    });
  });

  it('classifies Anchor 3012 AccountNotInitialized and Solana rent/fee shortages', () => {
    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Error processing Instruction 2: custom program error: 0xbc4',
        data: {
          err: { InstructionError: [2, { Custom: 3012 }] },
          logs: ['Program log: AnchorError: AccountNotInitialized'],
        },
      }),
    ).toBe('TOKEN_ACCOUNT_NOT_INITIALIZED');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Transaction results in an account (1) with insufficient funds for rent',
        data: { err: { InsufficientFundsForRent: { account_index: 1 } } },
      }),
    ).toBe('INSUFFICIENT_SOL_FOR_RENT');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message: 'Transaction simulation failed: InsufficientFundsForFee',
        data: { err: 'InsufficientFundsForFee' },
      }),
    ).toBe('INSUFFICIENT_SOL_FOR_RENT');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.',
        data: { err: 'AccountNotFound' },
      }),
    ).toBe('INSUFFICIENT_SOL_FOR_RENT');

    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1',
        data: {
          err: { InstructionError: [0, { Custom: 1 }] },
          logs: [
            'Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL invoke [1]',
            'Program 11111111111111111111111111111111 invoke [2]',
            'Transfer: insufficient lamports 500000, need 2039280',
          ],
        },
      }),
    ).toBe('INSUFFICIENT_SOL_FOR_RENT');

    // Bare Custom: 1 without rent/lamport logs stays unclassified
    expect(
      classifyRpcBroadcastError({
        code: -32002,
        message:
          'Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1',
        data: { err: { InstructionError: [0, { Custom: 1 }] } },
      }),
    ).toBeNull();
  });

  it('rejects an empty JSON-RPC result', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ jsonrpc: '2.0', result: '   ' }),
    );

    await expect(
      broadcastSignedTransaction({
        rpcUrl: 'https://rpc.example.com',
        signedTransactionBase64: SIGNED_TX,
        fetchFn,
      }),
    ).rejects.toBeInstanceOf(SolanaRpcBroadcastError);
  });
});
