export interface SwrCacheOptions {
  readonly maxEntries?: number;
  readonly now?: () => number;
  readonly onBackgroundError?: (key: string, error: unknown) => void;
}

export interface SwrLoadOptions<T = unknown> {
  readonly ttlMs: number;
  readonly swrMs: number;
  readonly shouldCache?: ((value: T) => boolean) | undefined;
}

export type CacheLookupStatus = 'HIT_FRESH' | 'HIT_STALE' | 'MISS';

export interface SwrCacheResult<T> {
  readonly value: T;
  readonly status: CacheLookupStatus;
}

interface CacheEntry<T> {
  readonly value: T;
  readonly freshUntilMs: number;
  readonly staleUntilMs: number;
}

export class SwrCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly inflight = new Map<string, Promise<T>>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly onBackgroundError:
    | ((key: string, error: unknown) => void)
    | undefined;

  constructor(options: SwrCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? 512;
    this.now = options.now ?? (() => Date.now());
    this.onBackgroundError = options.onBackgroundError;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() > entry.staleUntilMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number, swrMs = 0): void {
    const timestamp = this.now();
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      value,
      freshUntilMs: timestamp + Math.max(0, ttlMs),
      staleUntilMs: timestamp + Math.max(0, ttlMs) + Math.max(0, swrMs),
    });
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
  }

  async getOrLoad(
    key: string,
    loader: () => Promise<T>,
    options: SwrLoadOptions<T>,
  ): Promise<SwrCacheResult<T>> {
    const timestamp = this.now();
    const existing = this.entries.get(key);

    if (existing) {
      if (timestamp <= existing.freshUntilMs) {
        return { value: existing.value, status: 'HIT_FRESH' };
      }
      if (timestamp <= existing.staleUntilMs) {
        this.triggerBackgroundRefresh(key, loader, options);
        return { value: existing.value, status: 'HIT_STALE' };
      }
      this.entries.delete(key);
    }

    const loaded = await this.loadSingleflight(key, loader, options);
    return { value: loaded, status: 'MISS' };
  }

  private triggerBackgroundRefresh(
    key: string,
    loader: () => Promise<T>,
    options: SwrLoadOptions<T>,
  ): void {
    void this.loadSingleflight(key, loader, options).catch((error: unknown) => {
      this.onBackgroundError?.(key, error);
    });
  }

  private loadSingleflight(
    key: string,
    loader: () => Promise<T>,
    options: SwrLoadOptions<T>,
  ): Promise<T> {
    const active = this.inflight.get(key);
    if (active) return active;

    const promise = loader()
      .then((value) => {
        if (options.shouldCache === undefined || options.shouldCache(value)) {
          this.set(key, value, options.ttlMs, options.swrMs);
        }
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }
}
