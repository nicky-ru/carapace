import { describe, expect, it } from 'vitest';
import { canSignSwap } from './lib/format.js';
import { resolveQueryToMint, searchAssets } from './lib/replay-data.js';

describe('trade checker', () => {
  const stock = {
    symbol: 'NVDAx',
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    aliases: ['NVDA', 'NVIDIA'],
  };
  it('suggests partial names but only resolves unambiguous exact matches', () => {
    expect(searchAssets(' nVi ', [stock])).toEqual([stock]);
    expect(resolveQueryToMint('nvi', [stock])).toBeNull();
    for (const name of ['nvdax', 'nvda', 'Nvidia'])
      expect(resolveQueryToMint(name, [stock])).toBe(stock.mint);
    expect(
      resolveQueryToMint('NVDA', [stock, { ...stock, mint: 'other' }]),
    ).toBeNull();
    expect(resolveQueryToMint(stock.mint, [])).toBe(stock.mint);
  });
  it('requires live eligibility and explicit caution acknowledgement', () => {
    for (const verdict of [
      'EXECUTE',
      'CAUTION',
      'WAIT_STALE_NAV',
      'NO_POOL',
      'BLOCK_RISK',
    ] as const) {
      expect(canSignSwap({ verdict, dataMode: 'RECORDED_REPLAY' }, true)).toBe(
        false,
      );
      expect(canSignSwap({ verdict, dataMode: 'LIVE_ANALYST' }, false)).toBe(
        verdict === 'EXECUTE',
      );
      expect(canSignSwap({ verdict, dataMode: 'LIVE_DEMO' }, true)).toBe(
        ['EXECUTE', 'CAUTION'].includes(verdict),
      );
    }
  });
});
