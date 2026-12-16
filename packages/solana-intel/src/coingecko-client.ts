import { SwrCache, type TokenMetadataInput } from '@carapace/agent-core';
import { z } from 'zod';
import {
  formatFixed1e8,
  parseDecimalToFixed1e8,
  percentStringToBps,
} from './bigint-math.js';
import {
  OFFLINE_RWA_SEED_MINTS,
  XSTOCKS_ISSUER_ID,
  underlyingTickerFromXstockSymbol,
} from './rwa-registry.js';

export type CoinGeckoMode = 'auto' | 'analyst' | 'demo' | 'replay';
export type CoinGeckoTier =
  | 'ANALYST'
  | 'DEMO'
  | 'GECKOTERMINAL'
  | 'UNAVAILABLE';
export type CoinGeckoAttribution =
  | 'Data provided by CoinGecko'
  | 'On-chain data provided by GeckoTerminal';

export interface CoinGeckoRawBundle {
  readonly mint: string;
  readonly token: unknown;
  readonly info: unknown;
  readonly pools: unknown;
  readonly rwasList?: unknown;
}

export interface ParsedCoinGeckoTelemetry {
  readonly mint: string;
  readonly symbol: string | null;
  readonly name: string | null;
  readonly priceUsd: string | null;
  readonly priceUsd1e8: bigint | null;
  readonly liquidityUsd: string | null;
  readonly liquidityUsd1e8: bigint | null;
  readonly volume24hUsd: string | null;
  readonly volume24h1e8: bigint | null;
  readonly fdvUsd: string | null;
  readonly fdvUsd1e8: bigint | null;
  readonly gtScore: number | null;
  readonly gtVerified: boolean;
  readonly poolAgeHours: number | null;
  readonly poolCount: number;
  readonly primaryPoolAddress: string | null;
  readonly knownPoolAddresses: readonly string[];
  readonly txns24h: number | null;
  readonly uniqueTraders24h: number | null;
  readonly top10FallbackBps: number | null;
  readonly mintAuthorityHint: boolean | null;
  readonly freezeAuthorityHint: boolean | null;
  readonly categories: readonly string[];
  readonly isRwaCatalogMatch: boolean;
  readonly rawMetadata: TokenMetadataInput;
  readonly attribution: CoinGeckoAttribution;
  readonly sourceUrl: string;
  readonly coingeckoCoinUrl: string | null;
  readonly notFound: boolean;
  readonly degraded: boolean;
  readonly tierUsed: CoinGeckoTier;
}

export interface CoinGeckoClientOptions {
  readonly mode?: CoinGeckoMode | undefined;
  readonly proApiKey?: string | undefined;
  readonly demoApiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly infoCache?: SwrCache<unknown> | undefined;
  readonly rwaCache?: SwrCache<unknown> | undefined;
  readonly multiCache?: SwrCache<Record<string, MultiTokenSummary>> | undefined;
}

export interface MultiTokenSummary {
  readonly mint: string;
  readonly symbol: string | null;
  readonly priceUsd: string | null;
  readonly liquidityUsd: string | null;
}

export interface ParseCoinGeckoBundleOptions {
  readonly tierUsed?: CoinGeckoTier | undefined;
  readonly nowMs?: number | undefined;
  readonly notFound?: boolean | undefined;
  readonly degraded?: boolean | undefined;
}

const DEFAULT_TIMEOUT_MS = 4_500;
const INFO_TTL_MS = 600_000;
export const COINGECKO_INFO_TTL_MS = INFO_TTL_MS;
const INFO_SWR_MS = 300_000;
const RWA_TTL_MS = 21_600_000;
const RWA_SWR_MS = 3_600_000;
const ISSUER_TTL_MS = 21_600_000;
const ISSUER_SWR_MS = 64_800_000;
const COINGECKO_PRO_API_ROOT = 'https://pro-api.coingecko.com/api/v3';
const COINGECKO_DEMO_API_ROOT = 'https://api.coingecko.com/api/v3';
const MULTI_TTL_MS = 60_000;
const MULTI_SWR_MS = 60_000;

const stringOrNumber = z.union([z.string(), z.number()]).nullable().optional();

const poolAttributesSchema = z
  .object({
    name: z.string().nullable().optional(),
    address: z.string().nullable().optional(),
    pool_created_at: z.string().nullable().optional(),
    reserve_in_usd: stringOrNumber,
    volume_usd: z
      .object({
        h24: stringOrNumber,
      })
      .passthrough()
      .nullable()
      .optional(),
    transactions: z
      .object({
        h24: z
          .object({
            buys: z.number().nullable().optional(),
            sells: z.number().nullable().optional(),
            buyers: z.number().nullable().optional(),
            sellers: z.number().nullable().optional(),
            unique_traders: z.number().nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const poolEntrySchema = z
  .object({
    id: z.string().optional(),
    type: z.string().optional(),
    attributes: poolAttributesSchema.optional(),
  })
  .passthrough();

const tokenResponseSchema = z
  .object({
    data: z
      .object({
        attributes: z
          .object({
            address: z.string().nullable().optional(),
            name: z.string().nullable().optional(),
            symbol: z.string().nullable().optional(),
            coingecko_coin_id: z.string().nullable().optional(),
            price_usd: stringOrNumber,
            fdv_usd: stringOrNumber,
            total_reserve_in_usd: stringOrNumber,
            volume_usd: z
              .object({
                h24: stringOrNumber,
              })
              .passthrough()
              .nullable()
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    included: z.array(poolEntrySchema).optional(),
  })
  .passthrough();

const infoResponseSchema = z
  .object({
    data: z
      .object({
        attributes: z
          .object({
            name: z.string().nullable().optional(),
            symbol: z.string().nullable().optional(),
            gt_score: z.number().nullable().optional(),
            gt_verified: z.boolean().nullable().optional(),
            mint_authority: z
              .union([z.string(), z.boolean()])
              .nullable()
              .optional(),
            freeze_authority: z
              .union([z.string(), z.boolean()])
              .nullable()
              .optional(),
            holders: z
              .object({
                distribution_percentage: z
                  .object({
                    top_10: stringOrNumber,
                  })
                  .passthrough()
                  .nullable()
                  .optional(),
              })
              .passthrough()
              .nullable()
              .optional(),
            description: z.string().nullable().optional(),
            websites: z.array(z.string()).nullable().optional(),
            discord_url: z.string().nullable().optional(),
            telegram_handle: z.string().nullable().optional(),
            twitter_handle: z.string().nullable().optional(),
            categories: z.array(z.string()).nullable().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const poolsResponseSchema = z
  .object({
    data: z.array(poolEntrySchema).optional(),
  })
  .passthrough();

type PoolEntry = z.infer<typeof poolEntrySchema>;
type TokenAttributes = NonNullable<
  NonNullable<z.infer<typeof tokenResponseSchema>['data']>['attributes']
>;
type InfoAttributes = NonNullable<
  NonNullable<z.infer<typeof infoResponseSchema>['data']>['attributes']
>;

const sharedInfoCache = new SwrCache<unknown>({ maxEntries: 512 });
const sharedRwaCache = new SwrCache<unknown>({ maxEntries: 8 });
const sharedIssuerCache = new SwrCache<ReadonlyMap<string, IssuerListedMint>>({
  maxEntries: 8,
});
const sharedMultiCache = new SwrCache<Record<string, MultiTokenSummary>>({
  maxEntries: 64,
});

function resolveTierOrder(
  mode: CoinGeckoMode,
  proApiKey: string,
  demoApiKey: string,
): readonly ('ANALYST' | 'DEMO' | 'GECKOTERMINAL')[] {
  if (mode === 'replay') return [];
  if (mode === 'demo') {
    return demoApiKey ? ['DEMO', 'GECKOTERMINAL'] : ['GECKOTERMINAL'];
  }
  const order: ('ANALYST' | 'DEMO' | 'GECKOTERMINAL')[] = [];
  if (proApiKey) order.push('ANALYST');
  if (demoApiKey) order.push('DEMO');
  order.push('GECKOTERMINAL');
  return order;
}

interface TierEndpointConfig {
  readonly tier: 'ANALYST' | 'DEMO' | 'GECKOTERMINAL';
  readonly onchainBaseUrl: string;
  readonly rwaUrl: string | null;
  readonly headers: Record<string, string>;
}

function getTierConfig(
  tier: 'ANALYST' | 'DEMO' | 'GECKOTERMINAL',
  proApiKey: string,
  demoApiKey: string,
): TierEndpointConfig {
  switch (tier) {
    case 'ANALYST':
      return {
        tier,
        onchainBaseUrl: 'https://pro-api.coingecko.com/api/v3/onchain',
        rwaUrl: 'https://pro-api.coingecko.com/api/v3/rwas/list',
        headers: {
          accept: 'application/json',
          'x-cg-pro-api-key': proApiKey,
        },
      };
    case 'DEMO':
      return {
        tier,
        onchainBaseUrl: 'https://api.coingecko.com/api/v3/onchain',
        rwaUrl: 'https://api.coingecko.com/api/v3/rwas/list',
        headers: {
          accept: 'application/json',
          'x-cg-demo-api-key': demoApiKey,
        },
      };
    case 'GECKOTERMINAL':
      return {
        tier,
        onchainBaseUrl: 'https://api.geckoterminal.com/api/v2',
        rwaUrl: null,
        headers: {
          accept: 'application/json',
        },
      };
  }
}

interface FetchJsonResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

async function fetchJsonSafe(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<FetchJsonResult> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

function parseAuthorityFlag(
  raw: string | boolean | null | undefined,
): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'yes' || normalized === 'true') return true;
  if (normalized === 'no' || normalized === 'false') return false;
  return normalized.length > 0 ? true : null;
}

function pickPrimaryPool(pools: readonly PoolEntry[]): PoolEntry | null {
  let bestActive: PoolEntry | null = null;
  let bestActiveReserve = -1n;
  let bestFallback: PoolEntry | null = null;
  let bestFallbackReserve = -1n;

  for (const pool of pools) {
    if (pool.type && pool.type !== 'pool') continue;
    const reserve =
      parseDecimalToFixed1e8(pool.attributes?.reserve_in_usd) ?? 0n;
    const vol = parseDecimalToFixed1e8(pool.attributes?.volume_usd?.h24) ?? 0n;

    if (
      vol > 0n &&
      reserve > 0n &&
      (bestActive === null || reserve > bestActiveReserve)
    ) {
      bestActive = pool;
      bestActiveReserve = reserve;
    }
    if (bestFallback === null || reserve > bestFallbackReserve) {
      bestFallback = pool;
      bestFallbackReserve = reserve;
    }
  }
  return bestActive ?? bestFallback;
}

function computePoolAgeHours(
  createdAt: string | null | undefined,
  nowMs: number,
): number | null {
  if (!createdAt) return null;
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return null;
  const diffHours = Math.max(0, (nowMs - createdMs) / 3_600_000);
  return Number(diffHours.toFixed(2));
}

function extractPoolTransactions(primaryPool: PoolEntry | null): {
  readonly txns24h: number | null;
  readonly uniqueTraders24h: number | null;
} {
  const h24 = primaryPool?.attributes?.transactions?.h24;
  if (!h24) return { txns24h: null, uniqueTraders24h: null };

  const buys =
    typeof h24.buys === 'number' && Number.isFinite(h24.buys) ? h24.buys : null;
  const sells =
    typeof h24.sells === 'number' && Number.isFinite(h24.sells)
      ? h24.sells
      : null;
  const txns24h =
    buys !== null || sells !== null ? (buys ?? 0) + (sells ?? 0) : null;

  if (
    typeof h24.unique_traders === 'number' &&
    Number.isFinite(h24.unique_traders) &&
    h24.unique_traders >= 0
  ) {
    return { txns24h, uniqueTraders24h: h24.unique_traders };
  }

  const buyers =
    typeof h24.buyers === 'number' && Number.isFinite(h24.buyers)
      ? h24.buyers
      : null;
  const sellers =
    typeof h24.sellers === 'number' && Number.isFinite(h24.sellers)
      ? h24.sellers
      : null;
  const uniqueTraders24h =
    buyers !== null || sellers !== null ? (buyers ?? 0) + (sellers ?? 0) : null;

  return { txns24h, uniqueTraders24h };
}

function checkRwaCatalogMatch(rwasList: unknown, mint: string): boolean {
  if (!rwasList || typeof rwasList !== 'object') return false;
  const items = Array.isArray(rwasList)
    ? rwasList
    : Array.isArray((rwasList as { data?: unknown }).data)
      ? ((rwasList as { data: unknown[] }).data ?? [])
      : [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const itemAddress =
      typeof record.address === 'string'
        ? record.address
        : typeof record.contract_address === 'string'
          ? record.contract_address
          : null;
    if (itemAddress === mint) return true;
  }
  return false;
}

function buildRawMetadata(
  symbol: string | null,
  name: string | null,
  poolName: string | null,
  gtVerified: boolean,
  infoAttrs: InfoAttributes | undefined,
): TokenMetadataInput {
  const socials: Record<string, string | null> = {};
  const handles: string[] = [];

  if (infoAttrs?.discord_url) socials.discord = infoAttrs.discord_url;
  if (infoAttrs?.telegram_handle) {
    socials.telegram = infoAttrs.telegram_handle;
    handles.push(infoAttrs.telegram_handle);
  }
  if (infoAttrs?.twitter_handle) {
    socials.twitter = infoAttrs.twitter_handle;
    handles.push(infoAttrs.twitter_handle);
  }

  return {
    symbol,
    name,
    poolName,
    gtVerified,
    description: infoAttrs?.description ?? null,
    websites: infoAttrs?.websites ?? [],
    socials,
    handles,
  };
}

function resolveAttribution(tierUsed: CoinGeckoTier): CoinGeckoAttribution {
  return tierUsed === 'ANALYST' || tierUsed === 'DEMO'
    ? 'Data provided by CoinGecko'
    : 'On-chain data provided by GeckoTerminal';
}

function hasErrorsArray(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const errors = (raw as { errors?: unknown }).errors;
  return Array.isArray(errors) && errors.length > 0;
}

function parseTokenAmounts(
  tokenAttrs: TokenAttributes | undefined,
  primaryPool: PoolEntry | null,
) {
  const priceUsd1e8 = parseDecimalToFixed1e8(tokenAttrs?.price_usd);
  const liquidityUsd1e8 =
    parseDecimalToFixed1e8(tokenAttrs?.total_reserve_in_usd) ??
    parseDecimalToFixed1e8(primaryPool?.attributes?.reserve_in_usd);
  const volume24h1e8 =
    parseDecimalToFixed1e8(tokenAttrs?.volume_usd?.h24) ??
    parseDecimalToFixed1e8(primaryPool?.attributes?.volume_usd?.h24);
  const fdvUsd1e8 = parseDecimalToFixed1e8(tokenAttrs?.fdv_usd);

  return {
    priceUsd1e8,
    priceUsd: priceUsd1e8 !== null ? formatFixed1e8(priceUsd1e8, 8) : null,
    liquidityUsd1e8,
    liquidityUsd:
      liquidityUsd1e8 !== null ? formatFixed1e8(liquidityUsd1e8, 2) : null,
    volume24h1e8,
    volume24hUsd:
      volume24h1e8 !== null ? formatFixed1e8(volume24h1e8, 2) : null,
    fdvUsd1e8,
    fdvUsd: fdvUsd1e8 !== null ? formatFixed1e8(fdvUsd1e8, 2) : null,
  };
}

export function parseCoinGeckoRawBundle(
  bundle: CoinGeckoRawBundle,
  options: ParseCoinGeckoBundleOptions = {},
): ParsedCoinGeckoTelemetry {
  const tierUsed = options.tierUsed ?? 'GECKOTERMINAL';
  const nowMs = options.nowMs ?? Date.now();
  const sourceUrl = `https://www.geckoterminal.com/solana/tokens/${bundle.mint}`;

  const tokenParsed = tokenResponseSchema.safeParse(bundle.token);
  const infoParsed = infoResponseSchema.safeParse(bundle.info);
  const poolsParsed = poolsResponseSchema.safeParse(bundle.pools);

  const tokenAttrs = tokenParsed.success
    ? tokenParsed.data.data?.attributes
    : undefined;
  const infoAttrs = infoParsed.success
    ? infoParsed.data.data?.attributes
    : undefined;

  const poolEntries: PoolEntry[] =
    poolsParsed.success &&
    poolsParsed.data.data &&
    poolsParsed.data.data.length > 0
      ? poolsParsed.data.data
      : tokenParsed.success && tokenParsed.data.included
        ? tokenParsed.data.included.filter((item) => item.type === 'pool')
        : [];

  const primaryPool = pickPrimaryPool(poolEntries);
  const knownPoolAddresses = [
    ...new Set(
      poolEntries
        .map((pool) => pool.attributes?.address?.trim() || null)
        .filter((addr): addr is string => addr !== null),
    ),
  ];
  const symbol =
    tokenAttrs?.symbol?.trim() || infoAttrs?.symbol?.trim() || null;
  const name = tokenAttrs?.name?.trim() || infoAttrs?.name?.trim() || null;
  const poolName = primaryPool?.attributes?.name?.trim() || null;
  const gtVerified = infoAttrs?.gt_verified === true;
  const gtScore =
    typeof infoAttrs?.gt_score === 'number' &&
    Number.isFinite(infoAttrs.gt_score)
      ? infoAttrs.gt_score
      : null;

  const rawTop10Bps = percentStringToBps(
    infoAttrs?.holders?.distribution_percentage?.top_10,
  );
  const top10FallbackBps =
    rawTop10Bps !== null ? Math.max(0, Math.min(10_000, rawTop10Bps)) : null;

  const amounts = parseTokenAmounts(tokenAttrs, primaryPool);
  const { txns24h, uniqueTraders24h } = extractPoolTransactions(primaryPool);
  const coinId = tokenAttrs?.coingecko_coin_id?.trim() || null;
  const notFound =
    options.notFound ??
    (!tokenAttrs && poolEntries.length === 0 && hasErrorsArray(bundle.token));

  return {
    mint: bundle.mint,
    symbol,
    name,
    ...amounts,
    gtScore,
    gtVerified,
    poolAgeHours: computePoolAgeHours(
      primaryPool?.attributes?.pool_created_at,
      nowMs,
    ),
    poolCount: poolEntries.length,
    primaryPoolAddress: primaryPool?.attributes?.address ?? null,
    knownPoolAddresses,
    txns24h,
    uniqueTraders24h,
    top10FallbackBps,
    mintAuthorityHint: parseAuthorityFlag(infoAttrs?.mint_authority),
    freezeAuthorityHint: parseAuthorityFlag(infoAttrs?.freeze_authority),
    categories: infoAttrs?.categories ?? [],
    isRwaCatalogMatch: checkRwaCatalogMatch(bundle.rwasList, bundle.mint),
    rawMetadata: buildRawMetadata(
      symbol,
      name,
      poolName,
      gtVerified,
      infoAttrs,
    ),
    attribution: resolveAttribution(tierUsed),
    sourceUrl,
    coingeckoCoinUrl: coinId
      ? `https://www.coingecko.com/en/coins/${encodeURIComponent(coinId)}`
      : null,
    notFound,
    degraded: options.degraded ?? false,
    tierUsed,
  };
}

async function fetchInfoCached(
  config: TierEndpointConfig,
  mint: string,
  timeoutMs: number,
  infoCache: SwrCache<unknown>,
): Promise<unknown> {
  const cacheKey = `cg:info:${config.tier}:${mint}`;
  try {
    const result = await infoCache.getOrLoad(
      cacheKey,
      async () => {
        const res = await fetchJsonSafe(
          `${config.onchainBaseUrl}/networks/solana/tokens/${mint}/info`,
          config.headers,
          timeoutMs,
        );
        if (!res.ok) {
          throw new Error(`CG_INFO_${res.status}`);
        }
        return res.body;
      },
      { ttlMs: INFO_TTL_MS, swrMs: INFO_SWR_MS },
    );
    return result.value;
  } catch {
    return null;
  }
}

async function fetchRwaListCached(
  config: TierEndpointConfig,
  timeoutMs: number,
  rwaCache: SwrCache<unknown>,
): Promise<unknown> {
  if (!config.rwaUrl) return null;
  const rwaUrl = config.rwaUrl;
  try {
    const result = await rwaCache.getOrLoad(
      `cg:rwas:${config.tier}`,
      async () => {
        const res = await fetchJsonSafe(rwaUrl, config.headers, timeoutMs);
        if (!res.ok) {
          throw new Error(`CG_RWA_${res.status}`);
        }
        return res.body;
      },
      { ttlMs: RWA_TTL_MS, swrMs: RWA_SWR_MS },
    );
    return result.value;
  } catch {
    return null;
  }
}

export async function fetchCoinGeckoTokenBundle(
  mint: string,
  options: CoinGeckoClientOptions = {},
): Promise<ParsedCoinGeckoTelemetry> {
  const mode = options.mode ?? 'auto';
  const proApiKey = options.proApiKey?.trim() ?? '';
  const demoApiKey = options.demoApiKey?.trim() ?? '';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const infoCache = options.infoCache ?? sharedInfoCache;
  const rwaCache = options.rwaCache ?? sharedRwaCache;

  const tiers = resolveTierOrder(mode, proApiKey, demoApiKey);

  for (const tier of tiers) {
    const config = getTierConfig(tier, proApiKey, demoApiKey);
    const tokenRes = await fetchJsonSafe(
      `${config.onchainBaseUrl}/networks/solana/tokens/${mint}?include=top_pools`,
      config.headers,
      timeoutMs,
    );

    if (tokenRes.status === 404) {
      return parseCoinGeckoRawBundle(
        { mint, token: tokenRes.body, info: null, pools: null },
        { tierUsed: tier, notFound: true, degraded: false },
      );
    }

    if (!tokenRes.ok || !tokenRes.body) {
      continue;
    }

    const [infoSettled, poolsSettled, rwasSettled] = await Promise.allSettled([
      fetchInfoCached(config, mint, timeoutMs, infoCache),
      fetchJsonSafe(
        `${config.onchainBaseUrl}/networks/solana/tokens/${mint}/pools`,
        config.headers,
        timeoutMs,
      ),
      fetchRwaListCached(config, timeoutMs, rwaCache),
    ]);

    const info = infoSettled.status === 'fulfilled' ? infoSettled.value : null;
    const pools =
      poolsSettled.status === 'fulfilled' && poolsSettled.value.ok
        ? poolsSettled.value.body
        : null;
    const rwasList =
      rwasSettled.status === 'fulfilled' ? rwasSettled.value : null;

    return parseCoinGeckoRawBundle(
      { mint, token: tokenRes.body, info, pools, rwasList },
      { tierUsed: tier, notFound: false, degraded: false },
    );
  }

  return parseCoinGeckoRawBundle(
    { mint, token: null, info: null, pools: null },
    {
      tierUsed: 'UNAVAILABLE',
      notFound: false,
      degraded: mode !== 'replay',
    },
  );
}

const multiResponseSchema = z
  .object({
    data: z
      .array(
        z
          .object({
            attributes: z
              .object({
                address: z.string().min(1),
                symbol: z.string().nullable().optional(),
                price_usd: stringOrNumber,
                total_reserve_in_usd: stringOrNumber,
              })
              .passthrough(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

export async function fetchCoinGeckoMultiTokens(
  mints: readonly string[],
  options: CoinGeckoClientOptions = {},
): Promise<{
  readonly items: Readonly<Record<string, MultiTokenSummary>>;
  readonly tierUsed: CoinGeckoTier;
  readonly attribution: CoinGeckoAttribution;
}> {
  if (mints.length === 0) {
    return {
      items: {},
      tierUsed: 'UNAVAILABLE',
      attribution: 'On-chain data provided by GeckoTerminal',
    };
  }

  const mode = options.mode ?? 'auto';
  const proApiKey = options.proApiKey?.trim() ?? '';
  const demoApiKey = options.demoApiKey?.trim() ?? '';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const multiCache = options.multiCache ?? sharedMultiCache;
  const tiers = resolveTierOrder(mode, proApiKey, demoApiKey);
  const joined = [...new Set(mints)].slice(0, 30).join(',');

  for (const tier of tiers) {
    const config = getTierConfig(tier, proApiKey, demoApiKey);
    const cacheKey = `cg:multi:${tier}:${joined}`;
    try {
      const result = await multiCache.getOrLoad(
        cacheKey,
        async () => {
          const res = await fetchJsonSafe(
            `${config.onchainBaseUrl}/networks/solana/tokens/multi/${encodeURIComponent(joined)}`,
            config.headers,
            timeoutMs,
          );
          if (!res.ok) throw new Error(`CG_MULTI_${res.status}`);
          const parsed = multiResponseSchema.safeParse(res.body);
          if (!parsed.success || !parsed.data.data) {
            throw new Error('CG_MULTI_INVALID');
          }
          const map: Record<string, MultiTokenSummary> = {};
          for (const entry of parsed.data.data) {
            const attrs = entry.attributes;
            const price1e8 = parseDecimalToFixed1e8(attrs.price_usd);
            const liq1e8 = parseDecimalToFixed1e8(attrs.total_reserve_in_usd);
            map[attrs.address] = {
              mint: attrs.address,
              symbol: attrs.symbol?.trim() || null,
              priceUsd: price1e8 !== null ? formatFixed1e8(price1e8, 8) : null,
              liquidityUsd: liq1e8 !== null ? formatFixed1e8(liq1e8, 2) : null,
            };
          }
          return map;
        },
        { ttlMs: MULTI_TTL_MS, swrMs: MULTI_SWR_MS },
      );
      return {
        items: result.value,
        tierUsed: tier,
        attribution: resolveAttribution(tier),
      };
    } catch {
      // Cascade to next tier
    }
  }

  return {
    items: {},
    tierUsed: 'UNAVAILABLE',
    attribution: 'On-chain data provided by GeckoTerminal',
  };
}

export interface IssuerListedMint {
  readonly mint: string;
  readonly symbol: string | null;
  readonly underlyingTicker: string | null;
}

export interface VerifiedRwaIssuerMints {
  readonly issuerId: string;
  readonly mints: ReadonlyMap<string, IssuerListedMint>;
  readonly source: 'COINGECKO' | 'OFFLINE_SEED';
}

interface VerifiedRwaIssuerOptions {
  readonly mode?: CoinGeckoMode | undefined;
  readonly proApiKey?: string | undefined;
  readonly demoApiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly cache?: SwrCache<ReadonlyMap<string, IssuerListedMint>> | undefined;
}

interface IssuerAttempt {
  readonly tier: 'ANALYST' | 'DEMO' | 'KEYLESS';
  readonly url: string;
  readonly headers: Record<string, string>;
}

interface IssuerAttemptFailure {
  readonly tier: IssuerAttempt['tier'];
  readonly status: number;
  readonly reason: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractIssuerTokenArray(body: unknown): readonly unknown[] | null {
  if (!isPlainObject(body)) return null;
  if (Array.isArray(body.tokens)) return body.tokens;
  if (isPlainObject(body.data) && Array.isArray(body.data.tokens)) {
    return body.data.tokens;
  }
  return null;
}

function extractSolanaMintFromToken(
  entry: unknown,
): { readonly mint: string; readonly symbol: string | null } | null {
  if (!isPlainObject(entry)) return null;
  const platforms = entry.platforms;
  if (!isPlainObject(platforms)) return null;

  let rawSolana: unknown = platforms.solana;
  if (typeof rawSolana !== 'string') {
    for (const [key, val] of Object.entries(platforms)) {
      if (key.toLowerCase() === 'solana') {
        rawSolana = val;
        break;
      }
    }
  }
  if (typeof rawSolana !== 'string') return null;
  const mint = rawSolana.trim();
  if (mint.length === 0) return null;

  const symbol =
    typeof entry.symbol === 'string' && entry.symbol.trim().length > 0
      ? entry.symbol.trim()
      : null;

  return { mint, symbol };
}

function seedIssuerMints(issuerId: string): Map<string, IssuerListedMint> {
  const map = new Map<string, IssuerListedMint>();
  if (issuerId !== XSTOCKS_ISSUER_ID) return map;
  for (const seed of Object.values(OFFLINE_RWA_SEED_MINTS)) {
    map.set(seed.mint, {
      mint: seed.mint,
      symbol: seed.symbol,
      underlyingTicker: seed.underlyingTicker,
    });
  }
  return map;
}

function parseIssuerSolanaMints(
  body: unknown,
  issuerId: string,
): {
  readonly mints: ReadonlyMap<string, IssuerListedMint>;
  readonly extractedCount: number;
} {
  const map = seedIssuerMints(issuerId);
  const rawTokens = extractIssuerTokenArray(body);
  if (!rawTokens) {
    return { mints: map, extractedCount: 0 };
  }

  let extractedCount = 0;
  for (const token of rawTokens) {
    const extracted = extractSolanaMintFromToken(token);
    if (!extracted) continue;
    extractedCount += 1;
    const seeded = map.get(extracted.mint);
    const symbol = extracted.symbol ?? seeded?.symbol ?? null;
    map.set(extracted.mint, {
      mint: extracted.mint,
      symbol,
      underlyingTicker:
        underlyingTickerFromXstockSymbol(symbol) ??
        seeded?.underlyingTicker ??
        null,
    });
  }
  return { mints: map, extractedCount };
}

function resolveIssuerAttempts(
  mode: CoinGeckoMode,
  proApiKey: string,
  demoApiKey: string,
  issuerId: string,
): readonly IssuerAttempt[] {
  if (mode === 'replay') return [];
  const encodedId = encodeURIComponent(issuerId);
  const attempts: IssuerAttempt[] = [];

  if (mode !== 'demo' && proApiKey.length > 0) {
    attempts.push({
      tier: 'ANALYST',
      url: `${COINGECKO_PRO_API_ROOT}/rwas/issuers/${encodedId}`,
      headers: {
        accept: 'application/json',
        'x-cg-pro-api-key': proApiKey,
      },
    });
  }

  if (demoApiKey.length > 0) {
    attempts.push({
      tier: 'DEMO',
      url: `${COINGECKO_DEMO_API_ROOT}/rwas/issuers/${encodedId}`,
      headers: {
        accept: 'application/json',
        'x-cg-demo-api-key': demoApiKey,
      },
    });
  }

  attempts.push({
    tier: 'KEYLESS',
    url: `${COINGECKO_DEMO_API_ROOT}/rwas/issuers/${encodedId}`,
    headers: { accept: 'application/json' },
  });

  return attempts;
}

async function fetchIssuerMintsFromAttempts(
  issuerId: string,
  mode: CoinGeckoMode,
  attempts: readonly IssuerAttempt[],
  timeoutMs: number,
): Promise<ReadonlyMap<string, IssuerListedMint>> {
  const failureSummaries: IssuerAttemptFailure[] = [];

  for (const attempt of attempts) {
    const res = await fetchJsonSafe(attempt.url, attempt.headers, timeoutMs);
    if (!res.ok || !res.body) {
      failureSummaries.push({
        tier: attempt.tier,
        status: res.status,
        reason: res.status === 0 ? 'network_or_timeout' : 'http_error',
      });
      continue;
    }

    const parsed = parseIssuerSolanaMints(res.body, issuerId);
    if (parsed.extractedCount === 0) {
      failureSummaries.push({
        tier: attempt.tier,
        status: res.status,
        reason: 'zero_solana_mints_parsed',
      });
      continue;
    }

    return parsed.mints;
  }

  console.warn(
    JSON.stringify({
      level: 'warn',
      event: 'coingecko_rwa_issuer_fallback',
      issuerId,
      mode,
      fallback: 'OFFLINE_SEED',
      attempts: failureSummaries,
    }),
  );
  throw new Error('CG_ISSUER_ALL_TIERS_FAILED');
}

export async function getVerifiedRwaIssuerMints(
  issuerId = XSTOCKS_ISSUER_ID,
  options: VerifiedRwaIssuerOptions = {},
): Promise<VerifiedRwaIssuerMints> {
  const mode = options.mode ?? 'auto';
  if (mode === 'replay') {
    return {
      issuerId,
      mints: seedIssuerMints(issuerId),
      source: 'OFFLINE_SEED',
    };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cache = options.cache ?? sharedIssuerCache;
  const proApiKey = options.proApiKey?.trim() ?? '';
  const demoApiKey = options.demoApiKey?.trim() ?? '';
  const attempts = resolveIssuerAttempts(mode, proApiKey, demoApiKey, issuerId);

  try {
    const result = await cache.getOrLoad(
      `cg:rwa-issuer:${issuerId}`,
      () => fetchIssuerMintsFromAttempts(issuerId, mode, attempts, timeoutMs),
      { ttlMs: ISSUER_TTL_MS, swrMs: ISSUER_SWR_MS },
    );
    return { issuerId, mints: result.value, source: 'COINGECKO' };
  } catch {
    return {
      issuerId,
      mints: seedIssuerMints(issuerId),
      source: 'OFFLINE_SEED',
    };
  }
}
