import { describe, expect, it } from 'vitest';
import {
  type UrlStateDefaults,
  buildUrlSearch,
  parseUrlState,
} from './url-state.js';

const DEFAULTS: UrlStateDefaults = {
  mint: 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo',
  mode: 'replay',
  side: 'buy',
  amount: '100',
  tab: 'mcp',
};

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

describe('url-state', () => {
  it('omits keys matching defaults so landing URL stays clean', () => {
    expect(buildUrlSearch(DEFAULTS, DEFAULTS)).toBe('');
  });

  it('serializes only non-default values and round-trips through parseUrlState', () => {
    const custom: UrlStateDefaults = {
      mint: JUP_MINT,
      mode: 'live',
      side: 'buy',
      amount: '500',
      tab: 'curl',
    };
    const search = buildUrlSearch(custom, DEFAULTS);
    expect(search).toBe(`?mint=${JUP_MINT}&mode=live&amount=500&tab=curl`);
    expect(parseUrlState(search)).toEqual({
      mint: JUP_MINT,
      mode: 'live',
      amount: '500',
      tab: 'curl',
    });
  });

  it('forces live mode when trade side is sell', () => {
    expect(parseUrlState('?side=sell&mode=replay')).toEqual({
      side: 'sell',
      mode: 'live',
    });
    const search = buildUrlSearch(
      { ...DEFAULTS, side: 'sell', mode: 'replay' },
      DEFAULTS,
    );
    expect(search).toBe('?side=sell&mode=live');
  });

  it('rejects invalid query parameters cleanly', () => {
    expect(
      parseUrlState('?mint=not-a-mint&mode=paper&side=swap&amount=0&tab=xml'),
    ).toEqual({});
    expect(parseUrlState('?amount=-10&mint=123')).toEqual({});
    expect(parseUrlState('?amount=1e5')).toEqual({});
    expect(
      buildUrlSearch({ ...DEFAULTS, amount: '0', mint: 'invalid' }, DEFAULTS),
    ).toBe('');
  });
});
