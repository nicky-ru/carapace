import { SwrCache } from '@carapace/agent-core';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchCoinGeckoMultiTokens,
  fetchCoinGeckoTokenBundle,
  getVerifiedRwaIssuerMints,
  parseCoinGeckoRawBundle,
} from './coingecko-client.js';
import {
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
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

describe('coingecko-client cascade and attribution', () => {
  it('cascades Analyst (401) -> Demo (429) -> keyless GeckoTerminal (200)', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, headers });

        if (url.startsWith('https://pro-api.coingecko.com')) {
          return jsonResponse({ error: 'expired analyst key' }, 401);
        }
        if (url.startsWith('https://api.coingecko.com')) {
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
    expect([...fallback.mints.keys()].sort()).toEqual([nvda, tsla].sort());
  });
});
