import { PassThrough } from 'node:stream';
import {
  SafeRouteBuildResponseSchema,
  SolanaGuardResponseSchema,
  SwapFundingErrorSchema,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
} from '@carapace/schemas';
import {
  BACKED_XSTOCKS_DELEGATE,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  BACKED_XSTOCKS_MINT_AUTHORITY,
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
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
const FAKE_NVDAX_MINT = 'XsFake1111111111111111111111111111111111111';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function backedXStockMintAccountResult(
  slot = 500,
  options?: {
    readonly delegate?: string;
    readonly uri?: string;
    readonly symbol?: string;
    readonly mint?: string;
  },
) {
  const delegate = options?.delegate ?? BACKED_XSTOCKS_DELEGATE;
  return {
    result: {
      context: { slot },
      value: {
        owner: TOKEN_2022_PROGRAM_ID,
        data: {
          program: 'spl-token-2022',
          parsed: {
            type: 'mint',
            info: {
              decimals: 8,
              supply: '100000000000',
              isInitialized: true,
              mintAuthority: BACKED_XSTOCKS_MINT_AUTHORITY,
              freezeAuthority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
              extensions: [
                {
                  extension: 'permanentDelegate',
                  state: { delegate },
                },
                {
                  extension: 'pausableConfig',
                  state: {
                    authority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
                    paused: false,
                  },
                },
                {
                  extension: 'confidentialTransferMint',
                  state: {
                    auditorElgamalPubkey: null,
                    authority: delegate,
                    autoApproveNewAccounts: false,
                  },
                },
                ...(options?.uri && options.symbol && options.mint
                  ? [
                      {
                        extension: 'tokenMetadata',
                        state: {
                          additionalMetadata: [],
                          mint: options.mint,
                          name: options.symbol,
                          symbol: options.symbol,
                          updateAuthority: delegate,
                          uri: options.uri,
                        },
                      },
                    ]
                  : []),
              ],
            },
          },
        },
      },
    },
  };
}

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
    for (const tool of tools)
      expect(tool).toMatchObject({
        title: expect.stringContaining('Stocks and ETFs'),
      });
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
          mint: NVDAX_MINT,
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
          const parsedBuild = new URL(url);
          return jsonResponse({
            inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
            outputMint:
              parsedBuild.searchParams.get('outputMint') ?? NVDAX_MINT,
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

    // 1. carapace_guard_solana on NVDAx replay (CAUTION, omitted inputMint -> defaulted true)
    const guardNvdax = await postMcp(app, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: NVDAX_MINT,
          mode: 'replay',
          explain: false,
        },
      },
    });
    expect(guardNvdax.status).toBe(200);
    expect(guardNvdax.body.result.isError).toBeUndefined();
    const parsedGuardNvdax = SolanaGuardResponseSchema.parse(
      guardNvdax.body.result.structuredContent,
    );
    expect(parsedGuardNvdax.verdict).toBe('CAUTION');
    expect(parsedGuardNvdax.telemetry.jupiterSimulation).toMatchObject({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: true,
    });

    // 1b. carapace_guard_solana with explicit USDC inputMint -> defaulted false
    const guardNvdaxExplicit = await postMcp(app, {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          mode: 'replay',
          explain: false,
        },
      },
    });
    expect(guardNvdaxExplicit.status).toBe(200);
    const parsedGuardNvdaxExplicit = SolanaGuardResponseSchema.parse(
      guardNvdaxExplicit.body.result.structuredContent,
    );
    expect(parsedGuardNvdaxExplicit.telemetry.jupiterSimulation).toMatchObject({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: false,
    });
    expect(parsedGuardNvdaxExplicit.auditHash).toBe(parsedGuardNvdax.auditHash);

    // 2. carapace_guard_solana on unknown eligible replay mint (TSLAx) -> structured isError tool result
    const guardMissing = await postMcp(app, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'carapace_guard_solana',
        arguments: {
          mint: TSLAX_MINT,
          mode: 'replay',
        },
      },
    });
    expect(guardMissing.status).toBe(200);
    expect(guardMissing.body.result.isError).toBe(true);
    expect(guardMissing.body.result.structuredContent.error).toBe(
      'REPLAY_FIXTURE_NOT_FOUND',
    );

    // 3. Ineligible pairs -> isError: true with byte-identical UNSUPPORTED_INSTRUMENT JSON
    const unsupportedPairs = [
      {
        inputMint: USDC_MINT,
        mint: JUP_MINT,
        reasonCode: 'UNSUPPORTED_INSTRUMENT',
      },
      {
        inputMint: BERN_MINT,
        mint: USDC_MINT,
        reasonCode: 'UNSUPPORTED_INSTRUMENT',
      },
      {
        inputMint: USDC_MINT,
        mint: USDT_MINT,
        reasonCode: 'SETTLEMENT_TO_SETTLEMENT_PAIR',
      },
      {
        inputMint: JUP_MINT,
        mint: NVDAX_MINT,
        reasonCode: 'UNSUPPORTED_SETTLEMENT_ASSET',
      },
    ] as const;

    for (const pair of unsupportedPairs) {
      const guardRejected = await postMcp(app, {
        jsonrpc: '2.0',
        id: 40,
        method: 'tools/call',
        params: {
          name: 'carapace_guard_solana',
          arguments: {
            mint: pair.mint,
            inputMint: pair.inputMint,
            mode: 'live',
          },
        },
      });
      expect(guardRejected.status).toBe(200);
      expect(guardRejected.body.result.isError).toBe(true);
      expect(guardRejected.body.result.content[0].text).toBe(
        JSON.stringify(guardRejected.body.result.structuredContent),
      );
      expect(guardRejected.body.result.structuredContent).toMatchObject({
        error: 'UNSUPPORTED_INSTRUMENT',
        reasonCode: pair.reasonCode,
        retryable: false,
        requiresCautionAck: false,
      });

      for (const mode of ['swap_with_memo', 'memo_only'] as const) {
        const swapRejected = await postMcp(app, {
          jsonrpc: '2.0',
          id: 41,
          method: 'tools/call',
          params: {
            name: 'carapace_build_safe_swap',
            arguments: {
              mint: pair.mint,
              inputMint: pair.inputMint,
              amountAtomic: '100000000',
              takerPublicKey: TAKER_WALLET,
              acknowledgeCaution: true,
              mode,
            },
          },
        });
        expect(swapRejected.status).toBe(200);
        expect(swapRejected.body.result.isError).toBe(true);
        expect(swapRejected.body.result.content[0].text).toBe(
          JSON.stringify(swapRejected.body.result.structuredContent),
        );
        expect(swapRejected.body.result.structuredContent).toMatchObject({
          error: 'UNSUPPORTED_INSTRUMENT',
          reasonCode: pair.reasonCode,
          retryable: false,
          requiresCautionAck: false,
        });
      }
    }

    // 3a. Unacknowledged CAUTION (NVDAx live) -> isError with POLICY_GATE_BLOCKED
    const swapBlocked = await postMcp(app, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: false,
          mode: 'swap_with_memo',
        },
      },
    });
    expect(swapBlocked.status).toBe(200);
    expect(swapBlocked.body.result.isError).toBe(true);
    expect(swapBlocked.body.result.structuredContent).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'CAUTION',
      requiresCautionAck: true,
    });

    // 3b. carapace_build_safe_swap omitting inputMint -> MCP InvalidParams error
    const swapMissingInputMint = await postMcp(app, {
      jsonrpc: '2.0',
      id: 51,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: NVDAX_MINT,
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

    // 4. carapace_build_safe_swap memo_only on verified NVDAx replay -> succeeds with explicit inputMint
    const swapMemoOnly = await postMcp(createMcpTestApp(), {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: NVDAX_MINT,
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
    expect(parsedMemoOnly.memoText).toContain('carapace:v1|CAUTION|');
    expect(parsedMemoOnly.inputMint).toBe(USDC_MINT);
    expect(parsedMemoOnly.inputMintSymbol).toBe('USDC');
    expect(parsedMemoOnly.inputMintDecimals).toBe(6);
    expect(parsedMemoOnly.inputMintDefaulted).toBe(false);
    expect(parsedMemoOnly.validForSeconds).toBe(60);
    expect(parsedMemoOnly.signingGuidance).toContain('rebuild');

    // 5. carapace_build_safe_swap on acknowledged NVDAx live -> succeeds (defaulted false)
    const swapNvdax = await postMcp(app, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'carapace_build_safe_swap',
        arguments: {
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
          mode: 'swap_with_memo',
        },
      },
    });
    expect(swapNvdax.status).toBe(200);
    expect(swapNvdax.body.result.isError).toBeUndefined();
    const parsedSwapNvdax = SafeRouteBuildResponseSchema.parse(
      swapNvdax.body.result.structuredContent,
    );
    expect(parsedSwapNvdax.memoText).toContain('carapace:v1|CAUTION|');
    expect(parsedSwapNvdax.inputMint).toBe(USDC_MINT);
    expect(parsedSwapNvdax.inputMintSymbol).toBe('USDC');
    expect(parsedSwapNvdax.inputMintDecimals).toBe(6);
    expect(parsedSwapNvdax.inputMintDefaulted).toBe(false);
    expect(parsedSwapNvdax.validForSeconds).toBe(60);
    expect(parsedSwapNvdax.signingGuidance).toContain('~60s');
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
          const parsedOrder = new URL(url);
          return jsonResponse({
            inputMint: parsedOrder.searchParams.get('inputMint'),
            outputMint: parsedOrder.searchParams.get('outputMint'),
            inAmount: parsedOrder.searchParams.get('amount'),
            swapMode: 'ExactIn',
            outAmount: url.includes(`outputMint=${tslaxMint}`)
              ? '1000000'
              : '17350000',
            router: 'metis',
          });
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          const parsedBuild = new URL(url);
          return jsonResponse({
            inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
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
          inputMint: tslaxMint,
          inAmount: '256510',
          outAmount: '8208320',
          otherAmountThreshold: '8167278',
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
        { outAmount: '8208320', inUsdValue: '1.03', router: 'metis' },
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
      if (!isSol) {
        return jsonResponse(backedXStockMintAccountResult(500));
      }
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: SPL_TOKEN_PROGRAM_ID,
            data: {
              program: 'spl-token',
              parsed: {
                type: 'mint',
                info: {
                  decimals: 9,
                  supply: '0',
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
          if (hit) {
            if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
              const parsedOrder = new URL(url);
              return jsonResponse({
                ...(hit[1] as object),
                inputMint: parsedOrder.searchParams.get('inputMint'),
                outputMint: parsedOrder.searchParams.get('outputMint'),
                inAmount: parsedOrder.searchParams.get('amount'),
                swapMode: 'ExactIn',
              });
            }
            return jsonResponse(hit[1]);
          }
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
            inputMint: USDC_MINT,
            outputMint: NVDAX_MINT,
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
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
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
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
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
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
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
            const parsedBuild = new URL(url);
            return jsonResponse({
              inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
              outputMint:
                parsedBuild.searchParams.get('outputMint') ?? NVDAX_MINT,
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
            mint: NVDAX_MINT,
            inputMint: USDC_MINT,
            amountAtomic: '100000000',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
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
              inputMint: parsed.searchParams.get('inputMint') ?? USDC_MINT,
              inAmount: parsed.searchParams.get('amount') ?? '5000000',
              outAmount: '253266',
              otherAmountThreshold: '252000',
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
                inputMint,
                outputMint,
                inAmount: amount.toString(),
                swapMode: 'ExactIn',
                outAmount: (amount / 4n).toString(),
                inUsdValue: '5.00',
                router: 'metis',
              });
            }
            return jsonResponse({
              inputMint,
              outputMint,
              inAmount: amount.toString(),
              swapMode: 'ExactIn',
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

  it('maintains byte-identical HTTP <-> MCP JSON parity for UNSUPPORTED_INSTRUMENT, POLICY_GATE_BLOCKED, and GUARD_UPSTREAM_DEGRADED', async () => {
    const assertParity = (
      httpRes: request.Response,
      mcpRes: request.Response,
      expectedStatus: number,
      label: string,
    ) => {
      expect(httpRes.status, `${label} HTTP status`).toBe(expectedStatus);
      expect(mcpRes.status, `${label} MCP status`).toBe(200);
      expect(mcpRes.body.result.isError, `${label} isError`).toBe(true);
      const mcpText = String(mcpRes.body.result.content[0].text);
      expect(mcpText, `${label} HTTP vs MCP text`).toBe(httpRes.text);
      expect(
        JSON.stringify(mcpRes.body.result.structuredContent),
        `${label} MCP text vs structuredContent`,
      ).toBe(mcpText);
    };

    const state = {
      failRpcMint: null as string | null,
      tamperedMint: null as string | null,
      fakeValidRoles: false,
      xstocksCatalogStatus: 404,
    };
    const nowMs = Date.parse('2026-12-22T15:30:00Z');
    const nowIso = new Date(nowMs - 10_000).toISOString();

    const parityEquityRef = (url: string): Response | null => {
      if (url === 'https://api.xstocks.fi/api/v2/public/assets') {
        return state.xstocksCatalogStatus === 404
          ? jsonResponse({ data: [] }, 404)
          : jsonResponse(
              { error: 'catalog unavailable' },
              state.xstocksCatalogStatus,
            );
      }
      if (url === 'https://api.diadata.org/v2/assets') {
        return jsonResponse([
          { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
        ]);
      }
      if (url.startsWith('https://api.diadata.org/v2/quotation/stocks/')) {
        return jsonResponse({
          Symbol: 'NVDA',
          Price: 125.0,
          Time: nowIso,
          Quote: 'USD',
          Stale: false,
        });
      }
      if (url.startsWith('https://api.xstocks.fi/api/v2/public/system/')) {
        return jsonResponse({
          symbol: 'NVDAx',
          isMarketTradingHalted: false,
          isAtomicTradingHalted: false,
        });
      }
      if (url.endsWith('/price-data')) return jsonResponse({}, 404);
      if (url.startsWith('https://api.xstocks.fi/api/v2/public/assets/')) {
        if (state.fakeValidRoles) {
          return state.xstocksCatalogStatus === 404
            ? jsonResponse({ data: [] }, 404)
            : jsonResponse(
                { error: 'catalog unavailable' },
                state.xstocksCatalogStatus,
              );
        }
        return jsonResponse({
          underlyingSymbol: 'NVDA',
          isTradingHalted: false,
          underlying: { currency: 'USD', exchange: { country: 'US' } },
          trading: {
            currency: 'USD',
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'market',
            openNow: true,
          },
        });
      }
      return null;
    };

    const parityCoinGecko = (url: string): Response | null => {
      if (!url.includes('/tokens/')) return null;
      if (url.endsWith('/info')) {
        return jsonResponse({
          data: {
            attributes: { symbol: 'NVDAx', gt_verified: true, gt_score: 95 },
          },
        });
      }
      if (url.endsWith('/pools')) {
        return jsonResponse({
          data: [
            {
              type: 'pool',
              attributes: {
                address: 'PoolParity111111111111111111111111111111111',
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '5000000',
                volume_usd: { h24: '2000000' },
              },
            },
          ],
        });
      }
      return jsonResponse({
        data: {
          attributes: {
            symbol: 'NVDAx',
            price_usd: '125.00',
            total_reserve_in_usd: '5000000',
            volume_usd: { h24: '2000000' },
          },
        },
      });
    };

    const parityAccountInfo = (mint: string): Response => {
      if (state.failRpcMint === mint) {
        return jsonResponse({ error: 'rpc outage' }, 503);
      }
      if (state.tamperedMint === mint) {
        return jsonResponse(
          backedXStockMintAccountResult(500, { delegate: TAKER_WALLET }),
        );
      }
      if (mint === FAKE_NVDAX_MINT) {
        return jsonResponse(
          backedXStockMintAccountResult(500, {
            delegate: state.fakeValidRoles
              ? BACKED_XSTOCKS_DELEGATE
              : TAKER_WALLET,
            mint: FAKE_NVDAX_MINT,
            symbol: 'NVDAx',
            uri: 'https://xstocks-metadata.backed.fi/tokens/Solana/NVDAx/metadata.json',
          }),
        );
      }
      if (mint === NVDAX_MINT) {
        return jsonResponse(backedXStockMintAccountResult(500));
      }
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: SPL_TOKEN_PROGRAM_ID,
            data: {
              program: 'spl-token',
              parsed: {
                type: 'mint',
                info: {
                  decimals: mint === WSOL_MINT ? 9 : 6,
                  supply: mint === WSOL_MINT ? '0' : '100000000000',
                  mintAuthority: null,
                  freezeAuthority: null,
                },
              },
            },
          },
        },
      });
    };

    const parityRpc = (init: RequestInit): Response => {
      const body = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: { value: [{ address: 'H1', amount: '100000000' }] },
        });
      }
      if (body.method === 'getAccountInfo') {
        return parityAccountInfo(String(body.params?.[0] ?? ''));
      }
      return jsonResponse({}, 404);
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const eqRes = parityEquityRef(url);
        if (eqRes) return eqRes;
        const cgRes = parityCoinGecko(url);
        if (cgRes) return cgRes;
        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          const parsedOrder = new URL(url);
          return jsonResponse({
            inputMint: parsedOrder.searchParams.get('inputMint'),
            outputMint: parsedOrder.searchParams.get('outputMint'),
            inAmount: parsedOrder.searchParams.get('amount'),
            swapMode: 'ExactIn',
            outAmount: '80000000',
            router: 'metis',
          });
        }
        return init?.method === 'POST'
          ? parityRpc(init)
          : jsonResponse({}, 404);
      }),
    );

    const makeApp = () => {
      const env = parseApiEnv({
        PUBLIC_BASE_URL: 'https://api.carapace.test',
        COINGECKO_MODE: 'auto',
      });
      const service = createSolanaGuardService({
        coingeckoMode: 'auto',
        now: () => nowMs,
      });
      return createCarapaceApp({ env, service, now: () => nowMs });
    };

    const app = makeApp();

    // 1. 422 UNSUPPORTED_INSTRUMENT parity (guard + swap_with_memo + memo_only)
    const unsupportedPairs = [
      { inputMint: USDC_MINT, mint: JUP_MINT },
      { inputMint: BERN_MINT, mint: USDC_MINT },
      { inputMint: USDC_MINT, mint: USDT_MINT },
      { inputMint: JUP_MINT, mint: NVDAX_MINT },
    ] as const;

    for (const pair of unsupportedPairs) {
      const httpGuard = await request(app).post('/api/v1/guard/solana').send({
        mint: pair.mint,
        inputMint: pair.inputMint,
        mode: 'live',
      });
      const mcpGuard = await postMcp(app, {
        jsonrpc: '2.0',
        id: 501,
        method: 'tools/call',
        params: {
          name: 'carapace_guard_solana',
          arguments: {
            mint: pair.mint,
            inputMint: pair.inputMint,
            mode: 'live',
          },
        },
      });
      expect(httpGuard.headers['cache-control']).toBe('no-store');
      assertParity(
        httpGuard,
        mcpGuard,
        422,
        `guard ${pair.inputMint}->${pair.mint}`,
      );

      for (const mode of ['swap_with_memo', 'memo_only'] as const) {
        const swapArgs = {
          mint: pair.mint,
          inputMint: pair.inputMint,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
          mode,
        };
        const httpSwap = await request(app)
          .post('/api/v1/swap/build')
          .send(swapArgs);
        const mcpSwap = await postMcp(app, {
          jsonrpc: '2.0',
          id: 502,
          method: 'tools/call',
          params: { name: 'carapace_build_safe_swap', arguments: swapArgs },
        });
        expect(httpSwap.headers['cache-control']).toBe('no-store');
        assertParity(
          httpSwap,
          mcpSwap,
          422,
          `swap ${mode} ${pair.inputMint}->${pair.mint}`,
        );
      }
    }

    // 2. 422 POLICY_GATE_BLOCKED parity (imitation + acknowledgeCaution: true)
    for (const mode of ['swap_with_memo', 'memo_only'] as const) {
      const swapArgs = {
        mint: FAKE_NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        mode,
      };
      const httpBlocked = await request(app)
        .post('/api/v1/swap/build')
        .send(swapArgs);
      const mcpBlocked = await postMcp(app, {
        jsonrpc: '2.0',
        id: 503,
        method: 'tools/call',
        params: { name: 'carapace_build_safe_swap', arguments: swapArgs },
      });
      assertParity(httpBlocked, mcpBlocked, 422, `imitation ${mode}`);
      expect(httpBlocked.body).toMatchObject({
        error: 'POLICY_GATE_BLOCKED',
        verdict: 'BLOCK_RISK',
        requiresCautionAck: false,
      });
    }

    // 2b. 422 POLICY_GATE_BLOCKED parity (tampered authority on NVDAX_MINT)
    const tamperedApp = makeApp();
    state.tamperedMint = NVDAX_MINT;
    const tamperedArgs = {
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
      mode: 'swap_with_memo' as const,
    };
    const httpTampered = await request(tamperedApp)
      .post('/api/v1/swap/build')
      .send(tamperedArgs);
    const mcpTampered = await postMcp(tamperedApp, {
      jsonrpc: '2.0',
      id: 504,
      method: 'tools/call',
      params: { name: 'carapace_build_safe_swap', arguments: tamperedArgs },
    });
    assertParity(httpTampered, mcpTampered, 422, 'tampered swap_with_memo');
    expect(httpTampered.body.reasonCodes).toContain(
      'ISSUER_AUTHORITY_MISMATCH',
    );
    state.tamperedMint = null;

    // 3a. 503 GUARD_UPSTREAM_DEGRADED parity (sell-side NVDAx -> SOL RPC outage)
    const sell503App = makeApp();
    state.failRpcMint = NVDAX_MINT;
    const sellGuardArgs = {
      mint: WSOL_MINT,
      inputMint: NVDAX_MINT,
      amountAtomic: '100000000',
      mode: 'live' as const,
    };
    const httpSell503 = await request(sell503App)
      .post('/api/v1/guard/solana')
      .send(sellGuardArgs);
    const mcpSell503 = await postMcp(sell503App, {
      jsonrpc: '2.0',
      id: 505,
      method: 'tools/call',
      params: { name: 'carapace_guard_solana', arguments: sellGuardArgs },
    });
    expect(httpSell503.headers['cache-control']).toBe('no-store');
    expect(httpSell503.headers['retry-after']).toBe('2');
    assertParity(httpSell503, mcpSell503, 503, 'sell-side RPC 503');
    expect(httpSell503.body.degradedReasonCodes).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
    state.failRpcMint = null;

    // 3b. 503 GUARD_UPSTREAM_DEGRADED parity (xStocks API 5xx on valid-authority unseeded mint)
    const catalog503App = makeApp();
    state.fakeValidRoles = true;
    state.xstocksCatalogStatus = 503;
    const catArgs = {
      mint: FAKE_NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
      mode: 'memo_only' as const,
    };
    const httpCat503 = await request(catalog503App)
      .post('/api/v1/swap/build')
      .send(catArgs);
    const mcpCat503 = await postMcp(catalog503App, {
      jsonrpc: '2.0',
      id: 506,
      method: 'tools/call',
      params: { name: 'carapace_build_safe_swap', arguments: catArgs },
    });
    expect(httpCat503.headers['cache-control']).toBe('no-store');
    expect(httpCat503.headers['retry-after']).toBe('2');
    assertParity(httpCat503, mcpCat503, 503, 'xStocks catalog 503');
    expect(httpCat503.body.degradedReasonCodes).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
  });
});
