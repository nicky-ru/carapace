import { PublicKey } from '@solana/web3.js';
import { z } from 'zod';
import {
  OFFLINE_RWA_SEED_MINTS,
  underlyingTickerFromXstockSymbol,
} from './rwa-registry.js';

import { XSTOCKS_PUBLIC_API_BASE_URL } from './xstock-equity.js';
const row = z.object({
  symbol: z.string().regex(/^[A-Za-z0-9.-]+x$/i),
  solanaMint: z.string().optional(),
  platforms: z.object({ solana: z.string().optional() }).optional(),
});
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
  try {
    const { rows, incomplete } = await catalogPages();
    for (const raw of rows) {
      const item = row.safeParse(raw).data;
      const mint = item?.solanaMint ?? item?.platforms?.solana;
      const ticker = underlyingTickerFromXstockSymbol(item?.symbol ?? null);
      if (!item || !mint || !ticker || !validKey(mint)) {
        malformed++;
        continue;
      }
      listed++;
      if (mints.has(mint)) {
        duplicates++;
        continue;
      }
      mints.set(mint, { mint, symbol: item.symbol, underlyingTicker: ticker });
    }
    return {
      mints,
      listed,
      duplicates,
      malformed,
      partial: !listed || !!malformed || incomplete,
    };
  } catch {
    return { mints, listed, duplicates, malformed, partial: true };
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
