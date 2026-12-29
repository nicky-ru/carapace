import { PublicKey } from '@solana/web3.js';
import { z } from 'zod';
import type { IssuerMembershipCheck } from './instrument-eligibility.js';
import {
  OFFLINE_RWA_SEED_MINTS,
  resolveRegulatedIssuer,
  underlyingTickerFromXstockSymbol,
  verifyIssuerRoles,
} from './rwa-registry.js';
import {
  type SolanaRpcOptions,
  callRpcWithFallback,
  parseMintAccountRaw,
} from './solana-rpc.js';

import { XSTOCKS_PUBLIC_API_BASE_URL } from './xstock-equity.js';

const XSTOCK_METADATA_URI_PATTERN =
  /^https:\/\/xstocks-metadata\.backed\.fi\/tokens\/Solana\/([A-Za-z0-9.-]+x)\/metadata\.json$/;

const row = z.object({
  symbol: z.string().regex(/^[A-Za-z0-9.-]+x$/i),
  solanaMint: z.string().optional(),
  deployments: z
    .array(
      z.object({
        network: z.string().optional(),
        chain: z.string().optional(),
        address: z.string().optional(),
        contractAddress: z.string().optional(),
      }),
    )
    .optional(),
  platforms: z.object({ solana: z.string().optional() }).optional(),
});
function address(item: z.infer<typeof row>) {
  const matches =
    item.deployments?.filter(
      (d) => (d.network ?? d.chain)?.toLowerCase() === 'solana',
    ) ?? [];
  const keys = new Set(
    [
      item.solanaMint,
      item.platforms?.solana,
      ...matches.map((d) => d.address ?? d.contractAddress),
    ].filter(Boolean),
  );
  return keys.size === 1 ? [...keys][0] : undefined;
}
type AssetDetailResult =
  | { readonly status: 'OK'; readonly detail: z.infer<typeof row> }
  | { readonly status: 'NOT_FOUND' }
  | { readonly status: 'MALFORMED' }
  | { readonly status: 'UNAVAILABLE' };

function isNonSolanaOnlyAsset(item: z.infer<typeof row>): boolean {
  return Boolean(
    item.deployments?.length &&
      !item.solanaMint &&
      !item.platforms?.solana &&
      item.deployments.every((d) => {
        const network = d.network ?? d.chain;
        return network && network.toLowerCase() !== 'solana';
      }),
  );
}

async function fetchAssetDetail(
  symbol: string,
  signal: AbortSignal,
): Promise<AssetDetailResult> {
  if (signal.aborted) return { status: 'UNAVAILABLE' };
  try {
    const response = await fetch(
      `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(symbol)}`,
      { signal, redirect: 'error' },
    );
    if (response.status === 404) return { status: 'NOT_FOUND' };
    if (!response.ok) return { status: 'UNAVAILABLE' };
    const data: unknown = await response.json();
    const record =
      typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
    const detail = row.safeParse(
      record ? { ...record, symbol: record.symbol } : data,
    ).data;
    if (!detail || detail.symbol !== symbol) {
      return { status: 'MALFORMED' };
    }
    return { status: 'OK', detail };
  } catch {
    return { status: 'UNAVAILABLE' };
  }
}

async function resolveRow(raw: unknown, signal: AbortSignal) {
  const item = row.safeParse(raw).data;
  if (
    !item ||
    address(item) ||
    item.deployments?.length ||
    item.solanaMint ||
    item.platforms?.solana
  )
    return item;
  const result = await fetchAssetDetail(item.symbol, signal);
  if (result.status === 'OK') return result.detail;
  if (result.status === 'UNAVAILABLE') return null;
  return undefined;
}
async function* resolvedRows(rows: unknown[]) {
  const signal = AbortSignal.timeout(3200);
  for (let i = 0; i < rows.length; i += 4) {
    yield* await Promise.all(
      rows.slice(i, i + 4).map((raw) => resolveRow(raw, signal)),
    );
  }
}
// Only records created at the issuer boundary can grant membership.
const authenticated = new WeakSet<object>();
function trusted(
  mints: Map<
    string,
    { mint: string; symbol: string; underlyingTicker: string }
  >,
) {
  for (const entry of mints.values()) authenticated.add(Object.freeze(entry));
  return mints;
}
// Metadata supplies a lookup hint only. Never fetch the token-provided URL.
export async function lookupStock(
  mint: string,
  uri: string | null,
  timeoutMs: number,
) {
  const symbol = uri?.match(XSTOCK_METADATA_URI_PATTERN)?.[1];
  const underlyingTicker = underlyingTickerFromXstockSymbol(symbol ?? null);
  if (!symbol || !underlyingTicker || !validKey(mint)) return undefined;
  const detail = await resolveRow({ symbol }, AbortSignal.timeout(timeoutMs));
  if (!detail) return null;
  if (address(detail) !== mint) return undefined;
  return { mint, symbol, underlyingTicker };
}
// Metadata supplies a lookup hint only. Never fetch the token-provided URL.
export async function lookupStockDetailed(
  mint: string,
  uri: string | null,
  timeoutMs = 4_500,
): Promise<IssuerMembershipCheck> {
  const symbol = uri?.match(XSTOCK_METADATA_URI_PATTERN)?.[1];
  const underlyingTicker = underlyingTickerFromXstockSymbol(symbol ?? null);
  if (!symbol || !underlyingTicker || !validKey(mint)) {
    return { status: 'UNLISTED' };
  }
  const result = await fetchAssetDetail(symbol, AbortSignal.timeout(timeoutMs));
  if (result.status === 'UNAVAILABLE' || result.status === 'MALFORMED') {
    return { status: 'UNAVAILABLE' };
  }
  if (result.status === 'NOT_FOUND') {
    return { status: 'UNLISTED' };
  }
  const expectedMint = address(result.detail);
  if (!expectedMint) {
    return isNonSolanaOnlyAsset(result.detail)
      ? { status: 'UNLISTED' }
      : { status: 'UNAVAILABLE' };
  }
  if (!validKey(expectedMint)) {
    return { status: 'UNAVAILABLE' };
  }
  if (expectedMint !== mint) {
    return { status: 'MINT_MISMATCH', symbol, expectedMint };
  }
  return {
    status: 'LISTED',
    entry: { mint, symbol, underlyingTicker },
    source: 'XSTOCKS_V2',
  };
}
const hostedDeadlineMs = 60000;
function rejectedRow(raw: unknown, reason: string, index: number) {
  const symbol = z.object({ symbol: z.string() }).safeParse(raw).data?.symbol;
  return { row: index + 1, symbol: symbol?.slice(0, 64) ?? null, reason };
}
function rejectionReason(
  item: z.infer<typeof row> | undefined,
  mint: string | undefined,
  ticker: string | null,
) {
  if (!item) return 'INVALID_RECORD_OR_DETAIL';
  if (!ticker) return 'UNSUPPORTED_SYMBOL';
  if (!mint) return 'MISSING_OR_CONFLICTING_SOLANA_ADDRESS';
  return 'INVALID_SOLANA_ADDRESS';
}
export async function discoverStocks(
  options: { catalogTimeoutMs?: number } = {},
) {
  const mints = new Map(
    Object.values(OFFLINE_RWA_SEED_MINTS).map(
      ({ mint, symbol, underlyingTicker }) => [
        mint,
        { mint, symbol, underlyingTicker },
      ],
    ),
  );
  const rejectedRows = [];
  let index = -1;
  let duplicates = 0;
  let listed = 0;
  const seen = new Set<string>();
  let excluded = 0;
  let detailUnavailable = 0;
  const started = performance.now();
  const { rows, diagnostics } = await catalogPages(
    options.catalogTimeoutMs ?? hostedDeadlineMs,
  );
  const catalogMs = performance.now() - started;
  for await (const item of resolvedRows(rows)) {
    index++;
    if (item === null) {
      detailUnavailable++;
      continue;
    }
    const mint = item && address(item);
    const ticker = underlyingTickerFromXstockSymbol(item?.symbol ?? null);
    if (
      item?.deployments?.length &&
      !item.solanaMint &&
      !item.platforms?.solana &&
      item.deployments.every((d) => {
        const network = d.network ?? d.chain;
        return network && network.toLowerCase() !== 'solana';
      })
    ) {
      excluded++;
      continue;
    }
    if (!item || !mint || !ticker || !validKey(mint)) {
      rejectedRows.push(
        rejectedRow(rows[index], rejectionReason(item, mint, ticker), index),
      );
      continue;
    }
    listed++;
    if (seen.has(mint)) {
      duplicates++;
      continue;
    }
    seen.add(mint);
    if (mints.has(mint)) continue;
    mints.set(mint, { mint, symbol: item.symbol, underlyingTicker: ticker });
  }
  const traversalComplete =
    diagnostics.failure === null && detailUnavailable === 0 && listed > 0;
  return {
    mints: trusted(mints),
    listed,
    duplicates,
    malformed: rejectedRows.length,
    rejectedRows,
    excluded,
    detailUnavailable,
    ...diagnostics,
    rows: rows.length,
    catalogMs,
    hostedDeadlineMs,
    withinHostedDeadline:
      diagnostics.failure === null && catalogMs <= hostedDeadlineMs,
    traversalComplete,
    partial: !traversalComplete || rejectedRows.length > 0,
  };
}
function validKey(key: string) {
  try {
    return new PublicKey(key).toBase58() === key;
  } catch {
    return false;
  }
}
function catalogKeys(body: unknown) {
  return body && typeof body === 'object' && !Array.isArray(body)
    ? Object.keys(body).slice(0, 16)
    : [];
}
function catalogPage(body: unknown) {
  const data = z.record(z.string(), z.unknown()).safeParse(body).data;
  const nested = z.record(z.string(), z.unknown()).safeParse(data?.data).data;
  const rows = [
    body,
    data?.nodes,
    nested?.nodes,
    data?.data,
    data?.assets,
    data?.items,
    data?.results,
    nested?.assets,
    nested?.items,
    nested?.results,
  ].find(Array.isArray);
  const metadata = z
    .object({
      next: z.unknown().optional(),
      hasMore: z.boolean().optional(),
      total: z.number().optional(),
      totalCount: z.number().int().nonnegative().nullish(),
      page: z
        .object({
          currentPage: z.number().int().nonnegative(),
          hasNextPage: z.boolean(),
        })
        .nullish(),
      pagination: z
        .object({
          next: z.unknown().optional(),
          hasMore: z.boolean().optional(),
          total: z.number().optional(),
        })
        .nullish(),
      links: z.object({ next: z.unknown().optional() }).nullish(),
    })
    .parse({ ...data, ...nested });
  return { rows, metadata };
}
type PageMetadata = ReturnType<typeof catalogPage>['metadata'];
function continuation(meta: PageMetadata, base: URL) {
  const next = meta.next ?? meta.pagination?.next ?? meta.links?.next;
  if (next) return typeof next === 'string' ? new URL(next, base) : null;
  if (!meta.page?.hasNextPage) return null;
  const page = new URL(base);
  page.searchParams.set('page', String(meta.page.currentPage + 1));
  return page;
}
function hasMore(meta: PageMetadata) {
  return Boolean(
    meta.hasMore ||
      meta.pagination?.hasMore ||
      meta.page?.hasNextPage ||
      meta.next ||
      meta.pagination?.next ||
      meta.links?.next,
  );
}
function sameCatalog(page: URL, base: URL) {
  return (
    page.origin === base.origin &&
    page.pathname === base.pathname &&
    !page.username &&
    !page.password
  );
}
function catalogFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return 'TIMEOUT';
  if (error instanceof SyntaxError) return 'INVALID_JSON';
  return error instanceof z.ZodError ? 'UNSUPPORTED_SHAPE' : 'NETWORK_ERROR';
}
async function catalogPages(timeoutMs: number) {
  const base = new URL(XSTOCKS_PUBLIC_API_BASE_URL);
  let page = base;
  const seen = new Set<string>();
  const rows: unknown[] = [];
  const signal = AbortSignal.timeout(timeoutMs);
  const diagnostics: {
    currentPage: number | null;
    total: number | null;
    pages: number;
    httpStatus: number | null;
    failure: string | null;
    keys: string[];
  } = {
    currentPage: null,
    total: null,
    pages: 0,
    httpStatus: null,
    failure: null,
    keys: [],
  };
  const finish = (failure: string | null) => ({
    rows,
    diagnostics: { ...diagnostics, failure },
  });
  try {
    while (!seen.has(page.href) && seen.size < 50) {
      seen.add(page.href);
      diagnostics.httpStatus = null;
      const response = await fetch(page.href, { signal, redirect: 'manual' });
      diagnostics.httpStatus = response.status;
      if (!response.ok) return finish('HTTP_ERROR');
      const body: unknown = await response.json();
      diagnostics.keys = catalogKeys(body);
      const { rows: items, metadata } = catalogPage(body);
      if (!items) return finish('UNSUPPORTED_SHAPE');
      if (metadata.page || diagnostics.currentPage !== null) {
        diagnostics.currentPage = metadata.page?.currentPage ?? null;
        if (diagnostics.currentPage !== diagnostics.pages)
          return finish('PAGE_MISMATCH');
      }
      diagnostics.pages++;
      rows.push(...items);
      diagnostics.total =
        metadata.totalCount ??
        metadata.pagination?.total ??
        metadata.total ??
        diagnostics.total;
      const next = continuation(metadata, base);
      if (!next) {
        if (hasMore(metadata) || (diagnostics.total ?? 0) > rows.length)
          return finish('INCOMPLETE_PAGINATION');
        return finish(rows.length ? null : 'EMPTY_CATALOG');
      }
      page = next;
      if (!sameCatalog(page, base)) return finish('INVALID_NEXT_URL');
    }
    return finish('PAGINATION_LIMIT');
  } catch (e) {
    return finish(catalogFailure(e, signal));
  }
}
const batch = z.object({
  result: z.object({
    context: z.object({ slot: z.number() }),
    value: z.array(z.unknown()),
  }),
});
export async function inventory(
  recordsByMint: ReadonlyMap<
    string,
    { mint: string; symbol: string; underlyingTicker: string }
  >,
  options: SolanaRpcOptions = {},
) {
  const members = new Set<string>();
  for (const [mint, record] of recordsByMint) {
    if (
      authenticated.has(record) &&
      record.mint === mint &&
      validKey(mint) &&
      underlyingTickerFromXstockSymbol(record.symbol) ===
        record.underlyingTicker
    )
      members.add(mint);
  }
  const addresses = [...members].sort();
  const records = [];
  const latencies: number[] = [];
  let attempts = 0;
  for (let i = 0; i < addresses.length; i += 100) {
    const group = addresses.slice(i, i + 100);
    const start = performance.now();
    const raw = await callRpcWithFallback(
      'getMultipleAccounts',
      [group, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      options,
      async () => {
        attempts++;
      },
    );
    latencies.push(performance.now() - start);
    const result = batch.safeParse(raw).data?.result;
    for (const [index, mint] of group.entries()) {
      const value =
        result?.value.length === group.length ? result.value[index] : undefined;
      const account = parseMintAccountRaw(mint, {
        result: { context: result?.context, value },
      });
      const issuer = resolveRegulatedIssuer(mint, members);
      const reason =
        value == null || account.degraded
          ? 'UNAVAILABLE'
          : !account.isMint
            ? 'INVALID_MINT'
            : issuer?.kind === 'XSTOCK' && verifyIssuerRoles(issuer, account)
              ? 'VERIFIED'
              : 'ROLE_MISMATCH';
      records.push({ mint, slot: account.slot, reason });
    }
  }
  for (const mint of recordsByMint.keys())
    if (!members.has(mint))
      records.push({ mint, reason: 'INVALID_RECORD', slot: null });
  const verified = records.filter((r) => r.reason === 'VERIFIED').length;
  const unavailable = records.filter((r) => r.reason === 'UNAVAILABLE').length;
  return {
    discovered: records.length,
    verified,
    unavailable,
    rejected: records.length - verified - unavailable,
    records,
    latencies,
    attempts,
  };
}
