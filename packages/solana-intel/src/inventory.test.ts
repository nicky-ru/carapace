import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createSolanaGuardService } from './guard-service.js';
import { discoverStocks } from './inventory.js';
import {
  BACKED_XSTOCKS_DELEGATE as delegate,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY as freeze,
  BACKED_XSTOCKS_MINT_AUTHORITY as mintAuthority,
  resolveRegulatedIssuer,
  verifyIssuerRoles,
} from './rwa-registry.js';
import { TOKEN_2022_PROGRAM_ID, parseMintAccountRaw } from './solana-rpc.js';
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
  'skips absent market checks on %s without losing RPC or exit evidence',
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
    const result = await createSolanaGuardService({}).evaluateSolanaGuard({
      mint,
    });
    expect(result.reasonCodes).toContain('MARKET_UNAVAILABLE');
    expect(result.reasonCodes.join()).not.toMatch(
      /THIN_LIQUIDITY|WASH_VOLUME|NO_ACTIVE_POOL/,
    );
    if (id === 'token2022-trap') expect(result.verdict).toBe('BLOCK_RISK');
    if (id === 'jup-usdc-safe') expect(result.verdict).toBe('CAUTION');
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
    let reads = 0;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const u = new URL(input);
      if (u.hostname === 'api.mainnet-beta.solana.com') {
        if (JSON.parse(String(init.body)).method === 'getAccountInfo')
          return Response.json({ result: { value } });
        reads++;
        if (jup && reads === 1) return Response.json({ error: { code: 429 } });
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
      if (u.hostname === 'api.jup.ag')
        return Response.json(
          u.searchParams.get('outputMint') === mint
            ? sources.jupiterEntryOrder
            : sources.jupiterExitOrder,
        );
      return Response.json({}, { status: 404 });
    });
    const service = createSolanaGuardService({
      now: () => Date.parse('2026-12-27T12:05:00Z'),
    });
    if (jup)
      expect(
        (await service.evaluateSolanaGuard({ mint })).telemetry.holders?.status,
      ).toBe('UNAVAILABLE');
    const result = await service.evaluateSolanaGuard({ mint });
    expect(result.telemetry.top10ConcentrationBps).toBe(bps);
    if (mint.startsWith('XsFake')) {
      expect(result.verdict).toBe('BLOCK_RISK');
      return;
    }
    expect(result.verdict).toBe('CAUTION');
    if (bps === 9369) {
      expect(result.reasonCodes).toContain('HIGH_HOLDER_CONCENTRATION');
      expect(result.reasonCodes).toContain('REGULATED_RWA_AUTHORITY');
      expect(result.telemetry.xstockPeg.underlyingTicker).toBe('AAPL');
      expect(result.riskScore).toBe(50);
    } else expect(result.riskScore).toBe(jup ? 0 : 15);
    if (!jup)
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
  'labels JUP sells and checks held transfer restrictions (paused %s)',
  async (paused) => {
    const { mint: inputMint, sources } = JSON.parse(
      readFileSync(
        new URL('../../../fixtures/replay/jup-usdc-safe.json', import.meta.url),
        'utf8',
      ),
    );
    const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const u = new URL(input);
      if (u.hostname === 'api.mainnet-beta.solana.com') {
        const rpc = JSON.parse(String(init.body));
        if (rpc.method === 'getTokenLargestAccounts')
          return Response.json({ result: { value: [] } });
        if (rpc.params[0] === inputMint && paused)
          return Response.json({
            result: {
              value: {
                ...account,
                data: {
                  parsed: {
                    type: 'mint',
                    info: {
                      ...account.data.parsed.info,
                      extensions: [
                        {
                          extension: 'pausableConfig',
                          state: { paused, authority: freeze },
                        },
                      ],
                    },
                  },
                },
              },
            },
          });
        return Response.json(sources.solanaMintAccount);
      }
      if (u.hostname === 'api.jup.ag')
        return Response.json({
          outAmount:
            u.searchParams.get('outputMint') === mint ? '300000' : '1523500',
          router: 'metis',
        });
      return Response.json({}, { status: 404 });
    });
    const result = await createSolanaGuardService({}).evaluateSolanaGuard({
      mint,
      inputMint,
      amountAtomic: '1523600',
    });
    expect(result.telemetry.jupiterSimulation.inputMintSymbol).toBe('JUP');
    expect(result.telemetry.heldToken?.mint).toBe(inputMint);
    expect(result.reasonCodes.includes('INPUT_TRANSFER_RESTRICTED')).toBe(
      paused,
    );
    expect(result.verdict).toBe(paused ? 'BLOCK_RISK' : 'CAUTION');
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

it.each(['buy', 'sell', 'mismatch', 'non-usdc', 'dislocated'])(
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
                        {
                          extension: 'scaledUiAmountConfig',
                          state: { multiplier: '1.25' },
                        },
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
