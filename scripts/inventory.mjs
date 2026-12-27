import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import {
  discoverStocks,
  inventory,
} from '../packages/solana-intel/dist/index.js';
if (!process.argv.includes('--live'))
  throw Error('Pass --live to query public Solana mainnet');
const rpcUrl = 'https://api.mainnet-beta.solana.com';
const { mints, ...catalog } = await discoverStocks();
const samples = [];
const batches = [];
let attempts = 0;
let last;
for (let i = 0; i < 20; i++) {
  if (i) await wait(2000);
  const start = performance.now();
  last = await inventory(mints, { rpcUrl });
  attempts += last.attempts;
  if (last.unavailable === last.discovered) break;
  if (last.unavailable) continue;
  samples.push(performance.now() - start);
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
const report = {
  at: new Date().toISOString(),
  rpcUrl,
  source: 'xStocks v2 and reviewed seeds',
  catalog,
  attempts,
  refresh: latency(samples),
  batch: latency(batches),
  projections,
  ...last,
};
const json = JSON.stringify(report, null, 2);
console.log(json);
await writeFile('registry-report.json', json);
await writeFile(
  'registry-report.md',
  `# Solana issuer inventory

${last.verified} verified, ${last.rejected} rejected, ${last.unavailable} unavailable of ${last.discovered} discovered. Catalog partial = ${catalog.partial}.

## Measurements and records

~~~json
${json}
~~~
`,
);
if (catalog.partial || samples.length < 20) process.exitCode = 1;
