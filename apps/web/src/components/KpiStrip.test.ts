import type { SolanaGuardResponse } from '@carapace/schemas';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getReplaySnapshotByMint } from '../lib/replay-data.js';
import {
  KpiStrip,
  formatXStockSpreadText,
  getReferenceSourceLabels,
} from './KpiStrip.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';

function buildXStockFixture(
  overrides: Partial<SolanaGuardResponse['telemetry']['xstockPeg']>,
): SolanaGuardResponse {
  const base = getReplaySnapshotByMint(NVDAX_MINT);
  if (!base) {
    throw new Error('Missing NVDAx replay fixture');
  }
  return {
    ...base,
    telemetry: {
      ...base.telemetry,
      xstockPeg: {
        ...base.telemetry.xstockPeg,
        ...overrides,
      },
    },
  };
}

describe('getReferenceSourceLabels', () => {
  it('returns explicit labels for known referenceSource values', () => {
    expect(getReferenceSourceLabels('DIA_LUMINA')).toEqual({
      short: 'DIA',
      link: 'DIA Lumina v2 ↗',
    });
    expect(getReferenceSourceLabels('XSTOCKS_ISSUER')).toEqual({
      short: 'xStocks',
      link: 'xStocks Issuer v2 ↗',
    });
  });

  it('infers DIA label only from strict HTTPS api.diadata.org URLs when referenceSource is null', () => {
    expect(
      getReferenceSourceLabels(
        null,
        'https://api.diadata.org/v2/quotation/stocks/NVDA',
      ),
    ).toEqual({
      short: 'DIA',
      link: 'DIA Lumina v2 ↗',
    });
    expect(
      getReferenceSourceLabels(
        null,
        'https://api.xstocks.fi/api/v2/public/assets/NVDAx/price-data',
      ),
    ).toEqual({
      short: 'Ref',
      link: 'xStocks API v2 ↗',
    });
    expect(getReferenceSourceLabels(null, null)).toEqual({
      short: 'Ref',
      link: 'xStocks API v2 ↗',
    });
    expect(getReferenceSourceLabels(null, undefined)).toEqual({
      short: 'Ref',
      link: 'xStocks API v2 ↗',
    });
  });

  it('rejects spoofed hostnames, non-HTTPS protocols, ports, userinfo, and invalid URLs', () => {
    const rejectedUrls = [
      'https://api.diadata.org.evil.com/v2/quotation/stocks/NVDA',
      'http://api.diadata.org/v2/quotation/stocks/NVDA',
      'https://api.diadata.org:8443/',
      'https://user:pass@api.diadata.org/v2/quotation/stocks/NVDA',
      'https://user@api.diadata.org/v2/quotation/stocks/NVDA',
      'not-a-valid-url',
    ];
    for (const url of rejectedUrls) {
      expect(getReferenceSourceLabels(null, url), url).toEqual({
        short: 'Ref',
        link: 'xStocks API v2 ↗',
      });
    }
  });
});

describe('formatXStockSpreadText', () => {
  it('prefixes per-share DEX price and scaled multiplier when multiplier != 1', () => {
    const sndkx = buildXStockFixture({
      isXStock: true,
      underlyingTicker: 'SNDK',
      referenceStatus: 'FRESH',
      referenceSource: 'DIA_LUMINA',
      marketSession: 'REGULAR',
      referenceAgeSeconds: 12,
      scaledUiMultiplier: '8',
      dexPriceUsd: '85.68',
      referencePriceUsd: '85.68',
      spreadBps: 0,
      referenceSourceUrl: 'https://api.diadata.org/v2/quotation/stocks/SNDK',
    });
    expect(formatXStockSpreadText(sndkx)).toBe(
      'Per-share DEX $85.68 (8×) · +0 bps · DIA $85.68 (FRESH · REGULAR · 12s age)',
    );

    const fractional = buildXStockFixture({
      isXStock: true,
      referenceStatus: 'FRESH',
      referenceSource: 'DIA_LUMINA',
      marketSession: 'REGULAR',
      referenceAgeSeconds: 30,
      scaledUiMultiplier: '1.002800',
      dexPriceUsd: '142.10',
      referencePriceUsd: '142.00',
      spreadBps: 7,
      referenceSourceUrl: 'https://api.diadata.org/v2/quotation/stocks/NVDA',
    });
    expect(formatXStockSpreadText(fractional)).toBe(
      'Per-share DEX $142.10 (1.0028×) · +7 bps · DIA $142.00 (FRESH · REGULAR · 30s age)',
    );
  });

  it('keeps multiplier prefix when spreadBps is null', () => {
    const sndkxUncomputed = buildXStockFixture({
      isXStock: true,
      referenceStatus: 'STALE',
      referenceSource: null,
      marketSession: 'REGULAR',
      referenceAgeSeconds: 1200,
      scaledUiMultiplier: '8',
      dexPriceUsd: '85.68',
      referencePriceUsd: null,
      spreadBps: null,
      referenceSourceUrl: 'https://api.diadata.org/v2/quotation/stocks/SNDK',
    });
    expect(formatXStockSpreadText(sndkxUncomputed)).toBe(
      'Per-share DEX $85.68 (8×) · Reference STALE · REGULAR · 1200s age',
    );
  });

  it('omits multiplier prefix for 1, null, empty, invalid, or missing DEX price', () => {
    for (const scaledUiMultiplier of [
      '1',
      '1.0000',
      null,
      '',
      'invalid',
      '0',
    ]) {
      const guard = buildXStockFixture({
        isXStock: true,
        referenceStatus: 'FRESH',
        referenceSource: null,
        marketSession: 'REGULAR',
        referenceAgeSeconds: 12,
        scaledUiMultiplier,
        dexPriceUsd: '142.00',
        referencePriceUsd: '142.00',
        spreadBps: -5,
        referenceSourceUrl: 'https://api.diadata.org/v2/quotation/stocks/NVDA',
      });
      expect(formatXStockSpreadText(guard)).toBe(
        '-5 bps · DIA $142.00 (FRESH · REGULAR · 12s age)',
      );
    }

    const noDex = buildXStockFixture({
      isXStock: true,
      referenceStatus: 'UNAVAILABLE',
      referenceSource: null,
      marketSession: 'CLOSED',
      referenceAgeSeconds: null,
      scaledUiMultiplier: '8',
      dexPriceUsd: null,
      referencePriceUsd: null,
      spreadBps: null,
      referenceSourceUrl: 'https://api.xstocks.fi/api/v2/public/assets/SNDKx',
    });
    expect(formatXStockSpreadText(noDex)).toBe(
      'Reference UNAVAILABLE · CLOSED',
    );
  });

  it('uses strict HTTPS hostname fallback for DIA link text when referenceSource is null', () => {
    const staleDia = buildXStockFixture({
      isXStock: true,
      referenceStatus: 'STALE',
      referenceSource: null,
      marketSession: 'REGULAR',
      referenceAgeSeconds: 950,
      scaledUiMultiplier: null,
      dexPriceUsd: '142.00',
      referencePriceUsd: '142.00',
      spreadBps: 0,
      referenceSourceUrl: 'https://api.diadata.org/v2/quotation/stocks/NVDA',
    });
    expect(formatXStockSpreadText(staleDia)).toBe(
      '+0 bps · DIA $142.00 (STALE · REGULAR · 950s age)',
    );
  });
});

it('credits the Jupiter entry pair for trade-size execution and omits unavailable DEX citations', () => {
  function bar(
    overrides: Partial<SolanaGuardResponse['telemetry']['xstockPeg']>,
  ) {
    const guard = buildXStockFixture(overrides);
    return renderToStaticMarkup(createElement(KpiStrip, { guard })).split(
      'class="c-xstock-bar"',
    )[1];
  }
  const execution = bar({
    dexPriceSource: 'JUPITER_USDC_EXECUTION',
    dexPriceUsd: '320',
  });
  expect(execution).toContain('Jupiter execution for this trade size');
  expect(execution).toContain(
    `https://jup.ag/swap?sell=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amp;buy=${NVDAX_MINT}`,
  );
  expect(execution).not.toContain('CoinGecko DEX');
  const unavailable = bar({
    dexPriceUsd: null,
    spreadBps: null,
    dexPriceUnavailableReason: 'INVALID_MULTIPLIER',
  });
  expect(unavailable).toContain('INVALID_MULTIPLIER');
  expect(unavailable).not.toContain('CoinGecko DEX');
});
