import { PublicKey } from '@solana/web3.js';
import { z } from 'zod';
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
  try {
    const response = await fetch(
      `${XSTOCKS_PUBLIC_API_BASE_URL}/${encodeURIComponent(item.symbol)}`,
      { signal, redirect: 'error' },
    );
    if (!response.ok) return;
    const data = await response.json();
    const detail = row.safeParse({
      ...data,
      symbol: data.symbol ?? item.symbol,
    }).data;
    return detail?.symbol === item.symbol ? detail : undefined;
  } catch {
    return;
  }
}
async function* resolvedRows(rows: unknown[]) {
  const signal = AbortSignal.timeout(3200);
  for (let i = 0; i < rows.length; i += 4) {
    if (signal.aborted) throw Error('incomplete discovery');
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
export async function discoverStocks() {
  const mints = new Map(
    Object.values(OFFLINE_RWA_SEED_MINTS).map(
      ({ mint, symbol, underlyingTicker }) => [
        mint,
        { mint, symbol, underlyingTicker },
      ],
    ),
  );
  let malformed = 0;
  let duplicates = 0;
  let listed = 0;
  const seen = new Set<string>();
  try {
    const { rows, incomplete } = await catalogPages();
    for await (const item of resolvedRows(rows)) {
      const mint = item && address(item);
      const ticker = underlyingTickerFromXstockSymbol(item?.symbol ?? null);
      if (!item || !mint || !ticker || !validKey(mint)) {
        malformed++;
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
    return {
      mints: trusted(mints),
      listed,
      duplicates,
      malformed,
      partial: !listed || !!malformed || incomplete,
    };
  } catch {
    return {
      mints: trusted(mints),
      listed,
      duplicates,
      malformed,
      partial: true,
    };
  }
}
function validKey(key: string) {
  try {
    return new PublicKey(key).toBase58() === key;
  } catch {
    return false;
  }
}
async function catalogPages() {
  const base = new URL(XSTOCKS_PUBLIC_API_BASE_URL);
  let page = base;
  const seen = new Set<string>();
  const rows: unknown[] = [];
  const signal = AbortSignal.timeout(4500);
  while (!seen.has(page.href)) {
    seen.add(page.href);
    const response = await fetch(page.href, { signal, redirect: 'error' });
    if (!response.ok) throw Error('catalog unavailable');
    const body = await response.json();
    rows.push(
      ...z
        .array(z.unknown())
        .parse(Array.isArray(body) ? body : (body.data ?? body.assets)),
    );
    const next = body.next ?? body.pagination?.next ?? body.links?.next;
    if (!next)
      return {
        rows,
        incomplete: Boolean(
          body.hasMore ||
            body.pagination?.hasMore ||
            body.pagination?.total > rows.length,
        ),
      };
    if (typeof next !== 'string') break;
    page = new URL(next, base);
    if (
      page.origin !== base.origin ||
      page.pathname !== base.pathname ||
      page.username ||
      page.password
    )
      break;
  }
  return { rows, incomplete: true };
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
