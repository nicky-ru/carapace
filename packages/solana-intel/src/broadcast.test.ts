import { describe, expect, it, vi } from 'vitest';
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
      return true;
    });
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
