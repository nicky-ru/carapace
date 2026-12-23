import type { Request, RequestHandler } from 'express';
import type { Store } from 'express-rate-limit';

export interface IpRateLimiterOptions {
  readonly windowMs?: number;
  readonly maxRequests: number;
  readonly maxBuckets?: number;
  readonly now?: () => number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
  readonly resetAtMs: number;
}

export interface IpRateLimiter {
  consume(key: string): RateLimitDecision;
  middleware(): RequestHandler;
  reset(): void;
}

interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_BUCKETS = 10_000;

export function extractClientIp(req: Request): string {
  const rawIp = req.ip?.trim();
  if (rawIp && rawIp.length > 0) {
    return rawIp;
  }
  const remote = req.socket.remoteAddress?.trim();
  return remote && remote.length > 0 ? remote : 'unknown';
}

function pruneExpiredBuckets(
  buckets: Map<string, RateLimitBucket>,
  nowMs: number,
  maxBuckets: number,
): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAtMs <= nowMs) {
      buckets.delete(key);
    } else if (buckets.size < maxBuckets) {
      break;
    }
  }

  while (buckets.size >= maxBuckets) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    buckets.delete(oldestKey);
  }
}

// One store per REST quota group keeps the capacity bound independent per group.
export function createWindowStore(now: () => number, windowMs: number): Store {
  const groups = new Map<string, Map<string, RateLimitBucket>>();
  function bucketsFor(key: string) {
    const group = key.split(':', 1)[0] ?? 'default';
    let buckets = groups.get(group);
    if (!buckets) {
      buckets = new Map();
      groups.set(group, buckets);
    }
    return buckets;
  }
  return {
    localKeys: true,
    increment(key) {
      const time = now();
      const buckets = bucketsFor(key);
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAtMs <= time) {
        pruneExpiredBuckets(buckets, time, DEFAULT_MAX_BUCKETS);
        bucket = { count: 0, resetAtMs: time + windowMs };
        buckets.set(key, bucket);
      }
      bucket.count++;
      return { totalHits: bucket.count, resetTime: new Date(bucket.resetAtMs) };
    },
    decrement(key) {
      const bucket = bucketsFor(key).get(key);
      if (bucket && bucket.count > 0) bucket.count--;
    },
    resetKey(key) {
      bucketsFor(key).delete(key);
    },
  };
}

export function createIpRateLimiter(
  options: IpRateLimiterOptions,
): IpRateLimiter {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxRequests = options.maxRequests;
  const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;
  const now = options.now ?? (() => Date.now());

  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error('Rate limiter windowMs must be a positive number');
  }
  if (!Number.isInteger(maxRequests) || maxRequests <= 0) {
    throw new Error('Rate limiter maxRequests must be a positive integer');
  }
  if (!Number.isInteger(maxBuckets) || maxBuckets <= 0) {
    throw new Error('Rate limiter maxBuckets must be a positive integer');
  }

  const buckets = new Map<string, RateLimitBucket>();

  function consume(rawKey: string): RateLimitDecision {
    const nowMs = now();
    const key = rawKey.trim() || 'unknown';
    pruneExpiredBuckets(buckets, nowMs, maxBuckets);

    const existing = buckets.get(key);
    if (!existing || existing.resetAtMs <= nowMs) {
      if (existing) {
        buckets.delete(key);
      }
      const resetAtMs = nowMs + windowMs;
      buckets.set(key, { count: 1, resetAtMs });
      return {
        allowed: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: 0,
        resetAtMs,
      };
    }

    if (existing.count >= maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.resetAtMs - nowMs) / 1000),
      );
      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        retryAfterSeconds,
        resetAtMs: existing.resetAtMs,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - existing.count),
      retryAfterSeconds: 0,
      resetAtMs: existing.resetAtMs,
    };
  }

  function middleware(): RequestHandler {
    return (req, res, next) => {
      const decision = consume(extractClientIp(req));
      res.setHeader('X-RateLimit-Limit', String(decision.limit));
      res.setHeader('X-RateLimit-Remaining', String(decision.remaining));

      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message: `Rate limit exceeded. Retry after ${decision.retryAfterSeconds}s.`,
          retryAfterSeconds: decision.retryAfterSeconds,
        });
        return;
      }

      next();
    };
  }

  function reset(): void {
    buckets.clear();
  }

  return {
    consume,
    middleware,
    reset,
  };
}
