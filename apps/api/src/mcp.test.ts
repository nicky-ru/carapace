import { PassThrough } from 'node:stream';
import {
  SafeRouteBuildResponseSchema,
  SolanaGuardResponseSchema,
  SwapFundingErrorSchema,
  USDC_MINT,
} from '@carapace/schemas';
import {
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createSolanaGuardService,
  deriveAssociatedTokenAddress,
} from '@carapace/solana-intel';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { mockLiveSwapInputs } from '../../../tests/live-swap.js';
import { createCarapaceApp } from './app.js';
import { parseApiEnv } from './env.js';
import { fundingMintRoles } from './funding-test-fixture.js';
import { createCarapaceMcpServer } from './mcp/server.js';

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const BERN_MINT = 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createMcpTestApp(mode: 'auto' | 'replay' = 'replay') {
  const env = parseApiEnv({
    PUBLIC_BASE_URL: 'https://api.carapace.test',
    COINGECKO_MODE: mode,
  });
  const service = createSolanaGuardService({
    coingeckoMode: mode,
    now: () => Date.parse('2026-12-15T09:00:00Z'),
  });
  return createCarapaceApp({ env, service });
}

function postMcp(
  app: ReturnType<typeof createCarapaceApp>,
  body: Record<string, unknown>,
) {
  return request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .send(body);
}

describe('Carapace MCP Streamable HTTP endpoint (POST /mcp)', () => {
  it('handles initialize and tools/list exposing carapace_guard_solana and carapace_build_safe_swap', async () => {
    const app = createMcpTestApp();

    const initRes = await postMcp(app, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'vitest-mcp-client', version: '1.0.0' },
      },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.body.jsonrpc).toBe('2.0');
    expect(initRes.body.id).toBe(1);
    expect(initRes.body.result.serverInfo).toEqual({
      name: 'carapace',
      version: '0.3.0',
    });
    expect(initRes.body.result.capabilities.tools).toBeDefined();

    const listRes = await postMcp(app, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    expect(listRes.status).toBe(200);
    const tools = listRes.body.result.tools as Array<{
      name: string;
      description: string;
      inputSchema: {
        properties?: Record<string, { description?: string }>;
        required?: string[];
      };
    }>;
    expect(tools.map((tool) => tool.name)).toEqual([
      'carapace_guard_solana',
      'carapace_build_safe_swap',
    ]);
    expect(tools[0]?.inputSchema.required).toEqual(['mint']);
    expect(tools[0]?.description).toContain('USDC');
    expect(tools[0]?.description).toContain('6 decimals');
    expect(tools[0]?.description).toContain('WSOL');
    expect(tools[0]?.description).toContain('9 decimals');
    expect(tools[0]?.description).toContain('inputMintDefaulted');
    expect(tools[0]?.inputSchema.properties?.inputMint?.description).toContain(
      'USDC',
    );
    expect(tools[0]?.inputSchema.properties?.inputMint?.description).toContain(
      'WSOL',
    );
    expect(tools[1]?.inputSchema.required).toEqual([
      'mint',
      'inputMint',
      'amountAtomic',
      'takerPublicKey',
    ]);
    expect(tools[1]?.description).toContain('USDC');
    expect(tools[1]?.description).toContain('6 decimals');
    expect(tools[1]?.description).toContain('~60s');
    expect(tools[1]?.description).toContain('validForSeconds');
    expect(tools[1]?.description).toContain('signingGuidance');
    expect(tools[1]?.description).toContain('rebuild');
    expect(tools[1]?.inputSchema.properties?.inputMint?.description).toContain(
      'WSOL',
    );

    const getRes = await request(app).get('/mcp');
    expect(getRes.status).toBe(405);
    expect(getRes.headers.allow).toBe('POST');
  });

  it('rejects swaps on a replay-configured MCP server without contacting upstreams', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const res = await postMcp(createMcpTestApp(), {
      jsonrpc: '2.0',
      id: 75,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          transactionVersion: 1,
          acknowledgeCaution: true,
        },
      },
    });
    expect(res.body.result.isError).toBe(true);
    expect(res.body.result.structuredContent.error).toBe('REPLAY_SWAP_BLOCKED');
    expect(res.body.result.structuredContent).not.toHaveProperty(
      'unsignedTransactionBase64',
    );
    expect(upstream).not.toHaveBeenCalled();
  });

  it('executes carapace_guard_solana and carapace_build_safe_swap via tools/call offline', async () => {
    const blockhashBytes = Array.from(
      { length: 32 },
      (_, idx) => (idx + 7) % 256,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          return jsonResponse({
            inAmount: '100000000',
            outAmount: '550000000',
            otherAmountThreshold: '544000000',
            priceImpactPct: '0.0002',
            router: 'Metis',
            slot: 481739999,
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
              blockhash: blockhashBytes,
              lastValidBlockHeight: 481740500,
            },
          });
        }
        if (init?.method === 'POST') {
          return jsonResponse({
            result: {
              context: { slot: 481739999 },
              value: {
                blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
                lastValidBlockHeight: 481740500,
              },
            },
          });
        }
        throw new Error(`Unexpected unmocked URL: ${url}`);
      }),
    );

    mockLiveSwapInputs();
    const app = createMcpTestApp('auto');

    // 1. carapace_guard_solana on JUP (EXECUTE, omitted inputMint -> defaulted true)
    const guardJup = await postMcp(app, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: JUP_MINT,
          mode: 'replay',
          explain: false,
        },
      },
    });
    expect(guardJup.status).toBe(200);
    expect(guardJup.body.result.isError).toBeUndefined();
    const parsedGuardJup = SolanaGuardResponseSchema.parse(
      guardJup.body.result.structuredContent,
    );
    expect(parsedGuardJup.verdict).toBe('EXECUTE');
    expect(parsedGuardJup.telemetry.jupiterSimulation).toMatchObject({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: true,
    });

    // 1b. carapace_guard_solana with explicit USDC inputMint -> defaulted false
    const guardJupExplicit = await postMcp(app, {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          mode: 'replay',
          explain: false,
        },
      },
    });
    expect(guardJupExplicit.status).toBe(200);
    const parsedGuardJupExplicit = SolanaGuardResponseSchema.parse(
      guardJupExplicit.body.result.structuredContent,
    );
    expect(parsedGuardJupExplicit.telemetry.jupiterSimulation).toMatchObject({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: false,
    });
    expect(parsedGuardJupExplicit.auditHash).toBe(parsedGuardJup.auditHash);

    // 2. carapace_guard_solana on unknown replay mint -> structured isError tool result
    const guardMissing = await postMcp(app, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: TAKER_WALLET,
          mode: 'replay',
        },
      },
    });
    expect(guardMissing.status).toBe(200);
    expect(guardMissing.body.result.isError).toBe(true);
    expect(guardMissing.body.result.structuredContent.error).toBe(
      'REPLAY_FIXTURE_NOT_FOUND',
    );

    // 3. carapace_build_safe_swap on BLOCK_RISK (BERN) -> isError with POLICY_GATE_BLOCKED
    const swapBlocked = await postMcp(app, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: BERN_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          mode: 'swap_with_memo',
        },
      },
    });
    expect(swapBlocked.status).toBe(200);
    expect(swapBlocked.body.result.isError).toBe(true);
    expect(swapBlocked.body.result.structuredContent).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'BLOCK_RISK',
      requiresCautionAck: false,
    });

    // 3b. carapace_build_safe_swap omitting inputMint -> MCP InvalidParams error
    const swapMissingInputMint = await postMcp(app, {
      jsonrpc: '2.0',
      id: 51,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: JUP_MINT,
          amountAtomic: '17400000',
          takerPublicKey: TAKER_WALLET,
          mode: 'swap_with_memo',
        },
      },
    });
    expect(swapMissingInputMint.status).toBe(200);
    const hasInvalidParams =
      swapMissingInputMint.body.error?.code === -32602 ||
      swapMissingInputMint.body.result?.isError === true;
    expect(hasInvalidParams).toBe(true);

    // 4. carapace_build_safe_swap memo_only on BLOCK_RISK -> succeeds with explicit inputMint
    const swapMemoOnly = await postMcp(createMcpTestApp(), {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: BERN_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          mode: 'memo_only',
        },
      },
    });
    expect(swapMemoOnly.status).toBe(200);
    expect(swapMemoOnly.body.result.isError).toBeUndefined();
    const parsedMemoOnly = SafeRouteBuildResponseSchema.parse(
      swapMemoOnly.body.result.structuredContent,
    );
    expect(parsedMemoOnly.memoText).toContain('carapace:v1|BLOCK_RISK|');
    expect(parsedMemoOnly.inputMint).toBe(USDC_MINT);
    expect(parsedMemoOnly.inputMintSymbol).toBe('USDC');
    expect(parsedMemoOnly.inputMintDecimals).toBe(6);
    expect(parsedMemoOnly.inputMintDefaulted).toBe(false);
    expect(parsedMemoOnly.validForSeconds).toBe(60);
    expect(parsedMemoOnly.signingGuidance).toContain('rebuild');

    // 5. carapace_build_safe_swap on EXECUTE (JUP) with explicit USDC -> succeeds (defaulted false)
    const swapJup = await postMcp(app, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          mode: 'swap_with_memo',
        },
      },
    });
    expect(swapJup.status).toBe(200);
    expect(swapJup.body.result.isError).toBeUndefined();
    const parsedSwapJup = SafeRouteBuildResponseSchema.parse(
      swapJup.body.result.structuredContent,
    );
    expect(parsedSwapJup.memoText).toContain('carapace:v1|EXECUTE|');
    expect(parsedSwapJup.inputMint).toBe(USDC_MINT);
    expect(parsedSwapJup.inputMintSymbol).toBe('USDC');
    expect(parsedSwapJup.inputMintDecimals).toBe(6);
    expect(parsedSwapJup.inputMintDefaulted).toBe(false);
    expect(parsedSwapJup.validForSeconds).toBe(60);
    expect(parsedSwapJup.signingGuidance).toContain('~60s');
  });

  it('connects createCarapaceMcpServer over StdioServerTransport and responds to initialize', async () => {
    const service = createSolanaGuardService({
      coingeckoMode: 'replay',
      now: () => Date.parse('2026-12-15T09:00:00Z'),
    });
    const server = createCarapaceMcpServer(service);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const transport = new StdioServerTransport(stdin, stdout);

    await server.connect(transport);

    const responseLine = await new Promise<string>((resolve) => {
      let buffer = '';
      stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const newlineIndex = buffer.indexOf('\n');
        if (newlineIndex !== -1) {
          resolve(buffer.slice(0, newlineIndex));
        }
      });
      stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'stdio-test', version: '1.0.0' },
          },
        })}\n`,
      );
    });

    const parsed = JSON.parse(responseLine) as {
      id: number;
      result: { serverInfo: { name: string; version: string } };
    };
    expect(parsed.id).toBe(99);
    expect(parsed.result.serverInfo).toEqual({
      name: 'carapace',
      version: '0.3.0',
    });

    await server.close();
  });

  it('returns structured retryable GUARD_UPSTREAM_DEGRADED on live transient timeouts and recovers on retry', async () => {
    const tslaxMint = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const wsolMint = 'So11111111111111111111111111111111111111112';
    let degraded = true;

    const handleCg = (url: string): Response | null => {
      if (url.includes('/rwas/issuers/'))
        return jsonResponse({ data: [] }, 404);
      if (url.includes('/info')) {
        return jsonResponse({
          data: {
            attributes: {
              symbol: 'TSLAx',
              gt_verified: true,
              mint_authority: true,
              freeze_authority: true,
            },
          },
        });
      }
      if (url.includes('/pools')) {
        return jsonResponse({
          data: [
            {
              type: 'pool',
              attributes: {
                address: 'PoolMcp111111111111111111111111111111111111',
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '2500000',
                volume_usd: { h24: '400000' },
              },
            },
          ],
        });
      }
      if (url.includes('/tokens/')) {
        return jsonResponse({
          data: {
            attributes: {
              symbol: 'TSLAx',
              price_usd: '400.00',
              total_reserve_in_usd: '2500000',
              volume_usd: { h24: '400000' },
            },
          },
        });
      }
      return null;
    };

    const handleRpc = (init: RequestInit | undefined): Response => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method?: string;
      };
      if (degraded && body.method === 'getAccountInfo') {
        return jsonResponse({ error: 'rpc timeout' }, 503);
      }
      if (body.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: { value: [{ address: 'H1', amount: '100000000' }] },
        });
      }
      if (body.method === 'getMinimumBalanceForRentExemption') {
        return jsonResponse({ result: 1_500_000 });
      }
      if (body.method === 'getMultipleAccounts') {
        return jsonResponse({
          result: {
            value: [
              {
                lamports: 50_000_000,
                owner: '11111111111111111111111111111111',
              },
              null,
              {
                lamports: 2039280,
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                data: {
                  parsed: {
                    type: 'account',
                    info: {
                      state: 'initialized',
                      tokenAmount: { amount: '10000000000' },
                    },
                  },
                },
              },
            ],
          },
        });
      }
      if (body.method === 'simulateTransaction') {
        return jsonResponse({
          result: {
            value: { err: null, unitsConsumed: 180_000, logs: [] },
          },
        });
      }
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
            data: {
              program: 'spl-token-2022',
              parsed: {
                type: 'mint',
                info: {
                  decimals: 8,
                  supply: '100000000000',
                  mintAuthority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
                  freezeAuthority:
                    '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c',
                  extensions: [
                    {
                      extension: 'permanentDelegate',
                      state: {
                        delegate:
                          'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC',
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      });
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const cgRes = handleCg(url);
        if (cgRes) return cgRes;
        const { origin } = new URL(url);
        if (
          origin === 'https://api.diadata.org' ||
          origin === 'https://api.xstocks.fi'
        ) {
          return jsonResponse({ error: 'equity ref down' }, 503);
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          if (degraded) return jsonResponse({ error: 'timeout' }, 503);
          return url.includes(`outputMint=${tslaxMint}`)
            ? jsonResponse({ outAmount: '1000000', router: 'metis' })
            : jsonResponse({ outAmount: '17350000', router: 'metis' });
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          return jsonResponse({
            inAmount: '17400000',
            outAmount: '1000000',
            otherAmountThreshold: '985000',
            priceImpactPct: '0.0002',
            router: 'Metis',
            slot: 481739999,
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
              lastValidBlockHeight: 481740500,
            },
            outputMint: tslaxMint,
          });
        }
        return init?.method === 'POST'
          ? handleRpc(init)
          : jsonResponse({}, 404);
      }),
    );

    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2026-12-15T09:00:00Z'),
    });
    const app = createCarapaceApp({ env, service });

    const guardFail = await postMcp(app, {
      jsonrpc: '2.0',
      id: 201,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: tslaxMint,
          inputMint: wsolMint,
          amountAtomic: '17400000',
          mode: 'live',
        },
      },
    });
    expect(guardFail.status).toBe(200);
    expect(guardFail.body.result.isError).toBe(true);
    expect(guardFail.body.result.structuredContent).toMatchObject({
      error: 'GUARD_UPSTREAM_DEGRADED',
      retryable: true,
      retryAfterSeconds: 2,
    });

    const swapFail = await postMcp(app, {
      jsonrpc: '2.0',
      id: 202,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: tslaxMint,
          inputMint: wsolMint,
          amountAtomic: '17400000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
        },
      },
    });
    expect(swapFail.status).toBe(200);
    expect(swapFail.body.result.isError).toBe(true);
    expect(swapFail.body.result.structuredContent).toMatchObject({
      error: 'GUARD_UPSTREAM_DEGRADED',
      retryable: true,
      retryAfterSeconds: 2,
    });

    degraded = false;
    const swapRetry = await postMcp(app, {
      jsonrpc: '2.0',
      id: 203,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: tslaxMint,
          inputMint: wsolMint,
          amountAtomic: '17400000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
        },
      },
    });
    expect(swapRetry.status).toBe(200);
    expect(swapRetry.body.result.isError).toBeUndefined();
    expect(
      SafeRouteBuildResponseSchema.parse(
        swapRetry.body.result.structuredContent,
      ),
    ).toBeTruthy();
  });

  it('issue #30: advertises sell/exit flows in tools/list and builds TSLAx -> SOL via carapace_build_safe_swap', async () => {
    const tslaxMint = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const wsolMint = 'So11111111111111111111111111111111111111112';
    vi.useFakeTimers({ toFake: ['Date'] });
    const nowMs = Date.now() + 4 * 86_400_000;
    const nowSec = Math.floor(nowMs / 1000);
    vi.setSystemTime(nowMs);
    const routes: Array<readonly [string, unknown]> = [
      ['/rwas/issuers/', { tokens: [] }],
      ['/pools', { data: [] }],
      ['/info', { data: { attributes: { gt_verified: true, gt_score: 95 } } }],
      [
        `/tokens/${wsolMint}`,
        {
          data: {
            attributes: {
              symbol: 'SOL',
              price_usd: '125.00',
              total_reserve_in_usd: '50000000',
              volume_usd: { h24: '20000000' },
            },
          },
        },
      ],
      [
        `/tokens/${tslaxMint}`,
        {
          data: {
            attributes: {
              symbol: 'TSLAx',
              price_usd: '400.00',
              total_reserve_in_usd: '2500000',
              volume_usd: { h24: '500000' },
            },
          },
        },
      ],
      [
        'api.xstocks.fi/api/v2/public/system/status/',
        {
          symbol: 'TSLAx',
          isMarketTradingHalted: false,
          isAtomicTradingHalted: false,
        },
      ],
      [
        'api.xstocks.fi/api/v2/public/assets/',
        {
          underlyingSymbol: 'TSLA',
          isTradingHalted: false,
          underlying: { currency: 'USD', exchange: { country: 'US' } },
          trading: {
            currency: 'USD',
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'market',
            openNow: true,
          },
        },
      ],
      [
        'api.diadata.org/v2/assets',
        [{ Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' }],
      ],
      [
        'api.diadata.org/v2/quotation/stocks/TSLA',
        {
          Symbol: 'TSLA',
          Price: 400.0,
          Time: new Date((nowSec - 10) * 1000).toISOString(),
          Quote: 'USD',
          Stale: false,
        },
      ],
      [
        'swap/v2/build',
        {
          inAmount: '256510',
          outAmount: '17373822',
          otherAmountThreshold: '17113214',
          priceImpactPct: '0.0002',
          router: 'Metis',
          slot: 481739999,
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
            lastValidBlockHeight: 481740500,
          },
          outputMint: wsolMint,
        },
      ],
      [
        `outputMint=${wsolMint}`,
        { outAmount: '17373822', inUsdValue: '2.17', router: 'metis' },
      ],
      ['swap/v2/order', { outAmount: '256000', router: 'metis' }],
    ];
    const mockMcpRpc = (init: RequestInit): Response => {
      const body = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getMinimumBalanceForRentExemption')
        return jsonResponse({ result: 1_500_000 });
      if (body.method === 'simulateTransaction') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: { err: null, logs: [], unitsConsumed: 120_000 },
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
                    lamports: 50_000_000,
                    owner: '11111111111111111111111111111111',
                  }
                : {
                    lamports: 1_500_000,
                    owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
                    data: {
                      parsed: {
                        type: 'account',
                        info: {
                          state: 'initialized',
                          tokenAmount: { amount: '500000' },
                        },
                      },
                    },
                  },
            ),
          },
        });
      }
      const isSol = body.params?.[0] === wsolMint;
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: isSol
              ? 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
              : 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
            data: {
              program: isSol ? 'spl-token' : 'spl-token-2022',
              parsed: {
                type: 'mint',
                info: {
                  decimals: isSol ? 9 : 8,
                  supply: isSol ? '0' : '100000000000',
                  mintAuthority: null,
                  freezeAuthority: null,
                },
              },
            },
          },
        },
      });
    };
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.endsWith('/price-data')) return jsonResponse({}, 404);
          const hit = routes.find(([needle]) => url.includes(needle));
          if (hit) return jsonResponse(hit[1]);
          return init?.method === 'POST'
            ? mockMcpRpc(init)
            : jsonResponse({}, 404);
        }),
      );

      const env = parseApiEnv({
        PUBLIC_BASE_URL: 'https://api.carapace.test',
        COINGECKO_MODE: 'auto',
      });
      const service = createSolanaGuardService({
        coingeckoMode: 'auto',
        now: () => nowMs,
      });
      const app = createCarapaceApp({ env, service });

      const listRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 300,
        method: 'tools/list',
        params: {},
      });
      expect(listRes.status).toBe(200);
      const tools = listRes.body.result.tools as Array<{ description: string }>;
      expect(tools[0]?.description).toContain('sell/exit flows');
      expect(tools[1]?.description).toContain('sell/exit swaps');

      const swapRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 301,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: wsolMint,
            inputMint: tslaxMint,
            amountAtomic: '256510',
            takerPublicKey: TAKER_WALLET,
            slippageBps: 150,
          },
        },
      });
      expect(swapRes.status).toBe(200);
      expect(swapRes.body.result.isError).toBeUndefined();
      const built = SafeRouteBuildResponseSchema.parse(
        swapRes.body.result.structuredContent,
      );
      expect(built.inputMint).toBe(tslaxMint);
      expect(built.inputMintSymbol).toBe('TSLAx');
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds both v0 (default) and v1 swaps via carapace_build_safe_swap and returns structured PRE_SIGN_SIMULATION_FAILED', async () => {
    let failSim = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          const isV1 = url.includes('transactionVersion=1');
          return jsonResponse({
            inAmount: '100000000',
            outAmount: '550000000',
            otherAmountThreshold: '544000000',
            priceImpactPct: '0.0002',
            router: 'Metis',
            slot: 481739999,
            transactionVersion: isV1 ? 1 : 0,
            computeUnitPrice: '100000',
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
              lastValidBlockHeight: 481740500,
            },
          });
        }
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            method?: string;
          };
          if (body.method === 'simulateTransaction') {
            return jsonResponse({
              result: {
                value: failSim
                  ? {
                      err: { InstructionError: [0, { Custom: 6024 }] },
                      logs: ['custom program error: 0x1788'],
                      unitsConsumed: 50_000,
                    }
                  : { err: null, unitsConsumed: 150_000, logs: [] },
              },
            });
          }
          if (body.method === 'getMinimumBalanceForRentExemption') {
            return jsonResponse({ result: 2_039_280 });
          }
          if (body.method === 'getMultipleAccounts') {
            return jsonResponse({
              result: { value: [{ lamports: 50_000_000 }, null] },
            });
          }
        }
        return jsonResponse({}, 404);
      }),
    );

    mockLiveSwapInputs({ customSimulation: true });
    const app = createMcpTestApp('auto');

    const v0Res = await postMcp(app, {
      jsonrpc: '2.0',
      id: 301,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
        },
      },
    });
    expect(v0Res.status).toBe(200);
    expect(v0Res.body.result.isError).toBeUndefined();
    expect(
      SafeRouteBuildResponseSchema.parse(v0Res.body.result.structuredContent)
        .transactionVersion,
    ).toBe(0);

    const v1Res = await postMcp(app, {
      jsonrpc: '2.0',
      id: 302,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          transactionVersion: 1,
        },
      },
    });
    expect(v1Res.status).toBe(200);
    expect(v1Res.body.result.isError).toBeUndefined();
    expect(
      v1Res.body.result.structuredContent.preflight
        .estimatedIntermediateAtaRentLamports,
    ).toBe('0');
    expect(
      SafeRouteBuildResponseSchema.parse(v1Res.body.result.structuredContent)
        .transactionVersion,
    ).toBe(1);

    failSim = true;
    const simErrRes = await postMcp(app, {
      jsonrpc: '2.0',
      id: 303,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          transactionVersion: 1,
        },
      },
    });
    expect(simErrRes.status).toBe(200);
    expect(simErrRes.body.result.isError).toBe(true);
    expect(simErrRes.body.result.structuredContent).toMatchObject({
      error: 'PRE_SIGN_SIMULATION_FAILED',
      pass: 'initial',
      transactionVersion: 1,
      reason: 'INSUFFICIENT_FUNDS',
      blockhashRefreshed: false,
      blockhashRefreshAttempts: 0,
    });
  });

  it('returns retryable PRE_SIGN_SIMULATION_FAILED metadata on exhausted BlockhashNotFound via MCP', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let refreshCount = 0;
      let simCount = 0;
      const handleStaleBlockhashRpc = (method: string | undefined) => {
        if (method === 'getLatestBlockhash') {
          refreshCount += 1;
          return jsonResponse({
            result: {
              context: { slot: 481740400 },
              value: {
                blockhash:
                  refreshCount === 1
                    ? '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'
                    : '1thX6LZfHDZZKUs92febYZhYRcXddmzfzF2NvTkPNE',
                lastValidBlockHeight: 481740550 - refreshCount * 10,
              },
            },
          });
        }
        if (method === 'simulateTransaction') {
          simCount += 1;
          return jsonResponse({
            result: {
              value:
                simCount === 1
                  ? { err: null, unitsConsumed: 120_000, logs: [] }
                  : { err: 'BlockhashNotFound', logs: [] },
            },
          });
        }
        if (method === 'getMinimumBalanceForRentExemption') {
          return jsonResponse({ result: 2_039_280 });
        }
        if (method === 'getMultipleAccounts') {
          return jsonResponse({
            result: { value: [{ lamports: 50_000_000 }, null] },
          });
        }
        return jsonResponse({}, 404);
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
            return jsonResponse({
              inAmount: '100000000',
              outAmount: '550000000',
              otherAmountThreshold: '544000000',
              priceImpactPct: '0.0002',
              router: 'Metis',
              slot: 481739999,
              transactionVersion: 1,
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
                lastValidBlockHeight: 481740500,
              },
            });
          }
          if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body ?? '{}')) as {
              method?: string;
            };
            return handleStaleBlockhashRpc(body.method);
          }
          return jsonResponse({}, 404);
        }),
      );

      mockLiveSwapInputs({ customSimulation: true });
      const app = createMcpTestApp('auto');
      const res = await postMcp(app, {
        jsonrpc: '2.0',
        id: 304,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: JUP_MINT,
            inputMint: USDC_MINT,
            amountAtomic: '100000000',
            takerPublicKey: TAKER_WALLET,
            transactionVersion: 1,
          },
        },
      });
      expect(res.status).toBe(200);
      expect(res.body.result.isError).toBe(true);
      expect(res.body.result.structuredContent).toMatchObject({
        error: 'PRE_SIGN_SIMULATION_FAILED',
        pass: 'final',
        transactionVersion: 1,
        detail: 'BlockhashNotFound',
        blockhashRefreshed: true,
        blockhashRefreshAttempts: 2,
        retryable: true,
        retryAfterSeconds: 2,
      });
      expect(res.body.result.structuredContent.rpcHost).toBeUndefined();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('issue #38: returns structured SwapFundingError on underfunded MCP swap builds and allows memo_only', async () => {
    const tslaxMint = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const usdcAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      USDC_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();
    const state = {
      walletLamports: 50_000_000,
      usdcAtomic: '999322' as string | null,
      failBalances: false,
    };

    const tslaFeed =
      '16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1';
    vi.useFakeTimers({ toFake: ['Date'] });
    const nowMs = Date.now() + 4 * 86_400_000;
    const nowSec = Math.floor(nowMs / 1000);
    vi.setSystemTime(nowMs);

    const routes: Array<readonly [string, unknown]> = [
      ['/rwas/issuers/', { tokens: [] }],
      [
        '/pools',
        {
          data: [
            {
              type: 'pool',
              attributes: {
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '2500000',
                volume_usd: { h24: '500000' },
                transactions: {
                  h24: { buys: 50, sells: 50, unique_traders: 40 },
                },
              },
            },
          ],
        },
      ],
      ['/info', { data: { attributes: { gt_verified: true, gt_score: 95 } } }],
      [
        `/tokens/${USDC_MINT}`,
        {
          data: {
            attributes: {
              symbol: 'USDC',
              price_usd: '1.00',
              total_reserve_in_usd: '50000000',
              volume_usd: { h24: '20000000' },
            },
          },
        },
      ],
      [
        `/tokens/${tslaxMint}`,
        {
          data: {
            attributes: {
              symbol: 'TSLAx',
              price_usd: '400.00',
              total_reserve_in_usd: '2500000',
              volume_usd: { h24: '500000' },
            },
          },
        },
      ],
      [
        'api.xstocks.fi',
        {
          isTradingHalted: false,
          trading: {
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'market',
            openNow: true,
          },
        },
      ],
      [
        '/price_feeds',
        [
          {
            id: tslaFeed,
            market_hours: { is_open: true },
            attributes: {
              asset_type: 'equity',
              quote_currency: 'USD',
              symbol: 'Equity.US.TSLA/USD',
            },
          },
        ],
      ],
      [
        '/updates/price/latest',
        {
          parsed: [
            {
              id: tslaFeed,
              price: {
                price: '40000000000',
                conf: '10000000',
                expo: -8,
                publish_time: nowSec - 10,
              },
            },
          ],
        },
      ],
    ];

    const resolveAccounts = (requested: readonly string[]) => {
      if (state.failBalances) {
        return jsonResponse({ error: { code: -32005, message: 'busy' } });
      }
      return jsonResponse({
        result: {
          value: requested.map((addr) => {
            if (addr === TAKER_WALLET) {
              return {
                lamports: state.walletLamports,
                owner: '11111111111111111111111111111111',
              };
            }
            if (addr === usdcAta && state.usdcAtomic !== null) {
              return {
                lamports: 1_500_000,
                owner: SPL_TOKEN_PROGRAM_ID,
                data: {
                  parsed: {
                    type: 'account',
                    info: {
                      state: 'initialized',
                      tokenAmount: { amount: state.usdcAtomic },
                    },
                  },
                },
              };
            }
            return null;
          }),
        },
      });
    };

    const mockRpc = (init: RequestInit): Response => {
      const body = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getLatestBlockhash') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: {
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
          },
        });
      }
      if (body.method === 'getMinimumBalanceForRentExemption') {
        return jsonResponse({ result: 1_500_000 });
      }
      if (body.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: { value: [{ address: 'H1', amount: '1000000000' }] },
        });
      }
      if (body.method === 'simulateTransaction') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: { err: null, logs: [], unitsConsumed: 120_000 },
          },
        });
      }
      if (body.method === 'getMultipleAccounts') {
        return resolveAccounts((body.params?.[0] as string[]) ?? []);
      }
      const isUsdc = body.params?.[0] === USDC_MINT;
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: isUsdc ? SPL_TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID,
            data: {
              program: isUsdc ? 'spl-token' : 'spl-token-2022',
              parsed: {
                type: 'mint',
                info: {
                  decimals: isUsdc ? 6 : 8,
                  supply: '100000000000',
                  ...fundingMintRoles(isUsdc),
                },
              },
            },
          },
        },
      });
    };

    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          const hit = routes.find(([needle]) => url.includes(needle));
          if (hit) return jsonResponse(hit[1]);
          if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
            const parsed = new URL(url);
            return jsonResponse({
              inAmount: parsed.searchParams.get('amount') ?? '5000000',
              outAmount: '253266',
              otherAmountThreshold: '250000',
              priceImpactPct: '0.0002',
              router: 'Metis',
              slot: 481739999,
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
                lastValidBlockHeight: 481740500,
              },
              outputMint: parsed.searchParams.get('outputMint') ?? tslaxMint,
            });
          }
          if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
            const parsed = new URL(url);
            const inputMint = parsed.searchParams.get('inputMint');
            const outputMint = parsed.searchParams.get('outputMint');
            const amount = BigInt(parsed.searchParams.get('amount') ?? '0');
            if (inputMint === USDC_MINT && outputMint === tslaxMint) {
              return jsonResponse({
                outAmount: (amount / 4n).toString(),
                inUsdValue: '5.00',
                router: 'metis',
              });
            }
            return jsonResponse({
              outAmount: (amount * 4n).toString(),
              inUsdValue: '1.01',
              router: 'metis',
            });
          }
          return init?.method === 'POST'
            ? mockRpc(init)
            : jsonResponse({}, 404);
        }),
      );

      const env = parseApiEnv({
        PUBLIC_BASE_URL: 'https://api.carapace.test',
        COINGECKO_MODE: 'auto',
      });
      const service = createSolanaGuardService({
        coingeckoMode: 'auto',
        now: () => nowMs,
      });
      const app = createCarapaceApp({ env, service });

      const buyRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 401,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: tslaxMint,
            inputMint: USDC_MINT,
            amountAtomic: '5000000',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
          },
        },
      });
      expect(buyRes.body.result.isError).toBe(true);
      expect(
        SwapFundingErrorSchema.parse(buyRes.body.result.structuredContent),
      ).toMatchObject({
        error: 'INSUFFICIENT_USDC_BALANCE',
        walletInputBalanceAtomic: '999322',
        requiredInputAmountAtomic: '5000000',
      });

      const sellRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 402,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: USDC_MINT,
            inputMint: tslaxMint,
            amountAtomic: '253266',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
          },
        },
      });
      expect(sellRes.body.result.isError).toBe(true);
      expect(
        SwapFundingErrorSchema.parse(sellRes.body.result.structuredContent),
      ).toMatchObject({
        error: 'INSUFFICIENT_INPUT_BALANCE',
        inputMintSymbol: 'TSLAx',
        walletInputBalanceAtomic: '0',
        requiredInputAmountAtomic: '253266',
      });

      state.usdcAtomic = '10000000';
      state.walletLamports = 500_000;
      const solRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 403,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: tslaxMint,
            inputMint: USDC_MINT,
            amountAtomic: '5000000',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
          },
        },
      });
      expect(solRes.body.result.isError).toBe(true);
      expect(
        SwapFundingErrorSchema.parse(solRes.body.result.structuredContent),
      ).toMatchObject({
        error: 'INSUFFICIENT_SOL',
        walletSolLamports: '500000',
      });

      state.failBalances = true;
      const unavailRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 404,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: tslaxMint,
            inputMint: USDC_MINT,
            amountAtomic: '5000000',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
          },
        },
      });
      expect(unavailRes.body.result.isError).toBe(true);
      expect(
        SwapFundingErrorSchema.parse(unavailRes.body.result.structuredContent),
      ).toMatchObject({
        error: 'BALANCE_UNAVAILABLE',
        walletInputBalanceAtomic: null,
      });

      state.failBalances = false;
      state.usdcAtomic = '999322';
      state.walletLamports = 50_000_000;
      const memoRes = await postMcp(app, {
        jsonrpc: '2.0',
        id: 405,
        method: 'tools/call',
        params: {
          name: 'carapace_build_safe_swap',
          arguments: {
            mint: tslaxMint,
            inputMint: USDC_MINT,
            amountAtomic: '5000000',
            takerPublicKey: TAKER_WALLET,
            mode: 'memo_only',
          },
        },
      });
      expect(memoRes.body.result.isError).toBeUndefined();
      expect(
        SafeRouteBuildResponseSchema.parse(
          memoRes.body.result.structuredContent,
        ),
      ).toMatchObject({
        simulationSummary: { router: 'CarapaceMemoV2' },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
