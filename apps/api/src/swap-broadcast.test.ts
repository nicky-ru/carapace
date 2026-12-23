import { SafeRouteBroadcastResponseSchema } from '@carapace/schemas';
import { createSolanaGuardService } from '@carapace/solana-intel';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createCarapaceApp } from './app.js';
import { parseApiEnv } from './env.js';

const SIGNATURE = '5'.repeat(88);
const SIGNED_TX = 'A'.repeat(128);
const RPC_URL = 'https://rpc.example.com/?api-key=SUPER_SECRET';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createBroadcastApp() {
  const env = parseApiEnv({
    PUBLIC_BASE_URL: 'https://api.carapace.test',
    COINGECKO_MODE: 'replay',
    TRUST_PROXY_HOPS: '1',
    SOLANA_RPC_URL: RPC_URL,
  });
  const service = createSolanaGuardService({
    coingeckoMode: 'replay',
    now: () => Date.parse('2026-12-15T09:00:00Z'),
  });
  return createCarapaceApp({
    env,
    service,
    now: () => Date.parse('2026-12-15T09:00:00Z'),
  });
}

describe('POST /api/v1/swap/broadcast', () => {
  it('returns 200 with the signature and Solscan URL', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toBe(RPC_URL);
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: SIGNATURE });
    });
    vi.stubGlobal('fetch', fetchMock);
    const app = createBroadcastApp();

    const res = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: SIGNED_TX });

    expect(res.status).toBe(200);
    expect(res.headers['x-ratelimit-limit']).toBe('10');
    expect(SafeRouteBroadcastResponseSchema.parse(res.body)).toEqual({
      signature: SIGNATURE,
      explorerUrl: `https://solscan.io/tx/${SIGNATURE}`,
    });
    expect(JSON.stringify(res.body)).not.toContain('SUPER_SECRET');
  });

  it('returns 400 for an invalid or oversized body', async () => {
    const app = createBroadcastApp();

    const invalid = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: `!${'A'.repeat(63)}` });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('INVALID_REQUEST');
    expect(invalid.body.details).toEqual({
      formErrors: [],
      fieldErrors: { signedTransactionBase64: [expect.any(String)] },
    });

    const oversized = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: 'A'.repeat(4097) });
    expect(oversized.status).toBe(400);
    expect(oversized.body.error).toBe('INVALID_REQUEST');
  });

  it('returns 502 RPC_BROADCAST_REJECTED without the RPC api key', async () => {
    const fetchMock = vi.fn(async () =>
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
    vi.stubGlobal('fetch', fetchMock);
    const app = createBroadcastApp();

    const forbidden = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: SIGNED_TX });

    expect(forbidden.status).toBe(502);
    expect(forbidden.body.code).toBe('RPC_BROADCAST_REJECTED');
    expect(typeof forbidden.body.message).toBe('string');
    expect(JSON.stringify(forbidden.body)).not.toContain('SUPER_SECRET');
    expect(JSON.stringify(forbidden.body)).not.toContain('api-key');
    expect(JSON.stringify(forbidden.body)).not.toContain(RPC_URL);

    const simulationFetch = vi.fn(async () =>
      jsonResponse({
        jsonrpc: '2.0',
        error: {
          code: -32002,
          message: `Transaction simulation failed via ${RPC_URL}`,
        },
      }),
    );
    vi.stubGlobal('fetch', simulationFetch);

    const simulation = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: SIGNED_TX });

    expect(simulation.status).toBe(502);
    expect(simulation.body.code).toBe('RPC_BROADCAST_REJECTED');
    expect(simulation.body.reason).toBeUndefined();
    expect(JSON.stringify(simulation.body)).not.toContain('SUPER_SECRET');
    expect(simulation.body.message).toContain('Transaction simulation failed');
  });

  it('returns 502 TOKEN_ACCOUNT_NOT_INITIALIZED for Jupiter custom error 6025', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        jsonrpc: '2.0',
        error: {
          code: -32002,
          message: `Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1789 via ${RPC_URL}`,
          data: {
            err: { InstructionError: [2, { Custom: 6025 }] },
            logs: [
              'Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1789',
            ],
          },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const app = createBroadcastApp();

    const rejected = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: SIGNED_TX });

    expect(rejected.status).toBe(502);
    expect(rejected.body.code).toBe('RPC_BROADCAST_REJECTED');
    expect(rejected.body.reason).toBe('TOKEN_ACCOUNT_NOT_INITIALIZED');
    expect(rejected.body.message).toContain('token account');
    expect(rejected.body.detail).toContain('0x1789');
    expect(JSON.stringify(rejected.body)).not.toContain('SUPER_SECRET');
    expect(JSON.stringify(rejected.body)).not.toContain('api-key');
    expect(JSON.stringify(rejected.body)).not.toContain(RPC_URL);
  });

  it('returns 502 INSUFFICIENT_SOL_FOR_RENT without leaking the RPC api key', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        jsonrpc: '2.0',
        error: {
          code: -32002,
          message: `Transaction simulation failed: Transfer: insufficient lamports 500000, need 2039280 via ${RPC_URL}`,
          data: {
            err: { InsufficientFundsForRent: { account_index: 1 } },
            logs: ['Transfer: insufficient lamports 500000, need 2039280'],
          },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const app = createBroadcastApp();

    const rejected = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: SIGNED_TX });

    expect(rejected.status).toBe(502);
    expect(rejected.body.code).toBe('RPC_BROADCAST_REJECTED');
    expect(rejected.body.reason).toBe('INSUFFICIENT_SOL_FOR_RENT');
    expect(rejected.body.message).toContain('refundable');
    expect(rejected.body.message).toContain('not a Carapace fee');
    expect(rejected.body.detail).toContain('insufficient lamports');
    expect(JSON.stringify(rejected.body)).not.toContain('SUPER_SECRET');
    expect(JSON.stringify(rejected.body)).not.toContain('api-key');
    expect(JSON.stringify(rejected.body)).not.toContain(RPC_URL);
  });
});
