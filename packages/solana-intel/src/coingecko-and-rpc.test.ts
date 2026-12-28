import { SwrCache } from '@carapace/agent-core';
import { Connection } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import {
  type IssuerListedMint,
  fetchCoinGeckoMultiTokens,
  fetchCoinGeckoTokenBundle,
  getVerifiedRwaIssuerMints,
  parseCoinGeckoRawBundle,
} from './coingecko-client.js';
import {
  SPL_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  fetchMintDecimalsAndSymbol,
  fetchSolanaMintTelemetry,
  getLatestBlockhash,
  isTokenAccountInitialized,
  parseLargestAccountsRaw,
  parseMintAccountRaw,
  recomputeLargestAccountsExcluding,
} from './solana-rpc.js';

const TEST_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

it('sends web3.js RPC requests through the Jayson browser client', async () => {
  const connection = new Connection('https://rpc.example.test', {
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      expect(request).toEqual({
        id: expect.any(String),
        jsonrpc: '2.0',
        method: 'getSlot',
        params: [{ commitment: 'confirmed' }],
      });
      return jsonResponse({ jsonrpc: '2.0', id: request.id, result: 123 });
    },
  });

  await expect(connection.getSlot('confirmed')).resolves.toBe(123);
});

describe('coingecko-client cascade and attribution', () => {
  it('cascades Analyst (401) -> Demo (429) -> keyless GeckoTerminal (200)', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, headers });

        if (new URL(url).origin === 'https://pro-api.coingecko.com') {
          return jsonResponse({ error: 'expired analyst key' }, 401);
        }
        if (new URL(url).origin === 'https://api.coingecko.com') {
          return jsonResponse({ error: 'rate limited' }, 429);
        }
        if (url.includes('/tokens/')) {
          if (url.endsWith('/info')) {
            return jsonResponse({
              data: {
                attributes: {
                  symbol: 'JUP',
                  name: 'Jupiter',
                  gt_verified: true,
                  gt_score: 89.6,
                  holders: { distribution_percentage: { top_10: '64.7203' } },
                },
              },
            });
          }
          if (url.endsWith('/pools')) {
            return jsonResponse({
              data: [
                {
                  type: 'pool',
                  attributes: {
                    address: 'Pool1111111111111111111111111111111111111111',
                    pool_created_at: '2024-03-19T03:11:43Z',
                    reserve_in_usd: '1260834.7774',
                    volume_usd: { h24: '903998.22' },
                    transactions: {
                      h24: { buys: 552, sells: 693, unique_traders: 184 },
                    },
                  },
                },
              ],
            });
          }
          return jsonResponse({
            data: {
              attributes: {
                symbol: 'JUP',
                name: 'Jupiter',
                price_usd: '0.1812789546',
                fdv_usd: '1243842886.77',
                total_reserve_in_usd: '3054111.869192',
                volume_usd: { h24: '2859175.75' },
              },
            },
          });
        }
        return jsonResponse({}, 404);
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCoinGeckoTokenBundle(TEST_MINT, {
      mode: 'auto',
      proApiKey: 'pro-key-test',
      demoApiKey: 'demo-key-test',
      infoCache: new SwrCache(),
      rwaCache: new SwrCache(),
    });

    for (const [input, init] of fetchMock.mock.calls) {
      const origin = new URL(String(input)).origin;
      expect(init?.redirect).toBe('error');
      expect([
        'https://pro-api.coingecko.com',
        'https://api.coingecko.com',
        'https://api.geckoterminal.com',
      ]).toContain(origin);
      const headers = new Headers(init?.headers);
      expect(headers.has('x-cg-pro-api-key')).toBe(
        origin === 'https://pro-api.coingecko.com',
      );
      expect(headers.has('x-cg-demo-api-key')).toBe(
        origin === 'https://api.coingecko.com',
      );
    }
    expect(result.tierUsed).toBe('GECKOTERMINAL');
    expect(result.attribution).toBe('On-chain data provided by GeckoTerminal');
    expect(result.sourceUrl).toBe(
      `https://www.geckoterminal.com/solana/tokens/${TEST_MINT}`,
    );
    expect(result.gtVerified).toBe(true);
    expect(result.top10FallbackBps).toBe(6_472);
    expect(result.degraded).toBe(false);
    expect(calls[0]?.headers['x-cg-pro-api-key']).toBe('pro-key-test');
    expect(calls[1]?.headers['x-cg-demo-api-key']).toBe('demo-key-test');
  });

  it('uses Analyst tier directly when healthy and returns CoinGecko attribution', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/rwas/list')) {
        return jsonResponse([{ address: TEST_MINT, symbol: 'JUP' }]);
      }
      if (url.endsWith('/info')) {
        return jsonResponse({
          data: { attributes: { gt_verified: true, symbol: 'JUP' } },
        });
      }
      if (url.endsWith('/pools')) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({
        data: {
          attributes: {
            symbol: 'JUP',
            price_usd: '0.18',
            total_reserve_in_usd: '3054111.87',
            volume_usd: { h24: '2859175.76' },
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCoinGeckoTokenBundle(TEST_MINT, {
      mode: 'analyst',
      proApiKey: 'pro-live',
      infoCache: new SwrCache(),
      rwaCache: new SwrCache(),
    });

    expect(result.tierUsed).toBe('ANALYST');
    expect(result.attribution).toBe('Data provided by CoinGecko');
    expect(result.isRwaCatalogMatch).toBe(true);
  });

  it('stops cleanly on 404 without falling back to degraded state and skips fetch in replay mode', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ errors: [{ status: '404', title: 'Not Found' }] }, 404),
    );
    vi.stubGlobal('fetch', fetchMock);

    const notFound = await fetchCoinGeckoTokenBundle(TEST_MINT, {
      mode: 'demo',
      demoApiKey: 'demo-key',
      infoCache: new SwrCache(),
      rwaCache: new SwrCache(),
    });
    expect(notFound.notFound).toBe(true);
    expect(notFound.degraded).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const replayFallback = await fetchCoinGeckoTokenBundle(TEST_MINT, {
      mode: 'replay',
    });
    expect(replayFallback.tierUsed).toBe('UNAVAILABLE');
    expect(replayFallback.degraded).toBe(false);
  });

  it('batches /tokens/multi and degrades cleanly when all upstreams fail', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'down' }, 503));
    vi.stubGlobal('fetch', fetchMock);

    const degraded = await fetchCoinGeckoTokenBundle(TEST_MINT, {
      mode: 'auto',
      proApiKey: 'p',
      demoApiKey: 'd',
      infoCache: new SwrCache(),
      rwaCache: new SwrCache(),
    });
    expect(degraded.degraded).toBe(true);
    expect(degraded.tierUsed).toBe('UNAVAILABLE');

    const multiFetch = vi.fn(async () =>
      jsonResponse({
        data: [
          {
            attributes: {
              address: TEST_MINT,
              symbol: 'JUP',
              price_usd: '0.1812',
              total_reserve_in_usd: '3054111',
            },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', multiFetch);
    const multi = await fetchCoinGeckoMultiTokens([TEST_MINT], {
      mode: 'auto',
      multiCache: new SwrCache(),
    });
    expect(multi.items[TEST_MINT]?.priceUsd).toBe('0.1812');
    expect(multi.attribution).toBe('On-chain data provided by GeckoTerminal');
  });
});

describe('solana-rpc Token-2022 decoding, concentration, and fee-ATA check', () => {
  it('decodes SPL Token and Token-2022 extensions accurately (only flagging non-null transferHook)', () => {
    const spl = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 100 },
        value: {
          owner: SPL_TOKEN_PROGRAM_ID,
          data: {
            program: 'spl-token',
            parsed: {
              type: 'mint',
              info: {
                decimals: 6,
                supply: '1000000000',
                mintAuthority: null,
                freezeAuthority: null,
              },
            },
          },
        },
      },
    });
    expect(spl.tokenProgram).toBe('spl-token');
    expect(spl.mintAuthorityActive).toBe(false);
    expect(spl.supplyBigInt).toBe(1_000_000_000n);

    const token2022 = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 200 },
        value: {
          owner: TOKEN_2022_PROGRAM_ID,
          data: {
            program: 'spl-token-2022',
            parsed: {
              type: 'mint',
              info: {
                decimals: 8,
                supply: '100000',
                mintAuthority: 'Auth111',
                freezeAuthority: null,
                extensions: [
                  {
                    extension: 'permanentDelegate',
                    state: { delegate: 'Del111' },
                  },
                  {
                    extension: 'transferHook',
                    state: { authority: 'Auth111', programId: null },
                  },
                  {
                    extension: 'transferFeeConfig',
                    state: {
                      newerTransferFee: { transferFeeBasisPoints: 650 },
                      transferFeeConfigAuthority: 'FeeAuth111',
                      withdrawWithheldAuthority: null,
                    },
                  },
                  {
                    extension: 'nonTransferable',
                    state: {},
                  },
                ],
              },
            },
          },
        },
      },
    });

    expect(token2022.tokenProgram).toBe('token-2022');
    expect(token2022.mintAuthorityActive).toBe(true);
    const hook = token2022.token2022Extensions.find(
      (e) => e.type === 'transferHook',
    );
    expect(hook?.risk).toBe('INFO');
    expect(hook?.details.active).toBe(false);

    const fee = token2022.token2022Extensions.find(
      (e) => e.type === 'transferFeeConfig',
    );
    expect(fee?.risk).toBe('CRITICAL');
    expect(fee?.details.transferFeeBasisPoints).toBe(650);
  });

  it('computes BigInt top-10 concentration and returns null cleanly on RPC 429', () => {
    const largest = parseLargestAccountsRaw(
      {
        jsonrpc: '2.0',
        result: {
          value: [
            { address: 'A', amount: '400' },
            { address: 'B', amount: '250' },
          ],
        },
      },
      1_000n,
    );
    expect(largest.top10ConcentrationBps).toBe(6_500);
    expect(largest.top1ConcentrationBps).toBe(4_000);
    expect(largest.degraded).toBe(false);

    const throttled = parseLargestAccountsRaw(
      {
        httpStatus: 429,
        error: { jsonrpc: '2.0', error: { code: 429, message: 'Too many' } },
      },
      1_000n,
    );
    expect(throttled.top10ConcentrationBps).toBeNull();
    expect(throttled.degraded).toBe(true);
  });

  it('supports RPC blockhash, parallel mint telemetry, and initialized fee-ATA checks', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
          params?: unknown[];
        };
        if (parsedBody.method === 'getLatestBlockhash') {
          return jsonResponse({
            result: {
              context: { slot: 481736150 },
              value: {
                blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
                lastValidBlockHeight: 481736300,
              },
            },
          });
        }
        if (parsedBody.method === 'getTokenLargestAccounts') {
          return jsonResponse(
            { error: { code: 429, message: 'rate limit' } },
            429,
          );
        }
        if (
          parsedBody.params?.[0] ===
          'InitializedAta1111111111111111111111111111'
        ) {
          return jsonResponse({
            result: {
              value: {
                owner: SPL_TOKEN_PROGRAM_ID,
                data: {
                  parsed: {
                    type: 'account',
                    info: { state: 'initialized' },
                  },
                },
              },
            },
          });
        }
        if (
          parsedBody.params?.[0] ===
          'UninitializedAta11111111111111111111111111'
        ) {
          return jsonResponse({ result: { value: null } });
        }
        return jsonResponse({
          result: {
            context: { slot: 481736150 },
            value: {
              owner: SPL_TOKEN_PROGRAM_ID,
              data: {
                program: 'spl-token',
                parsed: {
                  type: 'mint',
                  info: {
                    decimals: 6,
                    supply: '5000000',
                    mintAuthority: null,
                    freezeAuthority: null,
                  },
                },
              },
            },
          },
        });
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const bh = await getLatestBlockhash({ rpcUrl: 'https://rpc.example.com' });
    expect(bh.slot).toBe(481736150);

    const telemetry = await fetchSolanaMintTelemetry(TEST_MINT, {
      rpcUrl: 'https://rpc.example.com',
    });
    expect(telemetry.mintAccount.exists).toBe(true);
    expect(telemetry.largestAccounts.top10ConcentrationBps).toBeNull();

    expect(
      await isTokenAccountInitialized(
        'InitializedAta1111111111111111111111111111',
        { rpcUrl: 'https://rpc.example.com' },
      ),
    ).toBe(true);
    expect(
      await isTokenAccountInitialized(
        'UninitializedAta11111111111111111111111111',
        { rpcUrl: 'https://rpc.example.com' },
      ),
    ).toBe(false);
  });

  it('decodes confidentialTransferMint, confidentialTransferFeeConfig, pausableConfig, and scaledUiAmountConfig', () => {
    const parsed = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 250 },
        value: {
          owner: TOKEN_2022_PROGRAM_ID,
          data: {
            program: 'spl-token-2022',
            parsed: {
              type: 'mint',
              info: {
                decimals: 8,
                supply: '500000000',
                mintAuthority: null,
                freezeAuthority: null,
                extensions: [
                  {
                    extension: 'confidentialTransferMint',
                    state: {
                      authority: 'ConfAuth111',
                      autoApproveNewAccounts: false,
                      auditorElgamalPubkey: 'Elgamal111',
                    },
                  },
                  {
                    extension: 'confidentialTransferMint',
                    state: {
                      authority: null,
                      autoApproveNewAccounts: true,
                      auditorElgamalPubkey: null,
                    },
                  },
                  {
                    extension: 'confidentialTransferFeeConfig',
                    state: {
                      authority: 'FeeAuth111',
                      withdrawWithheldAuthorityElgamalPubkey: 'ElgamalFee111',
                      harvestToMintEnabled: true,
                    },
                  },
                  {
                    extension: 'pausableConfig',
                    state: {
                      authority: 'PauseAuth111',
                      paused: true,
                    },
                  },
                  {
                    extension: 'scaledUiAmountConfig',
                    state: {
                      authority: 'ScaleAuth111',
                      multiplier: '1.0028200945446666',
                      newMultiplier: '1.05',
                      newMultiplierEffectiveTimestamp: 1_765_900_000,
                    },
                  },
                ],
              },
            },
          },
        },
      },
    });

    const confExts = parsed.token2022Extensions.filter(
      (ext) => ext.type === 'confidentialTransferMint',
    );
    expect(confExts).toHaveLength(2);
    expect(confExts[0]?.risk).toBe('HIGH');
    expect(confExts[1]?.risk).toBe('MEDIUM');

    const confFee = parsed.token2022Extensions.find(
      (ext) => ext.type === 'confidentialTransferFeeConfig',
    );
    expect(confFee?.risk).toBe('MEDIUM');

    const pausable = parsed.token2022Extensions.find(
      (ext) => ext.type === 'pausableConfig',
    );
    expect(pausable?.risk).toBe('CRITICAL');
    expect(pausable?.details.paused).toBe(true);

    expect(parsed.scaledUiAmountConfig).toEqual({
      authority: 'ScaleAuth111',
      multiplier: '1.0028200945446666',
      newMultiplier: '1.05',
      newMultiplierEffectiveTimestamp: 1_765_900_000,
    });
  });

  it('classifies valid mints, missing accounts, non-mint accounts, and RPC errors cleanly', async () => {
    const validMint = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 300 },
        value: {
          owner: SPL_TOKEN_PROGRAM_ID,
          data: {
            program: 'spl-token',
            parsed: {
              type: 'mint',
              info: {
                decimals: 6,
                supply: '100',
                isInitialized: true,
                mintAuthority: null,
                freezeAuthority: null,
              },
            },
          },
        },
      },
    });
    expect(validMint).toMatchObject({
      exists: true,
      isMint: true,
      degraded: false,
      accountOwner: SPL_TOKEN_PROGRAM_ID,
      accountType: 'mint',
      tokenProgram: 'spl-token',
      sourceUrl: `https://solscan.io/token/${TEST_MINT}`,
    });

    const missing = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: { context: { slot: 301 }, value: null },
    });
    expect(missing).toMatchObject({
      exists: false,
      isMint: false,
      degraded: false,
      accountOwner: null,
      accountType: null,
      tokenProgram: 'unknown',
    });

    const walletRaw = {
      jsonrpc: '2.0',
      result: {
        context: { slot: 302 },
        value: {
          lamports: 1_000_000,
          owner: SYSTEM_PROGRAM_ID,
          data: ['', 'base64'],
        },
      },
    };
    const wallet = parseMintAccountRaw(TEST_MINT, walletRaw);
    expect(wallet).toMatchObject({
      exists: true,
      isMint: false,
      degraded: false,
      accountOwner: SYSTEM_PROGRAM_ID,
      accountType: null,
      tokenProgram: 'unknown',
      sourceUrl: `https://solscan.io/account/${TEST_MINT}`,
    });

    const ata = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 303 },
        value: {
          owner: SPL_TOKEN_PROGRAM_ID,
          data: {
            program: 'spl-token',
            parsed: { type: 'account', info: { state: 'initialized' } },
          },
        },
      },
    });
    expect(ata).toMatchObject({
      exists: true,
      isMint: false,
      degraded: false,
      accountOwner: SPL_TOKEN_PROGRAM_ID,
      accountType: 'account',
      tokenProgram: 'unknown',
    });

    const multisig = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 304 },
        value: {
          owner: SPL_TOKEN_PROGRAM_ID,
          data: {
            program: 'spl-token',
            parsed: { type: 'multisig', info: { m: 2, n: 3 } },
          },
        },
      },
    });
    expect(multisig).toMatchObject({
      exists: true,
      isMint: false,
      degraded: false,
      accountOwner: SPL_TOKEN_PROGRAM_ID,
      accountType: 'multisig',
      tokenProgram: 'unknown',
    });

    const uninitMint = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 305 },
        value: {
          owner: TOKEN_2022_PROGRAM_ID,
          data: {
            program: 'spl-token-2022',
            parsed: {
              type: 'mint',
              info: {
                decimals: 9,
                supply: '0',
                isInitialized: false,
                mintAuthority: null,
                freezeAuthority: null,
              },
            },
          },
        },
      },
    });
    expect(uninitMint).toMatchObject({
      exists: true,
      isMint: false,
      degraded: false,
      accountOwner: TOKEN_2022_PROGRAM_ID,
      accountType: 'mint',
      tokenProgram: 'unknown',
    });

    const programAcct = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      result: {
        context: { slot: 306 },
        value: {
          owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
          executable: true,
          data: {
            program: 'bpf-upgradeable-loader',
            parsed: { type: 'program', info: { programData: 'PD111' } },
          },
        },
      },
    });
    expect(programAcct).toMatchObject({
      exists: true,
      isMint: false,
      degraded: false,
      accountOwner: 'BPFLoaderUpgradeab1e11111111111111111111111',
      accountType: 'program',
      tokenProgram: 'unknown',
    });

    const rpcError = parseMintAccountRaw(TEST_MINT, {
      jsonrpc: '2.0',
      error: { code: -32005, message: 'Node is behind' },
    });
    expect(rpcError).toMatchObject({
      exists: false,
      isMint: false,
      degraded: true,
      accountOwner: null,
      accountType: null,
      tokenProgram: 'unknown',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(walletRaw)),
    );
    const walletMeta = await fetchMintDecimalsAndSymbol(TEST_MINT, {
      rpcUrl: 'https://rpc.example.com',
    });
    expect(walletMeta).toEqual({
      decimals: null,
      symbol: null,
      tokenProgram: 'unknown',
      scaledUiAmountConfig: null,
      metadataUri: null,
    });
  });

  it('excludes known DEX pool accounts from top-10 holder concentration (FIX-04)', () => {
    const rawLargest = {
      jsonrpc: '2.0',
      result: {
        value: [
          { address: 'PoolVault111', amount: '600' },
          { address: 'Holder1', amount: '200' },
          { address: 'Holder2', amount: '100' },
        ],
      },
    };
    const poolSet = new Set(['PoolVault111']);
    const excludedDirect = parseLargestAccountsRaw(rawLargest, 1_000n, poolSet);
    expect(excludedDirect.excludedPoolAccountCount).toBe(1);
    expect(excludedDirect.top10ConcentrationBps).toBe(3_000);
    expect(excludedDirect.top1ConcentrationBps).toBe(2_000);

    const baseline = parseLargestAccountsRaw(rawLargest, 1_000n);
    expect(baseline.top10ConcentrationBps).toBe(9_000);
    const recomputed = recomputeLargestAccountsExcluding(
      baseline,
      1_000n,
      poolSet,
    );
    expect(recomputed.excludedPoolAccountCount).toBe(1);
    expect(recomputed.top10ConcentrationBps).toBe(3_000);
  });

  it('requires exact mint match in RWA catalog and prefers active-volume pools over stale zero-volume pools', () => {
    const symbolSpoof = parseCoinGeckoRawBundle({
      mint: 'FakeMint1111111111111111111111111111111111111',
      token: { data: { attributes: { symbol: 'NVDAx', price_usd: '125.0' } } },
      info: null,
      pools: {
        data: [
          {
            type: 'pool',
            attributes: {
              address: 'StalePool111',
              reserve_in_usd: '5000000',
              volume_usd: { h24: '0' },
            },
          },
          {
            type: 'pool',
            attributes: {
              address: 'ActivePool222',
              reserve_in_usd: '400000',
              volume_usd: { h24: '150000' },
            },
          },
        ],
      },
      rwasList: {
        data: [
          {
            symbol: 'NVDAx',
            address: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
          },
        ],
      },
    });
    expect(symbolSpoof.isRwaCatalogMatch).toBe(false);
    expect(symbolSpoof.primaryPoolAddress).toBe('ActivePool222');
    expect(symbolSpoof.knownPoolAddresses).toEqual([
      'StalePool111',
      'ActivePool222',
    ]);

    const exactMatch = parseCoinGeckoRawBundle({
      mint: 'FakeMint1111111111111111111111111111111111111',
      token: null,
      info: null,
      pools: null,
      rwasList: {
        data: [
          {
            symbol: 'NVDAx',
            contract_address: 'FakeMint1111111111111111111111111111111111111',
          },
        ],
      },
    });
    expect(exactMatch.isRwaCatalogMatch).toBe(true);
  });

  it('reads Demo /rwas/issuers/{id} solana platforms and falls back to the seed set', async () => {
    const nvda = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
    const tsla = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const googl = 'XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN';
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        expect(url).toBe(
          'https://api.coingecko.com/api/v3/rwas/issuers/xstocks-ecosystem',
        );
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers['x-cg-demo-api-key']).toBe('demo-key');
        expect(headers['x-cg-pro-api-key']).toBeUndefined();
        return jsonResponse({
          id: 'xstocks-ecosystem',
          name: 'xStocks',
          tokens: [
            {
              id: 'nvidia-xstock',
              symbol: 'nvdax',
              platforms: { solana: nvda },
            },
            {
              id: 'alphabet-xstock',
              symbol: 'googlx',
              platforms: { solana: googl },
            },
          ],
        });
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const listed = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
      demoApiKey: 'demo-key',
      cache: new SwrCache(),
    });
    expect(listed.source).toBe('COINGECKO');
    expect(listed.mints.get(nvda)?.underlyingTicker).toBe('NVDA');
    expect(listed.mints.get(googl)?.underlyingTicker).toBe('GOOGL');
    expect(listed.mints.has(tsla)).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('timeout');
      }),
    );
    const fallback = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
      cache: new SwrCache(),
    });
    expect(fallback.source).toBe('OFFLINE_SEED');
    expect([...fallback.mints.keys()].sort()).toEqual(
      [
        nvda,
        tsla,
        'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
        'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
      ].sort(),
    );
  });

  it('cascades Pro -> Demo -> Keyless for /rwas/issuers/{id}, tolerates malformed entries, skips empty payloads, and logs structured fallback warnings', async () => {
    const nvda = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
    const tsla = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const spcxx = 'Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8';
    const brkbx = 'Xs6B6zawENwAbWVi7w92rjazLuAr5Az59qgWKcNb45x';

    // 1. Uses Pro endpoint with x-cg-pro-api-key and parses SPCXx + BRK.Bx despite malformed siblings
    const proFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(url).toBe(
          'https://pro-api.coingecko.com/api/v3/rwas/issuers/xstocks-ecosystem',
        );
        expect(headers['x-cg-pro-api-key']).toBe('pro-key-test');
        expect(headers['x-cg-demo-api-key']).toBeUndefined();
        return jsonResponse({
          id: 'xstocks-ecosystem',
          tokens: [
            null,
            { id: 'bad-platforms', symbol: 'badx', platforms: null },
            { id: 'bad-values', symbol: 123, platforms: { solana: 456 } },
            {
              id: 'wrapped-spacex-xstock',
              symbol: 'wspcxx',
              platforms: { 'x-layer': '0x8e2e' },
            },
            {
              id: 'spacex-xstocks',
              symbol: 'spcxx',
              platforms: { ethereum: '0x68fa', solana: spcxx },
            },
            {
              id: 'berkshire-hathaway-xstock',
              symbol: 'brk.bx',
              platforms: { solana: brkbx },
            },
          ],
        });
      },
    );
    vi.stubGlobal('fetch', proFetch);

    const proResult = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
      mode: 'auto',
      proApiKey: 'pro-key-test',
      demoApiKey: 'demo-key-test',
      cache: new SwrCache(),
    });
    expect(proResult.source).toBe('COINGECKO');
    expect(proResult.mints.get(spcxx)?.underlyingTicker).toBe('SPCX');
    expect(proResult.mints.get(brkbx)?.underlyingTicker).toBe('BRK.B');
    expect(proResult.mints.has(nvda)).toBe(true);
    expect(proResult.mints.has(tsla)).toBe(true);

    // 2. Cascades Pro (401) -> Demo (200 empty tokens[]) -> Keyless (200 valid) without caching empty payload
    const cascadeCalls: Array<{
      url: string;
      headers: Record<string, string>;
    }> = [];
    const cascadeFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const headers = (init?.headers ?? {}) as Record<string, string>;
        cascadeCalls.push({ url, headers });
        if (new URL(url).origin === 'https://pro-api.coingecko.com') {
          return jsonResponse({ error: 'unauthorized' }, 401);
        }
        if (headers['x-cg-demo-api-key']) {
          return jsonResponse({ id: 'xstocks-ecosystem', tokens: [] }, 200);
        }
        return jsonResponse({
          id: 'xstocks-ecosystem',
          tokens: [
            {
              id: 'spacex-xstocks',
              symbol: 'spcxx',
              platforms: { solana: spcxx },
            },
          ],
        });
      },
    );
    vi.stubGlobal('fetch', cascadeFetch);

    const cascadeCache = new SwrCache<ReadonlyMap<string, IssuerListedMint>>();
    const cascaded = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
      mode: 'auto',
      proApiKey: 'pro-key-test',
      demoApiKey: 'demo-key-test',
      cache: cascadeCache,
    });
    expect(cascaded.source).toBe('COINGECKO');
    expect(cascaded.mints.has(spcxx)).toBe(true);
    expect(cascadeCalls).toHaveLength(3);
    expect(cascadeCalls[0]?.url).toContain('pro-api.coingecko.com');
    expect(cascadeCalls[1]?.headers['x-cg-demo-api-key']).toBe('demo-key-test');
    expect(cascadeCalls[2]?.headers['x-cg-demo-api-key']).toBeUndefined();

    // Cached hit avoids further fetches
    const cachedHit = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
      mode: 'auto',
      proApiKey: 'pro-key-test',
      cache: cascadeCache,
    });
    expect(cachedHit.mints.has(spcxx)).toBe(true);
    expect(cascadeCalls).toHaveLength(3);

    // 3. All tiers failing logs structured warning without leaking API keys and returns OFFLINE_SEED
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          if (headers['x-cg-pro-api-key']) {
            return jsonResponse({ error: 'forbidden' }, 403);
          }
          if (headers['x-cg-demo-api-key']) {
            return jsonResponse({ error: 'rate limited' }, 429);
          }
          return jsonResponse({ error: 'unavailable' }, 503);
        }),
      );

      const allFailed = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
        mode: 'auto',
        proApiKey: 'pro-key-test',
        demoApiKey: 'demo-key-test',
        cache: new SwrCache(),
      });
      expect(allFailed.source).toBe('OFFLINE_SEED');
      expect(allFailed.mints.has(spcxx)).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = String(warnSpy.mock.calls[0]?.[0] ?? '');
      expect(logged).toContain('coingecko_rwa_issuer_fallback');
      expect(logged).toContain('OFFLINE_SEED');
      expect(logged).not.toContain('pro-key-test');
      expect(logged).not.toContain('demo-key-test');

      // 4. Replay mode skips network and warnings cleanly
      const replayFetch = vi.fn(async () => {
        throw new Error('should not fetch in replay mode');
      });
      vi.stubGlobal('fetch', replayFetch);
      const replayOnly = await getVerifiedRwaIssuerMints('xstocks-ecosystem', {
        mode: 'replay',
        proApiKey: 'pro-key-test',
        cache: new SwrCache(),
      });
      expect(replayOnly.source).toBe('OFFLINE_SEED');
      expect(replayFetch).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

it('rejects non-segment provider inputs before fetching', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const invalid = 'https://example.test:8443/token';
  expect((await fetchCoinGeckoTokenBundle(invalid)).tierUsed).toBe(
    'UNAVAILABLE',
  );
  expect((await fetchCoinGeckoMultiTokens([TEST_MINT, invalid])).tierUsed).toBe(
    'UNAVAILABLE',
  );
  await getVerifiedRwaIssuerMints('..');
  expect(fetchMock).not.toHaveBeenCalled();
});
