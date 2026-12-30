import { SwrCache } from '@carapace/agent-core';
import { describe, expect, it, vi } from 'vitest';
import {
  type HolderSample,
  TOKEN_2022_PROGRAM_ID,
  fetchSolanaMintTelemetry,
  parseLargestAccountsRaw,
  recomputeLargestAccountsExcluding,
} from './solana-rpc.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const RPC_URL = 'https://rpc.example.test';
const POOL_VAULT = 'PoolVaultNVDAx11111111111111111111111111111';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeMintRpcBody(supply = '1000', slot = 500_000_001) {
  return {
    jsonrpc: '2.0',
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
              supply,
              isInitialized: true,
              mintAuthority: null,
              freezeAuthority: null,
            },
          },
        },
      },
    },
  };
}

function makeLargestRpcBody(
  accounts: readonly { readonly address: string; readonly amount: string }[],
  slot = 500_000_001,
) {
  return {
    jsonrpc: '2.0',
    result: {
      context: { slot },
      value: accounts,
    },
  };
}

describe('solana-rpc holder stability and reporting (#65)', () => {
  it('preserves slot and observedAt when recomputing largest accounts excluding pools', () => {
    const baseline = {
      ...parseLargestAccountsRaw(
        makeLargestRpcBody([
          { address: POOL_VAULT, amount: '500' },
          { address: 'Holder1', amount: '250' },
          { address: 'Holder2', amount: '150' },
        ]),
        1_000n,
      ),
      slot: 500_000_010,
      observedAt: '2026-12-30T15:00:00.000Z',
    };

    const recomputed = recomputeLargestAccountsExcluding(
      baseline,
      1_000n,
      new Set([POOL_VAULT]),
    );
    expect(recomputed).toMatchObject({
      slot: 500_000_010,
      observedAt: '2026-12-30T15:00:00.000Z',
      excludedPoolAccountCount: 1,
      accountCount: 2,
      top10ConcentrationBps: 4_000,
      top1ConcentrationBps: 2_500,
      degraded: false,
    });

    const withNulls = {
      ...baseline,
      slot: null,
      observedAt: null,
    };
    const recomputedNulls = recomputeLargestAccountsExcluding(
      withNulls,
      1_000n,
      new Set([POOL_VAULT]),
    );
    expect(recomputedNulls.slot).toBeNull();
    expect(recomputedNulls.observedAt).toBeNull();
    expect(recomputedNulls.excludedPoolAccountCount).toBe(1);

    const withoutOptionalKeys = parseLargestAccountsRaw(
      makeLargestRpcBody([
        { address: POOL_VAULT, amount: '500' },
        { address: 'Holder1', amount: '250' },
      ]),
      1_000n,
    );
    const recomputedNoKeys = recomputeLargestAccountsExcluding(
      withoutOptionalKeys,
      1_000n,
      new Set([POOL_VAULT]),
    );
    expect('slot' in recomputedNoKeys).toBe(false);
    expect('observedAt' in recomputedNoKeys).toBe(false);
    expect(recomputedNoKeys.top10ConcentrationBps).toBe(2_500);

    const unchangedEmpty = recomputeLargestAccountsExcluding(
      baseline,
      1_000n,
      new Set(),
    );
    expect(unchangedEmpty).toBe(baseline);

    const degraded = {
      ...baseline,
      degraded: true,
      slot: null,
      observedAt: null,
      top10ConcentrationBps: null,
      top1ConcentrationBps: null,
    };
    expect(
      recomputeLargestAccountsExcluding(
        degraded,
        1_000n,
        new Set([POOL_VAULT]),
      ),
    ).toBe(degraded);
  });

  it('tracks NVDAx through cache hit, TTL expiry, degraded timeout (un-cached), and concentration jump recovery', async () => {
    const t0 = Date.parse('2026-12-30T15:00:00.000Z');
    let nowMs = t0;
    const now = () => nowMs;
    const holdersCache = new SwrCache<HolderSample>({ maxEntries: 512, now });
    let largestCalls = 0;

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
        };
        if (body.method === 'getAccountInfo') {
          return jsonResponse(makeMintRpcBody('1000', 500_000_001));
        }
        if (body.method === 'getTokenLargestAccounts') {
          largestCalls += 1;
          if (largestCalls === 1) {
            return jsonResponse(
              makeLargestRpcBody(
                [
                  { address: POOL_VAULT, amount: '400' },
                  { address: 'Holder1', amount: '200' },
                  { address: 'Holder2', amount: '100' },
                ],
                500_000_001,
              ),
            );
          }
          if (largestCalls === 2) {
            throw new DOMException('Request timed out', 'TimeoutError');
          }
          return jsonResponse(
            makeLargestRpcBody(
              [
                { address: 'Whale1', amount: '850' },
                { address: 'Whale2', amount: '50' },
              ],
              500_000_099,
            ),
          );
        }
        return jsonResponse({}, 404);
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    // 1. Cold load at t0 -> caches sample with controlled observedAt and slot.
    const first = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(largestCalls).toBe(1);
    expect(first.largestAccounts).toMatchObject({
      degraded: false,
      slot: 500_000_001,
      observedAt: '2026-12-30T15:00:00.000Z',
      top10ConcentrationBps: 7_000,
      top1ConcentrationBps: 4_000,
      accountCount: 3,
    });
    const firstExcluded = recomputeLargestAccountsExcluding(
      first.largestAccounts,
      first.mintAccount.supplyBigInt,
      new Set([POOL_VAULT]),
    );
    expect(firstExcluded).toMatchObject({
      slot: 500_000_001,
      observedAt: '2026-12-30T15:00:00.000Z',
      excludedPoolAccountCount: 1,
      top10ConcentrationBps: 3_000,
    });

    // 2. Repeated call at +30s and exact +60s boundary hits cache cleanly.
    nowMs = t0 + 30_000;
    const cachedMid = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    nowMs = t0 + 60_000;
    const cachedBoundary = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(largestCalls).toBe(1);
    expect(cachedMid.largestAccounts).toMatchObject({
      degraded: false,
      slot: 500_000_001,
      observedAt: '2026-12-30T15:00:00.000Z',
      top10ConcentrationBps: 7_000,
    });
    expect(cachedBoundary.largestAccounts).toMatchObject({
      degraded: false,
      slot: 500_000_001,
      observedAt: '2026-12-30T15:00:00.000Z',
      top10ConcentrationBps: 7_000,
    });

    // 3. After 60s TTL expiry, RPC timeout resolves null -> degraded with null slot/observedAt, NOT cached.
    nowMs = t0 + 60_001;
    const timedOut = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(largestCalls).toBe(2);
    expect(timedOut.largestAccounts).toMatchObject({
      degraded: true,
      slot: null,
      observedAt: null,
      top10ConcentrationBps: null,
      top1ConcentrationBps: null,
      accountCount: 0,
    });
    expect(holdersCache.size).toBe(0);

    // 4. Recovery fetches fresh sample immediately and preserves genuine >80% concentration jump.
    nowMs = t0 + 61_000;
    const recovered = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(largestCalls).toBe(3);
    expect(recovered.largestAccounts).toMatchObject({
      degraded: false,
      slot: 500_000_099,
      observedAt: '2026-12-30T15:01:01.000Z',
      top10ConcentrationBps: 9_000,
      top1ConcentrationBps: 8_500,
      accountCount: 2,
    });

    // 5. Subsequent call within new 60s window serves the recovered sample from cache.
    nowMs = t0 + 70_000;
    const cachedRecovered = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(largestCalls).toBe(3);
    expect(cachedRecovered.largestAccounts).toMatchObject({
      slot: 500_000_099,
      observedAt: '2026-12-30T15:01:01.000Z',
      top10ConcentrationBps: 9_000,
    });
  });

  it('distinguishes empty accounts list (non-degraded, uncached) from JSON-RPC error responses (degraded, null metadata)', async () => {
    const t0 = Date.parse('2026-12-30T16:00:00.000Z');
    const now = () => t0;
    const holdersCache = new SwrCache<HolderSample>({ maxEntries: 512, now });
    let callNum = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
        };
        if (body.method === 'getAccountInfo') {
          return jsonResponse(makeMintRpcBody('1000', 500_000_123));
        }
        callNum += 1;
        if (callNum === 1) {
          return jsonResponse(makeLargestRpcBody([], 500_000_123));
        }
        if (callNum === 2) {
          return jsonResponse({
            jsonrpc: '2.0',
            result: { context: { slot: 500_000_124 }, value: [] },
            error: { code: -32005, message: 'Node is behind' },
          });
        }
        return jsonResponse({
          jsonrpc: '2.0',
          result: {
            context: { slot: -1 },
            value: [{ address: 'Holder1', amount: '250' }],
          },
        });
      }),
    );

    const empty = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(empty.largestAccounts).toMatchObject({
      degraded: false,
      accountCount: 0,
      top10ConcentrationBps: null,
      top1ConcentrationBps: null,
      slot: 500_000_123,
      observedAt: '2026-12-30T16:00:00.000Z',
    });
    expect(holdersCache.size).toBe(0);

    const rpcError = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(rpcError.largestAccounts).toMatchObject({
      degraded: true,
      accountCount: 0,
      top10ConcentrationBps: null,
      top1ConcentrationBps: null,
      slot: null,
      observedAt: null,
    });
    expect(holdersCache.size).toBe(0);

    const badSlot = await fetchSolanaMintTelemetry(
      NVDAX_MINT,
      { rpcUrl: RPC_URL, now },
      holdersCache,
    );
    expect(badSlot.largestAccounts).toMatchObject({
      degraded: false,
      accountCount: 1,
      top10ConcentrationBps: 2_500,
      slot: null,
      observedAt: '2026-12-30T16:00:00.000Z',
    });
    expect(holdersCache.size).toBe(1);
    expect(callNum).toBe(3);
  });
});
