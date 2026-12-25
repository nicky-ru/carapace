import {
  SafeRouteBroadcastResponseSchema,
  SafeRouteStatusResponseSchema,
} from '@carapace/schemas';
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

describe('POST /api/v1/swap/usdc-balance', () => {
  const wallet = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  const path = '/api/v1/swap/usdc-balance';
  it('distinguishes a missing account from a failed balance read', async () => {
    const app = createBroadcastApp();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ result: { value: [null, null] } })),
    );
    const empty = await request(app).post(path).send({ wallet });
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(empty.body).toEqual({ amountAtomic: '0', frozen: false });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ result: { value: [] } })),
    );
    const unavailable = await request(app).post(path).send({ wallet });
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error).toBe('BALANCE_UNAVAILABLE');
    expect((await request(app).post(path).send({ wallet: 'bad' })).status).toBe(
      400,
    );
  });
});
describe('POST /api/v1/swap/broadcast', () => {
  it('returns 200 with the signature and Solscan URL including max 5464-char v1 payload', async () => {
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

    const maxV1Res = await request(app)
      .post('/api/v1/swap/broadcast')
      .send({ signedTransactionBase64: 'A'.repeat(5464) });
    expect(maxV1Res.status).toBe(200);
  });

  it('returns 400 for an invalid or oversized body (> 5464 base64 chars)', async () => {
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
      .send({ signedTransactionBase64: 'A'.repeat(5465) });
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

  it('returns 502 INVALID_TOKEN_ACCOUNT for Jupiter custom error 6025', async () => {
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
    expect(rejected.body.reason).toBe('INVALID_TOKEN_ACCOUNT');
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

describe('GET /api/v1/swap/status/:signature', () => {
  it('returns confirmed v1 and v0 statuses with maxSupportedTransactionVersion: 1, no-store, and 60/min quota', async () => {
    const seenGetTxParams: unknown[] = [];
    let currentVersion: 0 | 1 = 1;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
          params?: unknown[];
        };
        if (body.method === 'getSignatureStatuses') {
          return jsonResponse({
            result: {
              value: [
                { slot: 500_001, err: null, confirmationStatus: 'confirmed' },
              ],
            },
          });
        }
        if (body.method === 'getTransaction') {
          seenGetTxParams.push(body.params);
          return jsonResponse({
            result: {
              slot: 500_001,
              blockTime: 1_760_000_000,
              version: currentVersion,
              meta: { err: null, logMessages: [] },
            },
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const app = createBroadcastApp();

    const v1Res = await request(app).get(`/api/v1/swap/status/${SIGNATURE}`);
    expect(v1Res.status).toBe(200);
    expect(v1Res.headers['cache-control']).toBe('no-store');
    expect(v1Res.headers['x-ratelimit-limit']).toBe('60');
    expect(SafeRouteStatusResponseSchema.parse(v1Res.body)).toMatchObject({
      signature: SIGNATURE,
      state: 'confirmed',
      confirmationStatus: 'confirmed',
      transactionVersion: 1,
      err: null,
    });
    expect(seenGetTxParams[0]).toEqual([
      SIGNATURE,
      {
        encoding: 'json',
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 1,
      },
    ]);

    currentVersion = 0;
    const v0Res = await request(app).get(`/api/v1/swap/status/${SIGNATURE}`);
    expect(v0Res.status).toBe(200);
    expect(v0Res.body.transactionVersion).toBe(0);
  });

  it('requires finalized expiry followed by an explicit history miss', async () => {
    const app = createBroadcastApp();
    const path = `/api/v1/swap/status/${SIGNATURE}?lastValidBlockHeight=`;
    await request(app).get(`${path}-1`).expect(400);
    const rpc = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { method, params } = JSON.parse(String(init?.body));
      if (method === 'getBlockHeight') {
        expect(params).toEqual([{ commitment: 'finalized' }]);
        return jsonResponse({ result: 100 });
      }
      expect(params).toEqual([[SIGNATURE], { searchTransactionHistory: true }]);
      return jsonResponse({ result: { value: [null] } });
    });
    vi.stubGlobal('fetch', rpc);
    expect((await request(app).get(`${path}100`)).body.state).toBe('not_found');
    expect((await request(app).get(`${path}99`)).body).toMatchObject({
      state: 'expired',
      finalizedBlockHeight: 100,
    });
    rpc
      .mockResolvedValueOnce(jsonResponse({ result: 101 }))
      .mockResolvedValueOnce(
        jsonResponse({
          result: { value: [{ confirmationStatus: 'processed', err: null }] },
        }),
      );
    expect((await request(app).get(`${path}99`)).body.state).toBe('pending');
    rpc
      .mockResolvedValueOnce(jsonResponse({ result: 102 }))
      .mockResolvedValueOnce(jsonResponse({ result: { value: [] } }));
    await request(app).get(`${path}99`).expect(502);
    rpc.mockResolvedValueOnce(jsonResponse({ error: { message: 'offline' } }));
    await request(app).get(`${path}99`).expect(502);
  });
  it('returns failed, pending, not_found, 400 invalid signature, and redacted 502', async () => {
    const app = createBroadcastApp();

    const invalid = await request(app).get('/api/v1/swap/status/not-a-sig');
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('INVALID_SIGNATURE');
    expect(invalid.headers['cache-control']).toBe('no-store');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
        };
        if (body.method === 'getSignatureStatuses') {
          return jsonResponse({
            result: {
              value: [
                {
                  slot: 500_002,
                  err: { InstructionError: [1, { Custom: 6001 }] },
                  confirmationStatus: 'confirmed',
                },
              ],
            },
          });
        }
        return jsonResponse({
          result: {
            slot: 500_002,
            version: 1,
            meta: {
              err: { InstructionError: [1, { Custom: 6001 }] },
              logMessages: ['custom program error: 0x1771'],
            },
          },
        });
      }),
    );

    const failed = await request(app).get(`/api/v1/swap/status/${SIGNATURE}`);
    expect(failed.status).toBe(200);
    expect(failed.body.state).toBe('failed');
    expect(failed.body.reason).toBe('SLIPPAGE_TOLERANCE_EXCEEDED');
    expect(failed.body.transactionVersion).toBe(1);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          result: {
            value: [
              { slot: 500_003, err: null, confirmationStatus: 'processed' },
            ],
          },
        }),
      ),
    );
    const pending = await request(app).get(`/api/v1/swap/status/${SIGNATURE}`);
    expect(pending.status).toBe(200);
    expect(pending.body.state).toBe('pending');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ result: { value: [null] } })),
    );
    const notFound = await request(app).get(`/api/v1/swap/status/${SIGNATURE}`);
    expect(notFound.status).toBe(200);
    expect(notFound.body.state).toBe('not_found');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          error: { code: 403, message: `Denied via ${RPC_URL}` },
        }),
      ),
    );
    const degraded = await request(app).get(`/api/v1/swap/status/${SIGNATURE}`);
    expect(degraded.status).toBe(502);
    expect(degraded.body.error).toBe('RPC_STATUS_UNAVAILABLE');
    expect(JSON.stringify(degraded.body)).not.toContain('SUPER_SECRET');
    expect(JSON.stringify(degraded.body)).not.toContain(RPC_URL);
  });
});
