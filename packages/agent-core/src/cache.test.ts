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
});
