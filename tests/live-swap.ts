import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

// Feed raw upstream responses through the live collectors and guard, including
// the wallet checks. Each test controls the build and optional simulation RPCs.
function readSources(file: string) {
  return JSON.parse(
    readFileSync(
      new URL(`../fixtures/replay/${file}.json`, import.meta.url),
      'utf8',
    ),
    // NVDAx rotated its issuer authorities after the snapshot was recorded.
    (_, value) => {
      if (value === '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq')
        return 'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC';
      if (value === 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs')
        return '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c';
      return value;
    },
  ) as { mint: string; sources: Record<string, unknown> };
}
const jup = readSources('jup-usdc-safe');
const nvdax = readSources('nvdax-xstock');
const fixtures = [jup, readSources('token2022-trap'), nvdax];
const xstockMints = new Set([
  nvdax.mint,
  'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', // TSLAx
  'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', // AAPLx
  'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', // SPYx
]);
const noPool = '9NoPoo11111111111111111111111111111111111111';

function resolveFixture(mintOrUrl: string | undefined) {
  const direct = fixtures.find((f) => mintOrUrl?.includes(f.mint));
  if (direct) return direct;
  if (mintOrUrl && [...xstockMints].some((m) => mintOrUrl.includes(m))) {
    return nvdax;
  }
  return jup;
}

function handleLiveSwapRpc(
  method: string | undefined,
  solanaMintAccount: unknown,
  customSimulation: boolean,
): Response | null {
  switch (method) {
    case 'getAccountInfo':
      return Response.json(solanaMintAccount);
    case 'getTokenLargestAccounts':
      return Response.json({
        result: { value: [{ address: 'H1', amount: '1000' }] },
      });
    case 'getTokenSupply':
      return Response.json({
        result: { value: { amount: '1000000000000', decimals: 6 } },
      });
    case 'getMultipleAccounts':
      return Response.json({
        result: {
          value: [
            {
              lamports: 50000000,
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
    case 'getMinimumBalanceForRentExemption':
      return Response.json({ result: 2039280 });
    case 'simulateTransaction':
      return customSimulation
        ? null
        : Response.json({
            result: { value: { err: null, unitsConsumed: 120000, logs: [] } },
          });
    default:
      return null;
  }
}

export function mockLiveSwapInputs({ customSimulation = false } = {}) {
  const transactionFetch = globalThis.fetch;
  const upstream = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const { method, params } = JSON.parse(String(init?.body ?? '{}')) as {
        method?: string;
        params?: string[];
      };
      const mint = method ? String(params?.[0]) : url;
      const { sources } = resolveFixture(mint);
      if (url.includes('/swap/v2/order')) {
        if (url.includes(noPool))
          return Response.json({ errorCode: 'NO_ROUTE' }, { status: 400 });
        const output = new URL(url).searchParams.get('outputMint');
        return Response.json(
          (output !== null && xstockMints.has(output)) ||
            fixtures.some((f) => f.mint === output)
            ? sources.jupiterEntryOrder
            : sources.jupiterExitOrder,
        );
      }
      if (url.includes('/tokens/')) {
        if (url.includes('/pools'))
          return Response.json(
            url.includes(noPool) ? { data: [] } : sources.coingeckoPools,
          );
        return Response.json(
          url.includes('/info')
            ? sources.coingeckoInfo
            : sources.coingeckoToken,
        );
      }
      const rpcRes = handleLiveSwapRpc(
        method,
        sources.solanaMintAccount,
        customSimulation,
      );
      if (rpcRes) return rpcRes;
      if (method || url.includes('/swap/v2/build'))
        return transactionFetch(input, init);
      return Response.json({}, { status: 404 });
    },
  );
  vi.stubGlobal('fetch', upstream);
  return upstream;
}
