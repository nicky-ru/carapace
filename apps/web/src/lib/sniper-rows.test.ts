import { expect, it } from 'vitest';
import { inferSourceBadge } from './sniper-rows.js';

it.each([
  ['https://solscan.io/token', 'RPC ↗'],
  ['https://jup.ag', 'Jup ↗'],
  ['https://api.jup.ag/swap', 'Jup ↗'],
  ['https://pyth.network', 'Pyth ↗'],
  ['https://hermes.pyth.network', 'Pyth ↗'],
  ['https://pyth.dourolabs.app/hermes/v2/updates/price/latest', 'Pyth ↗'],
  ['https://xstocks.fi/assets/TSLAx', 'xStocks ↗'],
  ['https://api.xstocks.fi/api/v2/public/assets/TSLAx', 'xStocks ↗'],
  ['https://example.org/solscan.io', 'GT ↗'],
  ['https://jup.ag.example.org', 'GT ↗'],
  ['https://xstocks.fi.example.org', 'GT ↗'],
  ['http://pyth.network', 'GT ↗'],
  ['http://api.xstocks.fi', 'GT ↗'],
  ['invalid', 'GT ↗'],
])('classifies citation %s by HTTPS host', (url, expected) => {
  expect(inferSourceBadge(url, 'GT ↗')).toBe(expected);
});
