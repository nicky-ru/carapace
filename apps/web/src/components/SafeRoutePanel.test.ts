import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { USDC_INPUT_MINT } from '../lib/format.js';
import { IntermediateRent } from './SafeRoutePanel.js';

it('renders exact intermediate reserves with expandable mint and account details', () => {
  const address = 'C4PRXFV6Gf5mytVZb6RoeLsG8CjcFWzR2EJ3dvwPTUJH';
  const html = renderToStaticMarkup(
    createElement(IntermediateRent, {
      accounts: [{ address, mint: USDC_INPUT_MINT, rentLamports: '754475' }],
    }),
  );
  expect(html).toContain('0.000754475 SOL total');
  expect(html).toContain('USDC');
  expect(html).toContain(USDC_INPUT_MINT);
  expect(html).toContain(address);
  expect(
    renderToStaticMarkup(
      createElement(IntermediateRent, { accounts: undefined }),
    ),
  ).toBe('');
});
