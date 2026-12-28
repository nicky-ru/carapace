import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import {
  OFFLINE_RWA_SEED_MINTS,
  discoverStocks,
  inventory,
} from '../packages/solana-intel/dist/index.js';
if (!process.argv.includes('--live'))
  throw Error('Pass --live to query public Solana mainnet');
const rpcUrl = 'https://api.mainnet-beta.solana.com';
const { mints, ...catalog } = await discoverStocks({
  catalogTimeoutMs: 60_000,
});
const samples = [];
const batches = [];
const latencies = [];
const targetSamples = process.argv.includes('--once') ? 1 : 20;
const refreshResults = [];
// Leave room under the public RPC per-method limit of 40 calls per 10 seconds.
const pauseMs = mints.size > 2000 ? 10500 : mints.size > 1000 ? 5500 : 2000;
let attempts = 0;
let last;
for (let i = 0; i < targetSamples; i++) {
  if (i) await wait(pauseMs);
  const start = performance.now();
  last = await inventory(mints, { rpcUrl });
  const elapsedMs = performance.now() - start;
  const { verified, rejected, unavailable } = last;
  refreshResults.push({ verified, rejected, unavailable, elapsedMs });
  attempts += last.attempts;
  latencies.push(...last.latencies);
  if (last.unavailable === last.discovered) break;
  if (last.unavailable) continue;
  samples.push(elapsedMs);
  batches.push(...last.latencies);
}
function latency(values) {
  values.sort((a, b) => a - b);
  const at = (p) => values[Math.ceil(values.length * p) - 1] ?? null;
  return { samples: values.length, p50Ms: at(0.5), p95Ms: at(0.95) };
}
const projections = [100, 300, 500].map((assets) => ({
  assets,
  calls: assets / 100,
  monthly15m: (assets / 100) * 2880,
  monthly5m: (assets / 100) * 8640,
  incrementalUsd: 0,
}));
const records = last.records.map((record) => ({
  ...record,
  symbol: mints.get(record.mint)?.symbol ?? null,
  pinned: Object.hasOwn(OFFLINE_RWA_SEED_MINTS, record.mint),
}));
const verifiedBeyondSeeds = records.filter(
  (r) => !r.pinned && r.reason === 'VERIFIED',
).length;
const report = {
  at: new Date().toISOString(),
  rpcUrl,
  source: 'xStocks v2 and reviewed seeds',
  catalog,
  refreshResults,
  refresh: samples.length === 1 ? { samples: 1 } : latency(samples),
  batch: latency(batches),
  projections,
  ...last,
  attempts,
  latencies,
  records,
  verifiedBeyondSeeds,
};
const json = JSON.stringify(report, null, 2);
console.log(
  process.argv.includes('--summary')
    ? JSON.stringify(
        { ...report, records: undefined, latencies: undefined },
        null,
        2,
      )
    : json,
);
await writeFile('registry-report.json', json);
await writeFile(
  'registry-report.md',
  `# Solana issuer inventory

${last.verified} verified, ${last.rejected} rejected, ${last.unavailable} unavailable of ${last.discovered} discovered. ${verifiedBeyondSeeds} verified beyond seeds. Catalog partial = ${catalog.partial}.

## Measurements and records

~~~json
${json}
~~~
`,
);
if (
  !catalog.traversalComplete ||
  !catalog.withinHostedDeadline ||
  samples.length < targetSamples ||
  !verifiedBeyondSeeds
)
  process.exitCode = 1;
