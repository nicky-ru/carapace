import { USDC_MINT, USDT_MINT } from '@carapace/schemas';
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

function createTestApp(mode?: 'auto' | 'replay') {
  const env = parseApiEnv({
    PUBLIC_BASE_URL: 'https://api.carapace.test',
    COINGECKO_MODE: mode,
  });
  const service = createSolanaGuardService({
    ...(mode ? { coingeckoMode: mode } : {}),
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

  function stubEquityLiveFetch(opts: {
    readonly isMarketTradingHalted?: boolean;
    readonly closedMarket?: boolean;
    readonly omitMinOut?: boolean;
    readonly diaSymbol?: string;
    readonly diaPublishedIso?: string;
  }) {
    const nowIso = opts.diaPublishedIso ?? '2026-12-30T14:59:50Z';
    const xstockValue = {
      owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
      data: {
        program: 'spl-token-2022',
        parsed: {
          type: 'mint',
          info: {
            isInitialized: true,
            decimals: 8,
            supply: '100000000000',
            mintAuthority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
            freezeAuthority: '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c',
            extensions: [
              {
                extension: 'permanentDelegate',
                state: {
                  delegate: 'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC',
                },
              },
              {
                extension: 'tokenMetadata',
                state: {
                  symbol: 'NVDAx',
                  uri: 'https://xstocks-metadata.backed.fi/tokens/Solana/NVDAx/metadata.json',
                },
              },
            ],
          },
        },
      },
    };
    const usdcValue = {
      owner: SPL_TOKEN_PROGRAM_ID,
      data: {
        program: 'spl-token',
        parsed: {
          type: 'mint',
          info: {
            isInitialized: true,
            decimals: 6,
            supply: '1000000000000',
            mintAuthority: null,
            freezeAuthority: null,
          },
        },
      },
    };
    const handleCg = (url: URL): Response | null => {
      if (url.hostname !== 'api.geckoterminal.com') return null;
      if (url.pathname.endsWith('/pools')) {
        return jsonResponse({
          data: [
            {
              type: 'pool',
              attributes: {
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '2500000',
                volume_usd: { h24: '500000' },
                transactions: {
                  h24: { buys: 100, sells: 100, unique_traders: 80 },
                },
              },
            },
          ],
        });
      }
      if (url.pathname.endsWith('/info')) {
        return jsonResponse({
          data: { attributes: { gt_verified: true, gt_score: 95 } },
        });
      }
      return jsonResponse({
        data: {
          attributes: {
            symbol: 'NVDAx',
            price_usd: '125.00',
            total_reserve_in_usd: '2500000',
            volume_usd: { h24: '500000' },
          },
        },
      });
    };
    const handleDiaAndXStocks = (url: URL): Response | null => {
      if (url.hostname === 'api.diadata.org') {
        return url.pathname === '/v2/assets'
          ? jsonResponse([{ Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' }])
          : jsonResponse({
              Symbol: opts.diaSymbol ?? 'NVDA',
              Price: 125.0,
              Time: nowIso,
              Quote: 'USD',
              Stale: false,
            });
      }
      if (url.hostname !== 'api.xstocks.fi') return null;
      if (url.pathname === '/api/v2/public/assets') {
        return jsonResponse({
          nodes: [{ symbol: 'NVDAx', solanaMint: NVDAX_MINT }],
        });
      }
      if (url.pathname.startsWith('/api/v2/public/system/status/')) {
        return jsonResponse({
          symbol: 'NVDAx',
          isMarketTradingHalted: opts.isMarketTradingHalted ?? false,
          isAtomicTradingHalted: false,
        });
      }
      if (url.pathname.endsWith('/price-data')) {
        return jsonResponse({ error: 'none' }, 404);
      }
      return jsonResponse({
        underlyingSymbol: 'NVDA',
        isTradingHalted: false,
        underlying: { currency: 'USD', exchange: { country: 'US' } },
        trading: {
          currency: 'USD',
          tradingHoursMode: 'TwentyFourFive',
          isTradingHalted: false,
          currentPeriod: opts.closedMarket ? 'closed' : 'market',
          openNow: !opts.closedMarket,
        },
      });
    };
    const handleJup = (url: URL): Response | null => {
      if (url.hostname !== 'api.jup.ag') return null;
      const inputMint = url.searchParams.get('inputMint') ?? USDC_MINT;
      const outputMint = url.searchParams.get('outputMint') ?? NVDAX_MINT;
      const amount = url.searchParams.get('amount') ?? '100000000';
      const outAmount = outputMint === NVDAX_MINT ? '80000000' : '99700000';
      if (url.pathname === '/swap/v2/order') {
        return jsonResponse({
          inputMint,
          outputMint,
          inAmount: amount,
          outAmount,
          swapMode: 'ExactIn',
          router: 'metis',
        });
      }
      if (url.pathname !== '/swap/v2/build') return null;
      return jsonResponse({
        inputMint,
        outputMint,
        inAmount: amount,
        outAmount,
        ...(opts.omitMinOut ? {} : { otherAmountThreshold: '79600000' }),
        priceImpactPct: '0.0002',
        router: 'Metis',
        slot: 500,
        transactionVersion: 1,
        computeUnitPrice: '200000',
        computeBudgetInstructions: [],
        setupInstructions: [],
        otherInstructions: [],
        swapInstruction: {
          programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
          accounts: [
            { pubkey: TAKER_WALLET, isSigner: true, isWritable: false },
          ],
          data: Buffer.from('swap-ix').toString('base64'),
        },
        addressesByLookupTableAddress: {},
        blockhashWithMetadata: {
          blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
          lastValidBlockHeight: 500_500,
        },
      });
    };
    const handleRpc = (init: RequestInit): Response => {
      const body = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getAccountInfo') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: body.params?.[0] === NVDAX_MINT ? xstockValue : usdcValue,
          },
        });
      }
      if (body.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: [{ address: 'H1', amount: '100000000' }],
          },
        });
      }
      if (body.method === 'getMinimumBalanceForRentExemption') {
        return jsonResponse({ result: 2_039_280 });
      }
      if (body.method === 'getLatestBlockhash') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: {
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 500_500,
            },
          },
        });
      }
      if (body.method === 'simulateTransaction') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: { err: null, unitsConsumed: 120_000, logs: [] },
          },
        });
      }
      if (body.method === 'getMultipleAccounts') {
        const requested = (body.params?.[0] as string[]) ?? [];
        return jsonResponse({
          result: {
            value: requested.map((addr) =>
              addr === TAKER_WALLET
                ? {
                    lamports: 2_000_000_000,
                    owner: '11111111111111111111111111111111',
                  }
                : {
                    lamports: 2_039_280,
                    owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
                    data: {
                      parsed: {
                        type: 'account',
                        info: {
                          state: 'initialized',
                          tokenAmount: { amount: '100000000000' },
                        },
                      },
                    },
                  },
            ),
          },
        });
      }
      return jsonResponse({}, 404);
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          typeof input === 'string' ? input : input.toString(),
        );
        return (
          handleCg(url) ??
          handleDiaAndXStocks(url) ??
          handleJup(url) ??
          (init?.method === 'POST' ? handleRpc(init) : jsonResponse({}, 404))
        );
      }),
    );
  }

  it('requires a new review over HTTP and MCP when fresh pricing was requested', async () => {
    stubEquityLiveFetch({ diaSymbol: 'TSLA' });
    const app = createTestApp();
    const args = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
      requireFreshReference: true,
    };
    const [http, mcp] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(args),
      postMcpTool(app, 'carapace_build_safe_swap', args, 16),
    ]);
    expectHttpAndMcpErrorParity(http, mcp, 422, 'POLICY_GATE_BLOCKED');
    expect(http.body).toMatchObject({
      requiresCautionAck: false,
      reasonCodes: expect.arrayContaining(['EQUITY_REFERENCE_UNAVAILABLE']),
      message: expect.stringContaining('Run the guard again'),
    });
    expect(http.body).not.toHaveProperty('unsignedTransactionBase64');
  });

  it('explains missing settlement pricing consistently over HTTP and MCP', async () => {
    stubEquityLiveFetch({});
    const app = createTestApp();
    const args = {
      mint: NVDAX_MINT,
      inputMint: USDT_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
    };
    const [http, mcp] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(args),
      postMcpTool(app, 'carapace_build_safe_swap', args, 15),
    ]);
    expectHttpAndMcpErrorParity(http, mcp, 422, 'POLICY_GATE_BLOCKED');
    expect(http.body).toMatchObject({
      requiresCautionAck: false,
      reasonCodes: ['EQUITY_REFERENCE_UNAVAILABLE'],
      message: expect.stringContaining('Use USDC'),
    });
  });

  it('refuses halted swaps even with acknowledgeCaution=true across HTTP and MCP (#76/#77)', async () => {
    stubEquityLiveFetch({ isMarketTradingHalted: true });
    const app = createTestApp('auto');
    const args = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      transactionVersion: 1,
      acknowledgeCaution: true,
    };
    const [httpRes, mcpRes] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(args),
      postMcpTool(app, 'carapace_build_safe_swap', args, 10),
    ]);
    expectHttpAndMcpErrorParity(httpRes, mcpRes, 422, 'POLICY_GATE_BLOCKED');
    expect(httpRes.body).toMatchObject({
      verdict: 'WAIT_STALE_NAV',
      requiresCautionAck: false,
    });
    expect(httpRes.body).not.toHaveProperty('unsignedTransactionBase64');
  });

  it('blocks /swap/build missing otherAmountThreshold even with acknowledgeCaution=true (#78)', async () => {
    stubEquityLiveFetch({ omitMinOut: true });
    const app = createTestApp('auto');
    const args = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      transactionVersion: 1,
      acknowledgeCaution: true,
    };
    const [httpRes, mcpRes] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(args),
      postMcpTool(app, 'carapace_build_safe_swap', args, 11),
    ]);
    expectHttpAndMcpErrorParity(httpRes, mcpRes, 422, 'POLICY_GATE_BLOCKED');
    expect(httpRes.body.reasonCodes).toContain('SWAP_BUILD_TERMS_INVALID');
    expect(httpRes.body.requiresCautionAck).toBe(false);
  });

  it('rejects mismatched or future DIA quotes without caching across HTTP and MCP (#80)', async () => {
    stubEquityLiveFetch({
      diaSymbol: 'TSLA',
      diaPublishedIso: '2026-12-30T15:05:00Z',
    });
    const app = createTestApp('auto');
    const args = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
    };
    const [httpRes, mcpRes] = await Promise.all([
      request(app).post('/api/v1/guard/solana').send(args),
      postMcpTool(app, 'carapace_guard_solana', args, 12),
    ]);
    expect(httpRes.status).toBe(200);
    expect(mcpRes.body.result.structuredContent).toEqual(httpRes.body);
    expect(httpRes.body.verdict).toBe('CAUTION');
    expect(httpRes.body.telemetry.xstockPeg.referenceStatus).toBe(
      'UNAVAILABLE',
    );
  });

  it('returns EXECUTE and allows unsigned swap without ack when optional market provider is disabled (#73)', async () => {
    stubEquityLiveFetch({});
    const env = parseApiEnv({ PUBLIC_BASE_URL: 'https://api.carapace.test' });
    const service = createSolanaGuardService({
      now: () => Date.parse('2026-12-30T15:00:00Z'),
    });
    const app = createCarapaceApp({ env, service });
    const guardArgs = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
    };
    const [guardHttp, guardMcp] = await Promise.all([
      request(app).post('/api/v1/guard/solana').send(guardArgs),
      postMcpTool(app, 'carapace_guard_solana', guardArgs, 13),
    ]);
    expect(guardHttp.status).toBe(200);
    expect(guardMcp.body.result.structuredContent).toEqual(guardHttp.body);
    expect(guardHttp.body).toMatchObject({ verdict: 'EXECUTE', riskScore: 0 });
    expect(
      guardHttp.body.flags.find(
        (f: { code: string; severity: string }) =>
          f.code === 'MARKET_UNAVAILABLE',
      )?.severity,
    ).toBe('INFO');

    const buildArgs = {
      ...guardArgs,
      takerPublicKey: TAKER_WALLET,
      transactionVersion: 1,
      acknowledgeCaution: false,
    };
    const [swapHttp, swapMcp] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(buildArgs),
      postMcpTool(app, 'carapace_build_safe_swap', buildArgs, 14),
    ]);
    expect(swapHttp.status).toBe(200);
    expect(swapMcp.body.result.isError).toBeUndefined();
    expect(swapHttp.body.unsignedTransactionBase64).toBeTruthy();
  });

  it('discloses unchecked equity fills identically across HTTP and MCP on closed markets (#94)', async () => {
    stubEquityLiveFetch({ closedMarket: true });
    const env = parseApiEnv({ PUBLIC_BASE_URL: 'https://api.carapace.test' });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2027-01-02T14:48:00Z'),
    });
    const app = createCarapaceApp({ env, service });
    const closedArgs = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 150,
      acknowledgeCaution: true,
      transactionVersion: 1,
    };

    const [blockedHttp, blockedMcp] = await Promise.all([
      request(app)
        .post('/api/v1/swap/build')
        .send({ ...closedArgs, requireFreshReference: true }),
      postMcpTool(
        app,
        'carapace_build_safe_swap',
        { ...closedArgs, requireFreshReference: true },
        17,
      ),
    ]);
    expectHttpAndMcpErrorParity(
      blockedHttp,
      blockedMcp,
      422,
      'POLICY_GATE_BLOCKED',
    );

    const [closedHttp, closedMcp] = await Promise.all([
      request(app).post('/api/v1/swap/build').send(closedArgs),
      postMcpTool(app, 'carapace_build_safe_swap', closedArgs, 18),
    ]);
    expect(closedHttp.status).toBe(200);
    expect(closedMcp.status).toBe(200);
    expect(closedMcp.body.result.isError).toBeUndefined();
    expect(closedMcp.body.result.structuredContent).toEqual(closedHttp.body);
    expect(String(closedMcp.body.result.content[0].text)).toBe(closedHttp.text);
    expect(closedHttp.body).toMatchObject({
      equityPriceChecked: false,
      equityPriceCheckReason: 'EQUITY_MARKET_CLOSED',
      simulationSummary: { effectiveSlippageBps: 150 },
    });
    expect(closedHttp.body.equityPriceCheckMessage).toContain(
      'not checked against a fresh equity reference',
    );
    expect(closedHttp.body.equityPriceCheckMessage).toContain('150 bps');

    stubEquityLiveFetch({});
    const freshApp = createTestApp('auto');
    const freshArgs = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 150,
      transactionVersion: 1,
    };
    const [freshHttp, freshMcp] = await Promise.all([
      request(freshApp).post('/api/v1/swap/build').send(freshArgs),
      postMcpTool(freshApp, 'carapace_build_safe_swap', freshArgs, 19),
    ]);
    expect(freshHttp.status).toBe(200);
    expect(freshMcp.status).toBe(200);
    expect(freshMcp.body.result.isError).toBeUndefined();
    expect(freshMcp.body.result.structuredContent).toEqual(freshHttp.body);
    expect(String(freshMcp.body.result.content[0].text)).toBe(freshHttp.text);
    expect(freshHttp.body.equityPriceChecked).toBe(true);
    expect(freshHttp.body.equityPriceCheckReason).toBeUndefined();
    expect(freshHttp.body.equityPriceCheckMessage).toBeUndefined();
    expect(freshHttp.body.simulationSummary.effectiveSlippageBps).toBe(70);
  });
});
