import { USDC_MINT } from '@carapace/schemas';
import {
  SPL_TOKEN_PROGRAM_ID,
  createSolanaGuardService,
} from '@carapace/solana-intel';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createCarapaceApp } from './app.js';
import { parseApiEnv } from './env.js';

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createTestApp(mode: 'auto' | 'replay') {
  const env = parseApiEnv({
    PUBLIC_BASE_URL: 'https://api.carapace.test',
    COINGECKO_MODE: mode,
  });
  const service = createSolanaGuardService({
    coingeckoMode: mode,
    now: () => Date.parse('2026-12-30T15:00:00Z'),
  });
  return createCarapaceApp({ env, service });
}

function postMcpTool(
  app: ReturnType<typeof createTestApp>,
  name: string,
  args: Record<string, unknown>,
  id: number,
) {
  return request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .send({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
      },
    });
}

function expectHttpAndMcpErrorParity(
  httpRes: request.Response,
  mcpRes: request.Response,
  expectedStatus: number,
  expectedError: string,
) {
  expect(httpRes.status).toBe(expectedStatus);
  expect(httpRes.body.error).toBe(expectedError);
  expect(mcpRes.status).toBe(200);
  expect(mcpRes.body.result.isError).toBe(true);
  expect(mcpRes.body.result.structuredContent).toEqual(httpRes.body);
  expect(String(mcpRes.body.result.content[0].text)).toBe(httpRes.text);
}

describe('cross-surface HTTP and MCP equity safety parity', () => {
  it('rejects JUP with byte-identical UNSUPPORTED_INSTRUMENT payloads on HTTP and MCP', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          typeof input === 'string' ? input : input.toString(),
        );
        if (
          url.hostname === 'api.xstocks.fi' &&
          url.pathname === '/api/v2/public/assets'
        ) {
          return jsonResponse({
            data: [
              {
                symbol: 'NVDAx',
                address: NVDAX_MINT,
                underlyingTicker: 'NVDA',
              },
            ],
          });
        }
        if (url.hostname === 'api.geckoterminal.com') {
          return jsonResponse({ data: [] });
        }
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            method?: string;
            params?: unknown[];
          };
          if (body.method === 'getAccountInfo') {
            return jsonResponse({
              jsonrpc: '2.0',
              result: {
                context: { slot: 500_000_000 },
                value: {
                  owner: SPL_TOKEN_PROGRAM_ID,
                  data: {
                    program: 'spl-token',
                    parsed: {
                      type: 'mint',
                      info: {
                        decimals: 6,
                        supply: '1000000000000000',
                        isInitialized: true,
                        mintAuthority: null,
                        freezeAuthority: null,
                      },
                    },
                  },
                },
              },
            });
          }
          if (body.method === 'getTokenLargestAccounts') {
            return jsonResponse({
              jsonrpc: '2.0',
              result: { context: { slot: 500_000_000 }, value: [] },
            });
          }
        }
        return jsonResponse({}, 404);
      }),
    );
    const app = createTestApp('auto');

    const guardArgs = {
      mint: JUP_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '1000000',
    };
    const [httpGuardPost, httpGuardGet, mcpGuard] = await Promise.all([
      request(app).post('/api/v1/guard/solana').send(guardArgs),
      request(app)
        .get(`/api/v1/guard/solana/${JUP_MINT}`)
        .query({ inputMint: USDC_MINT, amountAtomic: '1000000' }),
      postMcpTool(app, 'carapace_guard_solana', guardArgs, 1),
    ]);

    expect(httpGuardPost.headers['cache-control']).toBe('no-store');
    expect(httpGuardGet.headers['cache-control']).toBe('no-store');
    expect(httpGuardGet.body).toEqual(httpGuardPost.body);
    expectHttpAndMcpErrorParity(
      httpGuardPost,
      mcpGuard,
      422,
      'UNSUPPORTED_INSTRUMENT',
    );
    expect(httpGuardPost.body.reasonCode).toBe('UNSUPPORTED_INSTRUMENT');

    const swapArgs = {
      ...guardArgs,
      takerPublicKey: TAKER_WALLET,
      transactionVersion: 1,
      acknowledgeCaution: true,
    };
    const [httpSwap, mcpSwap] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(swapArgs),
      postMcpTool(app, 'carapace_build_safe_swap', swapArgs, 2),
    ]);
    expect(httpSwap.headers['cache-control']).toBe('no-store');
    expectHttpAndMcpErrorParity(
      httpSwap,
      mcpSwap,
      422,
      'UNSUPPORTED_INSTRUMENT',
    );
    expect(httpSwap.body).not.toHaveProperty('unsignedTransactionBase64');
  });

  it('blocks replay swaps identically across HTTP and MCP without upgrading explicit HTTP replay to live', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const replayApp = createTestApp('replay');
    const liveApp = createTestApp('auto');

    const swapArgs = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      transactionVersion: 1,
      acknowledgeCaution: true,
    };

    const [httpReplayMode, mcpReplayMode, httpExplicitReplay] =
      await Promise.all([
        request(replayApp).post('/api/v1/swap/build').send(swapArgs),
        postMcpTool(replayApp, 'carapace_build_safe_swap', swapArgs, 3),
        request(liveApp)
          .post('/api/v1/swap/build?mode=live')
          .send({ ...swapArgs, telemetryMode: 'replay' }),
      ]);

    expectHttpAndMcpErrorParity(
      httpReplayMode,
      mcpReplayMode,
      422,
      'REPLAY_SWAP_BLOCKED',
    );
    expect(httpReplayMode.body).not.toHaveProperty('unsignedTransactionBase64');
    expect(httpExplicitReplay.status).toBe(422);
    expect(httpExplicitReplay.body).toEqual(httpReplayMode.body);
    expect(httpExplicitReplay.body).not.toHaveProperty(
      'unsignedTransactionBase64',
    );
    expect(upstream).not.toHaveBeenCalled();
  });
});
