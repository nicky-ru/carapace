import { describe, expect, it } from 'vitest';
import { SwrCache } from './cache.js';

describe('SwrCache (zero-timer TTL + SWR + singleflight)', () => {
  it('serves fresh hits without invoking loader and expires past SWR window', async () => {
    let nowMs = 1_000;
    let loads = 0;
    const cache = new SwrCache<string>({ now: () => nowMs });

    const first = await cache.getOrLoad(
      'k1',
      async () => {
        loads++;
        return `v${loads}`;
      },
      { ttlMs: 100, swrMs: 200 },
    );
    expect(first).toEqual({ value: 'v1', status: 'MISS' });

    nowMs = 1_050;
    const second = await cache.getOrLoad(
      'k1',
      async () => {
        loads++;
        return `v${loads}`;
      },
      { ttlMs: 100, swrMs: 200 },
    );
    expect(second).toEqual({ value: 'v1', status: 'HIT_FRESH' });
    expect(loads).toBe(1);

    nowMs = 1_400;
    const third = await cache.getOrLoad(
      'k1',
      async () => {
        loads++;
        return `v${loads}`;
      },
      { ttlMs: 100, swrMs: 200 },
    );
    expect(third).toEqual({ value: 'v2', status: 'MISS' });
    expect(loads).toBe(2);
  });

  it('serves stale hit immediately during SWR window and refreshes once in background', async () => {
    let nowMs = 1_000;
    let loads = 0;
    const cache = new SwrCache<string>({ now: () => nowMs });

    await cache.getOrLoad(
      'k1',
      async () => {
        loads++;
        return `v${loads}`;
      },
      { ttlMs: 100, swrMs: 200 },
    );

    nowMs = 1_150;
    const staleHit = await cache.getOrLoad(
      'k1',
      async () => {
        loads++;
        return `v${loads}`;
      },
      { ttlMs: 100, swrMs: 200 },
    );
    expect(staleHit).toEqual({ value: 'v1', status: 'HIT_STALE' });

    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toBe(2);
    expect(cache.get('k1')).toBe('v2');
  });

  it('deduplicates concurrent cache misses with singleflight', async () => {
    let loads = 0;
    let resolveLoader!: (value: string) => void;
    const cache = new SwrCache<string>();

    const loader = () => {
      loads++;
      return new Promise<string>((resolve) => {
        resolveLoader = resolve;
      });
    };

    const p1 = cache.getOrLoad('shared', loader, { ttlMs: 100, swrMs: 100 });
    const p2 = cache.getOrLoad('shared', loader, { ttlMs: 100, swrMs: 100 });
    expect(loads).toBe(1);

    resolveLoader('singleflight-value');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.value).toBe('singleflight-value');
    expect(r2.value).toBe('singleflight-value');
  });

  it('skips caching when shouldCache returns false while preserving singleflight deduplication', async () => {
    let loads = 0;
    let resolveFirst!: (value: string) => void;
    const cache = new SwrCache<string>();

    const firstLoader = () => {
      loads++;
      return new Promise<string>((resolve) => {
        resolveFirst = resolve;
      });
    };

    const p1 = cache.getOrLoad('transient', firstLoader, {
      ttlMs: 1_000,
      swrMs: 1_000,
      shouldCache: () => false,
    });
    const p2 = cache.getOrLoad('transient', firstLoader, {
      ttlMs: 1_000,
      swrMs: 1_000,
      shouldCache: () => false,
    });
    expect(loads).toBe(1);

    resolveFirst('degraded-1');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ value: 'degraded-1', status: 'MISS' });
    expect(r2).toEqual({ value: 'degraded-1', status: 'MISS' });
    expect(cache.get('transient')).toBeUndefined();

    const retry = await cache.getOrLoad(
      'transient',
      async () => {
        loads++;
        return 'healthy-2';
      },
      {
        ttlMs: 1_000,
        swrMs: 1_000,
        shouldCache: (value) => !value.startsWith('degraded'),
      },
    );
    expect(retry).toEqual({ value: 'healthy-2', status: 'MISS' });
    expect(loads).toBe(2);
    expect(cache.get('transient')).toBe('healthy-2');
  });

  it('does not overwrite a healthy cached entry when SWR background refresh fails shouldCache', async () => {
    let nowMs = 1_000;
    let loads = 0;
    const cache = new SwrCache<string>({ now: () => nowMs });

    await cache.getOrLoad(
      'k-swr',
      async () => {
        loads++;
        return 'healthy';
      },
      {
        ttlMs: 100,
        swrMs: 200,
        shouldCache: (value) => value !== 'degraded',
      },
    );

    nowMs = 1_150;
    const staleHit = await cache.getOrLoad(
      'k-swr',
      async () => {
        loads++;
        return 'degraded';
      },
      {
        ttlMs: 100,
        swrMs: 200,
        shouldCache: (value) => value !== 'degraded',
      },
    );
    expect(staleHit).toEqual({ value: 'healthy', status: 'HIT_STALE' });

    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toBe(2);
    expect(cache.get('k-swr')).toBe('healthy');
  });
});
