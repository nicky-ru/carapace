import { readFileSync } from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import { expect, it, vi } from 'vitest';
import { createSolanaGuardService } from './guard-service.js';
import { UnsupportedInstrumentError } from './instrument-eligibility.js';
import { discoverStocks, inventory, lookupStock } from './inventory.js';
import {
  BACKED_XSTOCKS_DELEGATE as delegate,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY as freeze,
  BACKED_XSTOCKS_MINT_AUTHORITY as mintAuthority,
  resolveRegulatedIssuer,
  verifyIssuerRoles,
} from './rwa-registry.js';
import {
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  parseMintAccountRaw,
} from './solana-rpc.js';
const account = {
  owner: TOKEN_2022_PROGRAM_ID,
  data: {
    parsed: {
      type: 'mint',
      info: {
        isInitialized: true,
        decimals: 8,
        supply: '100000000000',
        mintAuthority,
        freezeAuthority: freeze,
        extensions: [{ extension: 'permanentDelegate', state: { delegate } }],
      },
    },
  },
};
it('keeps live NVDAx independently verified with no market provider', async () => {
  const { mint, sources } = JSON.parse(
    readFileSync(
      new URL('../../../fixtures/replay/nvdax-xstock.json', import.meta.url),
      'utf8',
    ),
  );
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    urls.push(url.hostname);
    if (url.hostname === 'api.mainnet-beta.solana.com')
      return Response.json(
        JSON.parse(String(init.body)).method === 'getAccountInfo'
          ? { result: { context: { slot: 1 }, value: account } }
          : { result: { value: [] } },
      );
    if (url.hostname === 'api.jup.ag')
      return Response.json(
        url.searchParams.get('outputMint') === mint
          ? sources.jupiterEntryOrder
          : sources.jupiterExitOrder,
      );
    return Response.json({}, { status: 404 });
  });
  const service = createSolanaGuardService({});
  const result = await service.evaluateSolanaGuard({ mint });
  expect(result.telemetry.issuerVerification?.status).toBe('VERIFIED');
  expect(result.reasonCodes).toContain('REGULATED_RWA_AUTHORITY');
  expect(result.verdict).not.toBe('BLOCK_RISK');
  expect(result.dataMode).toBe('LIVE');
  await service.listPresets();
  expect(urls.join()).not.toMatch(/gecko/i);
});
it('follows issuer pagination and deduplicates records', async () => {
  const row = {
    symbol: 'SPYx',
    solanaMint: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
  };
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(
      url.endsWith('?page=2')
        ? { data: [row, { symbol: 'spoof' }] }
        : { data: [row], next: '?page=2' },
    ),
  );
  const result = await discoverStocks();
  expect(result.mints.get(row.solanaMint)?.symbol).toBe('SPYx');
  expect(result).toMatchObject({ duplicates: 1, malformed: 1, partial: true });
});
it.each(['jup-usdc-safe', 'wash-pool-trap', 'token2022-trap'])(
  'rejects non-stock fixture %s with 422 UNSUPPORTED_INSTRUMENT',
  async (id) => {
    const { mint, sources } = JSON.parse(
      readFileSync(
        new URL(`../../../fixtures/replay/${id}.json`, import.meta.url),
        'utf8',
      ),
    );
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.mainnet-beta.solana.com')
        return Response.json(
          JSON.parse(String(init.body)).method === 'getAccountInfo'
            ? sources.solanaMintAccount
            : sources.solanaLargestAccounts,
        );
      if (url.hostname === 'api.jup.ag')
        return Response.json(
          url.searchParams.get('outputMint') === mint
            ? sources.jupiterEntryOrder
            : sources.jupiterExitOrder,
        );
      return Response.json({}, { status: 404 });
    });
    await expect(
      createSolanaGuardService({}).evaluateSolanaGuard({ mint }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof UnsupportedInstrumentError &&
        err.code === 'UNSUPPORTED_INSTRUMENT' &&
        err.statusCode === 422 &&
        err.reasonCode === 'UNSUPPORTED_INSTRUMENT' &&
        err.retryable === false &&
        err.requiresCautionAck === false,
    );
  },
);
it.each([
  ['XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', 9369],
  ['XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', 6227],
  ['Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', 6742],
  ['XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', 6639],
  ['JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 6421],
  ['XsFake1111111111111111111111111111111111111', 6227],
] as const)(
  'scores %s independently of optional market data',
  async (mint, bps) => {
    const jup = mint.startsWith('JUP');
    const { sources } = JSON.parse(
      readFileSync(
        new URL(
          `../../../fixtures/replay/${jup ? 'jup-usdc-safe' : 'nvdax-xstock'}.json`,
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const value = jup
      ? sources.solanaMintAccount.result.value
      : structuredClone(account);
    value.data.parsed.info.supply = '10000000000';
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const u = new URL(input);
      if (u.hostname === 'api.mainnet-beta.solana.com') {
        if (JSON.parse(String(init.body)).method === 'getAccountInfo')
          return Response.json({ result: { value } });
        return Response.json({
          result: {
            context: { slot: 42 },
            value: Array.from({ length: 10 }, (_, i) => ({
              address: String(i),
              amount: String(bps * 100000),
            })),
          },
        });
      }
      if (u.hostname === 'api.jup.ag') {
        const isEntry = u.searchParams.get('outputMint') === mint;
        return Response.json(
          isEntry
            ? { ...sources.jupiterEntryOrder, outputMint: mint }
            : { ...sources.jupiterExitOrder, inputMint: mint },
        );
      }
      return Response.json({}, { status: 404 });
    });
    const service = createSolanaGuardService({
      now: () => Date.parse('2026-12-27T12:05:00Z'),
    });
    if (jup) {
      await expect(service.evaluateSolanaGuard({ mint })).rejects.toMatchObject(
        {
          code: 'UNSUPPORTED_INSTRUMENT',
          statusCode: 422,
          reasonCode: 'UNSUPPORTED_INSTRUMENT',
        },
      );
      return;
    }
    const result = await service.evaluateSolanaGuard({ mint });
    expect(result.telemetry.top10ConcentrationBps).toBe(bps);
    if (mint.startsWith('XsFake')) {
      expect(result.verdict).toBe('BLOCK_RISK');
      expect(result.safeRoute.requiresCautionAck).toBe(false);
      expect(result.safeRoute.allowed).toBe(false);
      return;
    }
    expect(result.verdict).toBe('CAUTION');
    if (bps === 9369) {
      expect(result.reasonCodes).toContain('HIGH_HOLDER_CONCENTRATION');
      expect(result.reasonCodes).toContain('REGULATED_RWA_AUTHORITY');
      expect(result.telemetry.xstockPeg.underlyingTicker).toBe('AAPL');
      expect(result.riskScore).toBe(50);
    } else expect(result.riskScore).toBe(15);
    expect(result.telemetry.issuerVerification?.status).toBe('VERIFIED');
  },
);
it('binds the Solana deployment from an issuer detail response', async () => {
  const mint = 'Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8';
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(
      url.endsWith('/SPCXx')
        ? {
            symbol: 'SPCXx',
            deployments: [
              {
                network: 'Ethereum',
                address: '0x9d275685dc284c8eb1c79f6aba7a63dc75ec890a',
              },
              {
                network: 'Solana',
                chainId: null,
                address: mint,
                stablecoins: [
                  {
                    network: 'Solana',
                    address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                  },
                ],
              },
            ],
          }
        : [{ symbol: 'SPCXx' }],
    ),
  );
  const result = await discoverStocks();
  expect(result.mints.get(mint)?.symbol).toBe('SPCXx');
});
it.each([false, true])(
  'labels TSLAx sells and checks held transfer restrictions (paused %s)',
  async (paused) => {
    const inputMint = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const usdcAccount = {
      owner: SPL_TOKEN_PROGRAM_ID,
      data: {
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
    const tslaAccount = {
      ...account,
      data: {
        parsed: {
          type: 'mint',
          info: {
            ...account.data.parsed.info,
            extensions: [
              ...account.data.parsed.info.extensions,
              ...(paused
                ? [
                    {
                      extension: 'pausableConfig',
                      state: { paused: true, authority: freeze },
                    },
                  ]
                : []),
            ],
          },
        },
      },
    };
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const u = new URL(input);
      if (u.hostname === 'api.mainnet-beta.solana.com') {
        const rpc = JSON.parse(String(init.body));
        if (rpc.method === 'getTokenLargestAccounts')
          return Response.json({ result: { value: [] } });
        return Response.json({
          result: {
            context: { slot: 100 },
            value: rpc.params[0] === inputMint ? tslaAccount : usdcAccount,
          },
        });
      }
      if (u.hostname === 'api.jup.ag')
        return Response.json({
          outAmount:
            u.searchParams.get('outputMint') === mint ? '300000' : '1523500',
          router: 'metis',
        });
      return Response.json({}, { status: 404 });
    });
    const result = await createSolanaGuardService({
      now: () => Date.parse('2026-12-28T09:15:00Z'),
    }).evaluateSolanaGuard({
      mint,
      inputMint,
      amountAtomic: '1523600',
    });
    expect(result.telemetry.jupiterSimulation.inputMintSymbol).toBe('TSLAx');
    expect(result.telemetry.heldToken?.mint).toBe(inputMint);
    expect(result.telemetry.heldToken?.issuerStatus).toBe('VERIFIED');
    expect(result.reasonCodes.includes('INPUT_TRANSFER_RESTRICTED')).toBe(
      paused,
    );
    expect(result.verdict).toBe(paused ? 'BLOCK_RISK' : 'CAUTION');
  },
);

async function candidates(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({
    symbol: `TEST${i}x`,
    solanaMint: new PublicKey(i + 1).toBase58(),
  }));
  vi.stubGlobal('fetch', async () => Response.json(rows));
  const result = await discoverStocks();
  return new Map(
    [...result.mints].filter(([, v]) => v.symbol.startsWith('TEST')),
  );
}
it.each([0, 1, 99, 100, 101, 300, 500])(
  'batches %i mint reads without quotes',
  async (n) => {
    const keys = await candidates(n);
    const calls: number[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      const { method, params } = JSON.parse(String(init.body));
      expect(method).toBe('getMultipleAccounts');
      calls.push(params[0].length);
      return Response.json({
        result: { context: { slot: 1 }, value: params[0].map(() => account) },
      });
    });
    const result = await inventory(keys);
    expect(result.verified).toBe(n);
    expect(calls).toHaveLength(Math.ceil(n / 100));
    expect(calls.every((x) => x <= 100)).toBe(true);
  },
);
it('rejects missing and swapped roles and isolates unavailable accounts', async () => {
  const keys = await candidates(4);
  const withRoles = (roles: object) => ({
    ...account,
    data: {
      parsed: { type: 'mint', info: { ...account.data.parsed.info, ...roles } },
    },
  });
  vi.stubGlobal('fetch', async () =>
    Response.json({
      result: {
        context: { slot: 1 },
        value: [
          account,
          null,
          withRoles({ freezeAuthority: null, extensions: [] }),
          withRoles({ mintAuthority: freeze, freezeAuthority: mintAuthority }),
        ],
      },
    }),
  );
  expect(await inventory(keys)).toMatchObject({
    verified: 1,
    rejected: 2,
    unavailable: 1,
  });
});

it('rejects caller-created records even with a valid address', async () => {
  const mint = new PublicKey(932).toBase58();
  const report = await inventory(
    new Map([[mint, { mint, symbol: 'TESTx', underlyingTicker: 'TEST' }]]),
  );
  expect(report).toMatchObject({ attempts: 0, rejected: 1, verified: 0 });
});
it.each([false, true])(
  'coalesces and caches complete reads with malformed row %s',
  async (malformed) => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const url = new URL(input);
      calls.push(url.hostname);
      if (url.hostname === 'api.xstocks.fi')
        return Response.json([
          { symbol: 'TESTx', solanaMint: new PublicKey(932).toBase58() },
          ...(malformed ? [{ symbol: 'BADx', solanaMint: 'invalid' }] : []),
        ]);
      const body = JSON.parse(String(init.body));
      return Response.json({
        result: {
          context: { slot: 42 },
          value: body.params[0].map(() => account),
        },
      });
    });
    const service = createSolanaGuardService({});
    await Promise.all([service.listStocks(), service.listStocks()]);
    const cached = await service.listStocks();
    expect(cached.items).toHaveLength(5);
    expect(cached.partial).toBe(malformed);
    expect(calls).toEqual(['api.xstocks.fi', 'api.mainnet-beta.solana.com']);
  },
);
it.each([
  ['absent', []],
  [
    'replaced',
    [{ extension: 'permanentDelegate', state: { delegate: freeze } }],
  ],
  [
    'invalid pause',
    [
      ...account.data.parsed.info.extensions,
      { extension: 'pausableConfig', state: { authority: delegate } },
    ],
  ],
  [
    'invalid confidential',
    [
      ...account.data.parsed.info.extensions,
      { extension: 'confidentialTransferMint', state: { authority: freeze } },
    ],
  ],
] as const)(
  'rejects a listed stock with %s compliance authority',
  (_, extensions) => {
    const mint = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
    const issuer = resolveRegulatedIssuer(mint);
    if (!issuer) throw Error('Missing SPYx seed');
    const value = {
      ...account,
      data: {
        parsed: {
          type: 'mint',
          info: { ...account.data.parsed.info, extensions },
        },
      },
    };
    const parsed = parseMintAccountRaw(mint, {
      result: { context: { slot: 9 }, value },
    });
    expect(parsed.isMint).toBe(true);
    expect(verifyIssuerRoles(issuer, parsed)).toBe(false);
  },
);

it.each([
  [503, '{}', 'HTTP_ERROR'],
  [200, '<html>', 'INVALID_JSON'],
  [200, '{"unrecognized":[]}', 'UNSUPPORTED_SHAPE'],
  [200, '[]', 'EMPTY_CATALOG'],
] as const)(
  'explains catalog status %s for %s',
  async (status, body, failure) => {
    vi.stubGlobal('fetch', async () => new Response(body, { status }));
    const result = await discoverStocks();
    expect(result).toMatchObject({
      partial: true,
      listed: 0,
      malformed: 0,
      httpStatus: status,
      failure,
    });
    expect(result.mints.size).toBe(4);
  },
);
it('keeps earlier catalog rows when the next page fails', async () => {
  const mint = new PublicKey(413).toBase58();
  vi.stubGlobal('fetch', async (url: string) =>
    url.endsWith('?page=2')
      ? new Response(null, { status: 429 })
      : Response.json({
          data: {
            items: [
              {
                symbol: 'TESTx',
                deployments: [{ network: 'Solana', address: mint }],
              },
              {
                symbol: 'ETHx',
                deployments: [{ network: 'Ethereum', address: '0x123' }],
              },
            ],
            pagination: { next: '?page=2' },
          },
        }),
  );
  const catalog = await discoverStocks();
  expect(catalog).toMatchObject({
    failure: 'HTTP_ERROR',
    httpStatus: 429,
    partial: true,
    pages: 1,
    rows: 2,
    listed: 1,
    excluded: 1,
    malformed: 0,
  });
  expect(catalog.mints.has(mint)).toBe(true);
});
it('does not call an off-origin pagination link', async () => {
  const calls = vi.fn(async () =>
    Response.json({
      items: [{ symbol: 'TESTx', solanaMint: new PublicKey(618).toBase58() }],
      next: 'https://example.com/api/v2/public/assets?page=2',
    }),
  );
  vi.stubGlobal('fetch', calls);
  expect(await discoverStocks()).toMatchObject({
    partial: true,
    listed: 1,
    failure: 'INVALID_NEXT_URL',
  });
  expect(calls).toHaveBeenCalledTimes(1);
});

it('verifies the Solana deployment from xStocks v2 nodes without a detail lookup', async () => {
  // Shape from the BMNPx catalog entry. Use a synthetic mint and account.
  const mint = new PublicKey(886).toBase58();
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(url);
    if (url === 'https://api.xstocks.fi/api/v2/public/assets')
      return Response.json({
        nodes: [
          {
            id: '65c7200b-6648-4f59-a6b7-32e7721df296',
            symbol: 'BMNPx',
            underlyingSymbol: 'BMNP',
            coingeckoId: null,
            deployments: [
              { network: 'Ethereum', address: '0x123' },
              { network: 'Solana', address: mint, chainId: null },
            ],
          },
        ],
      });
    const { params } = JSON.parse(String(init.body));
    return Response.json({
      result: { context: { slot: 12 }, value: params[0].map(() => account) },
    });
  });
  const catalog = await discoverStocks();
  expect(catalog).toMatchObject({
    rows: 1,
    listed: 1,
    partial: false,
    failure: null,
  });
  expect(catalog.mints.get(mint)).toEqual({
    symbol: 'BMNPx',
    mint,
    underlyingTicker: 'BMNP',
  });
  const report = await inventory(catalog.mints);
  expect(report.records).toContainEqual({ mint, slot: 12, reason: 'VERIFIED' });
  expect(requests).toHaveLength(2);
});
it('follows xStocks zero-based page numbers until hasNextPage is false', async () => {
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    const page = urls.length;
    return Response.json({
      nodes: [
        {
          symbol: `STOCK${page}x`,
          solanaMint: new PublicKey(920 + page).toBase58(),
        },
      ],
      totalCount: 2,
      page: { currentPage: page - 1, hasNextPage: page === 1 },
    });
  });
  expect(await discoverStocks()).toMatchObject({
    total: 2,
    rows: 2,
    listed: 2,
    partial: false,
    pages: 2,
  });
  expect(urls[1]).toBe('https://api.xstocks.fi/api/v2/public/assets?page=1');
});
it('keeps a truncated nodes list partial even if all pinned fallback mints are present', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      nodes: [{ symbol: 'BMNPx', solanaMint: new PublicKey(919).toBase58() }],
      totalCount: 4,
    }),
  );
  expect(await discoverStocks()).toMatchObject({
    failure: 'INCOMPLETE_PAGINATION',
    total: 4,
    rows: 1,
    partial: true,
  });
});

it.each([0, 2, null])(
  'reports partial discovery when the issuer returns page %s instead of page one',
  async (currentPage) => {
    const calls = vi.fn(async (url: string) => {
      const page = url.includes('?') ? currentPage : 0;
      return Response.json({
        nodes: [{ symbol: 'BMNPx', solanaMint: new PublicKey(919).toBase58() }],
        page: page === null ? null : { currentPage: page, hasNextPage: true },
      });
    });
    vi.stubGlobal('fetch', calls);
    expect(await discoverStocks()).toMatchObject({
      failure: 'PAGE_MISMATCH',
      partial: true,
      pages: 1,
      currentPage,
      listed: 1,
      duplicates: 0,
    });
    expect(calls).toHaveBeenCalledTimes(2);
  },
);

it('reports the rejected symbol without admitting its address', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      nodes: [
        { symbol: 'GOODx', solanaMint: new PublicKey(12).toBase58() },
        { symbol: 'BADx', solanaMint: 'invalid' },
      ],
    }),
  );
  const result = await discoverStocks();
  expect(result).toMatchObject({
    traversalComplete: true,
    partial: true,
    malformed: 1,
    rejectedRows: [
      { row: 2, symbol: 'BADx', reason: 'INVALID_SOLANA_ADDRESS' },
    ],
  });
  expect(result.mints.has('invalid')).toBe(false);
});
it.each(['catalog', 'rpc'])(
  'retries an incomplete %s read',
  async (failure) => {
    let catalogs = 0;
    let batches = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (new URL(url).origin === 'https://api.xstocks.fi') {
        catalogs++;
        if (failure === 'catalog' && catalogs === 1)
          return new Response(null, { status: 503 });
        return Response.json([
          { symbol: 'TESTx', solanaMint: new PublicKey(91).toBase58() },
        ]);
      }
      batches++;
      const keys = JSON.parse(String(init.body)).params[0];
      return Response.json({
        result: {
          context: { slot: 5 },
          value: keys.map(() =>
            failure === 'rpc' && batches === 1 ? null : account,
          ),
        },
      });
    });
    const service = createSolanaGuardService({});
    expect((await service.listStocks()).partial).toBe(true);
    expect((await service.listStocks()).items).toHaveLength(5);
    expect(batches).toBe(2);
    expect(catalogs).toBe(failure === 'catalog' ? 2 : 1);
  },
);
it('flags a successful CLI traversal beyond the hosted page fetch deadline', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const response = Response.json([
    { symbol: 'TESTx', solanaMint: new PublicKey(91).toBase58() },
  ]);
  vi.stubGlobal('fetch', async () => {
    clock.mockReturnValue(60001);
    return response;
  });
  try {
    expect(await discoverStocks({ catalogTimeoutMs: 60000 })).toMatchObject({
      catalogMs: 60001,
      hostedDeadlineMs: 60000,
      withinHostedDeadline: false,
      traversalComplete: true,
    });
  } finally {
    clock.mockRestore();
  }
});

it('accepts 4GLDx from the issuer and binds cold lookups to the exact deployment', async () => {
  const mint = new PublicKey(413).toBase58();
  const uri =
    'https://xstocks-metadata.backed.fi/tokens/Solana/4GLDx/metadata.json';
  const record = {
    symbol: '4GLDx',
    deployments: [{ network: 'Solana', address: mint }],
  };
  const fetcher = vi.fn(async (url: string) =>
    Response.json(url.endsWith('/4GLDx') ? record : { nodes: [record] }),
  );
  vi.stubGlobal('fetch', fetcher);
  expect((await discoverStocks()).mints.get(mint)?.underlyingTicker).toBe(
    '4GLD',
  );
  expect(await lookupStock(mint, uri, 4500)).toMatchObject({
    mint,
    underlyingTicker: '4GLD',
  });
  expect(
    await lookupStock(new PublicKey(419).toBase58(), uri, 4500),
  ).toBeUndefined();
  expect(
    await lookupStock(mint, uri.replace('backed.fi', 'example.org'), 4500),
  ).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

function multiplierState(mode: string) {
  if (mode === 'missing') return {};
  if (mode === 'future')
    return {
      newMultiplier: '1.25',
      newMultiplierEffectiveTimestamp: 1893456000,
    };
  return { multiplier: mode === 'invalid' ? '0' : '1.25' };
}

const executionModes = [
  'buy',
  'sell',
  'mismatch',
  'non-usdc',
  'dislocated',
  'missing',
  'future',
  'invalid',
  'unscaled',
];
it.each(executionModes)(
  'prices extended xStock %s from the existing USDC order',
  async (mode) => {
    const stock = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const sell = mode === 'sell';
    const mint = sell ? usdc : stock;
    const inputMint = sell
      ? stock
      : mode === 'non-usdc'
        ? 'So11111111111111111111111111111111111111112'
        : usdc;
    const amountAtomic = sell ? '25000000' : '100000000';
    const out = sell ? '100000000' : '25000000';
    const scaledExtensions =
      mode === 'unscaled'
        ? []
        : [{ extension: 'scaledUiAmountConfig', state: multiplierState(mode) }];
    let orders = 0;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const u = new URL(input);
      if (u.hostname === 'api.jup.ag') {
        orders++;
        const entry = u.searchParams.get('inputMint') === inputMint;
        return Response.json({
          inputMint: entry ? inputMint : mint,
          outputMint: entry ? mint : inputMint,
          inAmount: mode === 'mismatch' ? '1' : u.searchParams.get('amount'),
          outAmount: entry ? out : amountAtomic,
        });
      }
      if (u.hostname === 'api.mainnet-beta.solana.com') {
        const { method, params } = JSON.parse(String(init.body));
        const value =
          params[0] === stock
            ? {
                ...account,
                data: {
                  parsed: {
                    type: 'mint',
                    info: {
                      ...account.data.parsed.info,
                      extensions: [
                        ...account.data.parsed.info.extensions,
                        ...scaledExtensions,
                      ],
                    },
                  },
                },
              }
            : {
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                data: {
                  parsed: {
                    type: 'mint',
                    info: {
                      decimals: 6,
                      supply: '1000000000',
                      isInitialized: true,
                      mintAuthority: null,
                      freezeAuthority: null,
                    },
                  },
                },
              };
        return Response.json({
          result: {
            context: { slot: 100 },
            value: method === 'getAccountInfo' ? value : [],
          },
        });
      }
      if (u.pathname.endsWith('/price-data'))
        return Response.json({ quote: mode === 'dislocated' ? 300 : 320 });
      if (u.pathname.endsWith('/status/TSLAx'))
        return Response.json({
          symbol: 'TSLAx',
          isMarketTradingHalted: false,
          isAtomicTradingHalted: false,
        });
      if (u.pathname.endsWith('/assets/TSLAx'))
        return Response.json({
          underlyingSymbol: 'TSLA',
          isTradingHalted: false,
          underlying: { currency: 'USD', exchange: { country: 'US' } },
          trading: {
            currency: 'USD',
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'extended',
            openNow: true,
          },
        });
      return Response.json({}, { status: 404 });
    });
    const result = await createSolanaGuardService({
      now: () => Date.parse('2026-12-28T09:15:00Z'),
    }).evaluateSolanaGuard({ mint, inputMint, amountAtomic });
    const peg = result.telemetry.xstockPeg;
    expect(orders).toBe(2);
    expect(result.telemetry.jupiterSimulation.spotDivergenceBps).toBeNull();
    expect(peg.referenceStatus).toBe('UNVERIFIED_AGE');
    if (['missing', 'future', 'invalid'].includes(mode)) {
      expect(peg).toMatchObject({
        dexPriceSource: null,
        dexPriceUsd: null,
        spreadBps: null,
        dexPriceUnavailableReason: 'INVALID_MULTIPLIER',
      });
      expect(result.verdict).toBe('CAUTION');
      return;
    }
    if (mode === 'unscaled') {
      expect(peg.dexPriceUsd).toBe('400');
      return;
    }
    if (mode === 'non-usdc' || mode === 'mismatch') {
      expect(peg.dexPriceUnavailableReason).toBe(
        mode === 'mismatch' ? 'NO_MATCHING_ORDER' : 'NON_USDC_PAIR',
      );
      expect(peg.spreadBps).toBeNull();
      return;
    }
    expect(peg).toMatchObject({
      dexPriceSource: 'JUPITER_USDC_EXECUTION',
      dexPriceUsd: '320',
      referenceAgeSeconds: null,
    });
    if (mode === 'dislocated') {
      expect(result.verdict).toBe('WAIT_STALE_NAV');
      expect(peg.spreadBps).toBeGreaterThan(150);
    } else expect(peg.spreadBps).toBe(0);
  },
);
