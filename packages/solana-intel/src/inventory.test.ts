import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createSolanaGuardService } from './guard-service.js';
import { discoverStocks } from './inventory.js';
import {
  BACKED_XSTOCKS_DELEGATE as delegate,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY as freeze,
  BACKED_XSTOCKS_MINT_AUTHORITY as mintAuthority,
} from './rwa-registry.js';
import { TOKEN_2022_PROGRAM_ID } from './solana-rpc.js';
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
