#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const REPLAY_DIR = path.join(ROOT_DIR, 'fixtures', 'replay');

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const GECKOTERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';
const JUPITER_ORDER_URL = 'https://api.jup.ag/swap/v2/order';
const PYTH_HERMES_BASE = 'https://hermes.pyth.network/v2';

const PRESET_TARGETS = [
  {
    fixtureId: 'jup-usdc-safe',
    file: 'jup-usdc-safe.json',
    label: 'Safe Blue-Chip (JUP)',
    category: 'SAFE',
    symbol: 'JUP',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    inputMint: USDC_MINT,
    defaultAmountAtomic: '100000000',
    pythQuery: null,
  },
  {
    fixtureId: 'token2022-trap',
    file: 'token2022-trap.json',
    label: 'Token-2022 Transfer Fee Trap (BERN)',
    category: 'TRAP',
    symbol: 'BERN',
    mint: 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo',
    inputMint: USDC_MINT,
    defaultAmountAtomic: '100000000',
    pythQuery: null,
  },
  {
    fixtureId: 'wash-pool-trap',
    file: 'wash-pool-trap.json',
    label: 'Wash-Pool / Low-Depth Trap (ORDILINK)',
    category: 'TRAP',
    symbol: 'ORDILINK',
    mint: '5yRkPBvmENw8xZ8ckW2PhTsc4i9PDq1Qn9cwMJksETCH',
    inputMint: USDC_MINT,
    defaultAmountAtomic: '100000000',
    pythQuery: null,
  },
  {
    fixtureId: 'nvdax-xstock',
    file: 'nvdax-xstock.json',
    label: 'Solana xStock (NVDAx)',
    category: 'XSTOCK',
    symbol: 'NVDAx',
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    inputMint: USDC_MINT,
    defaultAmountAtomic: '100000000',
    pythQuery: 'NVDA',
  },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, options = {}, { retryOn429 = 0 } = {}) {
  for (let attempt = 0; attempt <= retryOn429; attempt++) {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { rawText: text };
    }
    if (response.status === 429 && attempt < retryOn429) {
      const retryAfterSec = Number(response.headers.get('retry-after'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? retryAfterSec * 1000
          : (attempt + 1) * 12_000;
      console.log(
        `  HTTP 429 from ${new URL(url).hostname}; backing off ${waitMs}ms...`,
      );
      await sleep(waitMs);
      continue;
    }
    if (!response.ok) {
      return {
        httpStatus: response.status,
        error: body,
      };
    }
    return body;
  }
  return { error: 'EXHAUSTED_RETRIES' };
}

async function solanaRpc(method, params, retryOn429 = 0) {
  return fetchJson(
    SOLANA_RPC_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
    },
    { retryOn429 },
  );
}

async function capturePythLatest(query) {
  const feeds = await fetchJson(
    `${PYTH_HERMES_BASE}/price_feeds?query=${encodeURIComponent(query)}&asset_type=equity`,
  );
  if (!Array.isArray(feeds) || feeds.length === 0) {
    return null;
  }
  const preferred =
    feeds.find(
      (item) =>
        item?.attributes?.symbol === `Equity.US.${query.toUpperCase()}/USD`,
    ) ?? feeds[0];
  const feedId = preferred?.id;
  if (!feedId) return null;

  const headers = process.env.PYTH_API_KEY
    ? { Authorization: `Bearer ${process.env.PYTH_API_KEY}` }
    : {};
  const latest = await fetchJson(
    `${PYTH_HERMES_BASE}/updates/price/latest?ids[]=${encodeURIComponent(feedId)}&parsed=true`,
    { headers },
  );
  return {
    feed: preferred,
    latest,
  };
}

async function captureTarget(target) {
  console.log(`Capturing ${target.fixtureId} (${target.mint})...`);

  const coingeckoToken = await fetchJson(
    `${GECKOTERMINAL_BASE}/networks/solana/tokens/${target.mint}?include=top_pools`,
    {},
    { retryOn429: 4 },
  );
  await sleep(2500);

  const coingeckoInfo = await fetchJson(
    `${GECKOTERMINAL_BASE}/networks/solana/tokens/${target.mint}/info`,
    {},
    { retryOn429: 4 },
  );
  await sleep(2500);

  const coingeckoPools = await fetchJson(
    `${GECKOTERMINAL_BASE}/networks/solana/tokens/${target.mint}/pools`,
    {},
    { retryOn429: 4 },
  );
  await sleep(2500);

  const solanaMintAccount = await solanaRpc('getAccountInfo', [
    target.mint,
    { encoding: 'jsonParsed', commitment: 'confirmed' },
  ]);
  await sleep(500);

  const solanaLargestAccounts = await solanaRpc('getTokenLargestAccounts', [
    target.mint,
    { commitment: 'confirmed' },
  ]);
  await sleep(500);

  const jupiterEntryOrder = await fetchJson(
    `${JUPITER_ORDER_URL}?inputMint=${target.inputMint}&outputMint=${target.mint}&amount=${target.defaultAmountAtomic}`,
    {},
    { retryOn429: 2 },
  );
  await sleep(2300);

  const entryOutAmount =
    jupiterEntryOrder &&
    typeof jupiterEntryOrder === 'object' &&
    typeof jupiterEntryOrder.outAmount === 'string' &&
    /^[1-9][0-9]*$/.test(jupiterEntryOrder.outAmount)
      ? jupiterEntryOrder.outAmount
      : null;

  const jupiterExitOrder = entryOutAmount
    ? await fetchJson(
        `${JUPITER_ORDER_URL}?inputMint=${target.mint}&outputMint=${target.inputMint}&amount=${entryOutAmount}`,
        {},
        { retryOn429: 2 },
      )
    : { error: 'NO_ENTRY_OUT_AMOUNT' };
  await sleep(2300);

  const pythEquityLatest = target.pythQuery
    ? await capturePythLatest(target.pythQuery)
    : null;

  const capturedAt = new Date().toISOString();
  const snapshot = {
    fixtureId: target.fixtureId,
    label: target.label,
    category: target.category,
    capturedAt,
    mint: target.mint,
    inputMint: target.inputMint,
    defaultAmountAtomic: target.defaultAmountAtomic,
    sources: {
      coingeckoToken,
      coingeckoInfo,
      coingeckoPools,
      solanaMintAccount,
      solanaLargestAccounts,
      jupiterEntryOrder,
      jupiterExitOrder,
      pythEquityLatest,
    },
  };

  const outPath = path.join(REPLAY_DIR, target.file);
  writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  return {
    ...target,
    capturedAt,
    outPath,
  };
}

async function main() {
  mkdirSync(REPLAY_DIR, { recursive: true });
  const captured = [];

  for (const target of PRESET_TARGETS) {
    captured.push(await captureTarget(target));
  }

  const fixturePaths = captured.map((item) => item.outPath);
  execFileSync(
    'pnpm',
    ['exec', 'biome', 'format', '--write', ...fixturePaths],
    {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    },
  );

  const manifestEntries = captured.map((item) => {
    const bytes = readFileSync(item.outPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return {
      fixtureId: item.fixtureId,
      file: item.file,
      category: item.category,
      mint: item.mint,
      symbol: item.symbol,
      label: item.label,
      capturedAt: item.capturedAt,
      sha256,
    };
  });

  const manifestPath = path.join(REPLAY_DIR, 'manifest.json');
  const manifest = {
    schemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    fixtures: manifestEntries,
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  execFileSync('pnpm', ['exec', 'biome', 'format', '--write', manifestPath], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });

  console.log(`Captured ${manifestEntries.length} fixtures into ${REPLAY_DIR}`);
  for (const entry of manifestEntries) {
    console.log(` - ${entry.file}: sha256=${entry.sha256}`);
  }
}

await main();
