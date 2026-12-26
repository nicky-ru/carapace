import { describe, expect, it } from 'vitest';
import {
  collectAllowedNumericTokens,
  isAllowedCitationUrl,
  sanitizeSignalCards,
  verifyZeroUncitedDigits,
} from './citations.js';
import type { SignalCard } from './types.js';

const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const OBSERVED_AT = '2026-12-15T08:00:00Z';

const VALID_CARD: SignalCard = {
  toolId: 'geckoterminal',
  asset: MINT,
  metric: 'pool_liquidity_usd',
  value: 14210,
  unit: 'USD',
  direction: 'safe',
  confidence: 0.95,
  sourceUrl: `https://www.geckoterminal.com/solana/tokens/${MINT}`,
  observedAt: OBSERVED_AT,
};

describe('citations middleware (NEW-API-03 + FIX-08)', () => {
  it('enforces HTTPS domain allowlist and blocks spoofed domains, non-default ports, and unsafe URLs', () => {
    expect(
      isAllowedCitationUrl(
        `https://www.geckoterminal.com/solana/tokens/${MINT}`,
      ),
    ).toBe(true);
    expect(isAllowedCitationUrl('https://api.jup.ag/swap/v2/order')).toBe(true);
    expect(isAllowedCitationUrl('https://solana.com/docs/tokens')).toBe(true);
    expect(
      isAllowedCitationUrl('https://api.xstocks.fi/api/v2/public/assets/TSLAx'),
    ).toBe(true);
    expect(
      isAllowedCitationUrl('https://api.diadata.org/v2/quotation/stocks/NVDA'),
    ).toBe(true);
    expect(
      isAllowedCitationUrl('https://api.diadata.org/v2/quotation/etfs/SPY'),
    ).toBe(true);
    expect(
      isAllowedCitationUrl('https://hermes.pyth.network/v2/price_feeds'),
    ).toBe(false);
    expect(
      isAllowedCitationUrl('https://pyth.dourolabs.app/hermes/v2/price_feeds'),
    ).toBe(false);
    expect(
      isAllowedCitationUrl('https://diadata.org.evil.tld/v2/quotation'),
    ).toBe(false);
    expect(isAllowedCitationUrl('http://www.geckoterminal.com/pool')).toBe(
      false,
    );
    expect(isAllowedCitationUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedCitationUrl('https://evil-phishing.example/pool')).toBe(
      false,
    );
    expect(isAllowedCitationUrl('https://coingecko.com.evil.tld/x')).toBe(
      false,
    );
    expect(isAllowedCitationUrl('https://coingecko.com@evil.tld/')).toBe(false);
    expect(
      isAllowedCitationUrl('https://coingecko.com:8443/en/coins/jup'),
    ).toBe(false);
    expect(isAllowedCitationUrl('https://127.0.0.1/internal')).toBe(false);
    expect(
      isAllowedCitationUrl('https://user:pass@www.coingecko.com/en/coins/jup'),
    ).toBe(false);
  });

  it('drops malformed, spoofed-asset, spoofed-URL, and ungrounded-claim cards gracefully without throwing', () => {
    const result = sanitizeSignalCards(
      [
        VALID_CARD,
        { ...VALID_CARD, sourceUrl: 'http://www.geckoterminal.com/insecure' },
        { ...VALID_CARD, sourceUrl: 'https://coingecko.com.evil.tld/fake' },
        { ...VALID_CARD, asset: 'DifferentMint11111111111111111111111111111' },
        { ...VALID_CARD, claim: 'Pool has 99% depth' },
        { ...VALID_CARD, value: Number.NaN },
        { ...VALID_CARD, confidence: 1.5 },
        { ...VALID_CARD, observedAt: 'not-a-timestamp' },
        { broken: true },
      ],
      {
        expectedAsset: MINT,
        expectedToolId: 'geckoterminal',
        allowedNumericTokens: new Set(['14210']),
      },
    );

    expect(result.validCards).toHaveLength(1);
    expect(result.droppedCount).toBe(8);
    expect(result.droppedReasons).toContain('card[1]:disallowed_source_url');
    expect(result.droppedReasons).toContain('card[2]:disallowed_source_url');
    expect(result.droppedReasons).toContain('card[3]:asset_binding_mismatch');
    expect(result.droppedReasons).toContain('card[4]:ungrounded_claim_digits');
  });

  it('allows cited digits from validated SignalCards and rejects hallucinated uncited numbers', () => {
    const allowed = collectAllowedNumericTokens(
      [
        VALID_CARD,
        {
          ...VALID_CARD,
          toolId: 'solana-rpc',
          metric: 'top10_pct',
          value: '86.4',
          unit: '%',
          sourceUrl: `https://solscan.io/token/${MINT}`,
        },
      ],
      ['12', '100'],
    );

    expect(
      verifyZeroUncitedDigits(
        'Top-10 concentration is 86.4% [2] on Token-2022 with $14,210 pool depth [1].',
        allowed,
      ),
    ).toEqual({
      ok: true,
      uncitedTokens: [],
      missingCitationAnchor: false,
    });

    expect(
      verifyZeroUncitedDigits(
        'xStocks extended 24/5 session is open with $14,210 pool depth [1].',
        allowed,
      ),
    ).toEqual({
      ok: true,
      uncitedTokens: [],
      missingCitationAnchor: false,
    });

    const hallucinated = verifyZeroUncitedDigits(
      'Pool liquidity is $999,500 [1].',
      allowed,
    );
    expect(hallucinated.ok).toBe(false);
    expect(hallucinated.uncitedTokens).toEqual(['999500']);

    const missingAnchor = verifyZeroUncitedDigits(
      'Pool liquidity is $14,210.',
      allowed,
    );
    expect(missingAnchor.ok).toBe(false);
    expect(missingAnchor.missingCitationAnchor).toBe(true);
  });
});
