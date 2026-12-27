import { describe, expect, it } from 'vitest';
import {
  SCALE_1E8,
  SCALE_1E12,
  computeJupiterImpliedPrice1e8,
  computeLiquidityToFdvBps,
  computeRoundTripLossBps,
  computeSignedSpreadBps,
  computeSpotDivergenceBps,
  computeTop10ConcentrationBps,
  computeTradesPerTraderX100,
  computeTurnoverPct,
  formatAtomicAmount,
  formatBpsPercent,
  formatFixed1e8,
  formatTurnoverX,
  formatUsdFrom1e8,
  normalizeDexPricePerShare1e8,
  parseAtomicBigInt,
  parseDecimalToFixed1e8,
  parseDecimalToScale,
  percentStringToBps,
  ratioStringToBps,
} from './bigint-math.js';

describe('bigint-math (API-05 exact BigInt arithmetic)', () => {
  it('parses 90-decimal GeckoTerminal reserve strings and scientific notation without IEEE-754 loss', () => {
    const ninetyDecimals =
      '3054111.86919217071795158904093639095070925825576922695509953548586869496581946915279866691065';
    expect(parseDecimalToFixed1e8(ninetyDecimals)).toBe(305_411_186_919_217n);

    expect(parseDecimalToFixed1e8('1.5e-6')).toBe(150n);
    expect(parseDecimalToFixed1e8('2.5E4')).toBe(2_500_000_000_000n);
    expect(parseDecimalToFixed1e8('-0.00125')).toBe(-125_000n);
    expect(parseDecimalToFixed1e8('0.00000000001')).toBe(0n);
    expect(parseDecimalToFixed1e8('not-a-number')).toBeNull();
    expect(parseDecimalToScale('12.345', 40)).toBeNull();
  });

  it('normalizes raw DEX xStock prices to per-share USD using exact BigInt scaledUiAmountConfig multiplier math', () => {
    expect(SCALE_1E12).toBe(1_000_000_000_000n);

    // SNDKx 8x split: $685.4005 / 8 = $85.67506250
    const sndkRaw = parseDecimalToFixed1e8('685.4005');
    expect(sndkRaw).toBe(68_540_050_000n);
    if (sndkRaw !== null) {
      expect(normalizeDexPricePerShare1e8(sndkRaw, '8')).toBe(8_567_506_250n);
    }

    // SPYx dividend multiplier: $744.0504 / 1.0097654634480615 = ~$736.85467222
    const spyRaw = parseDecimalToFixed1e8('744.0504');
    const spyRef = parseDecimalToFixed1e8('740.08');
    if (spyRaw !== null && spyRef !== null) {
      const spyPerShare = normalizeDexPricePerShare1e8(
        spyRaw,
        '1.0097654634480615',
      );
      expect(spyPerShare).not.toBeNull();
      if (spyPerShare !== null) {
        expect(formatFixed1e8(spyPerShare, 2)).toBe('736.85');
        expect(computeSignedSpreadBps(spyPerShare, spyRef)).toBe(-43);
      }
    }

    // NVDAx dividend multiplier: $141.6172 / 1.0028200945446666
    const nvdaRaw = parseDecimalToFixed1e8('141.6172');
    if (nvdaRaw !== null) {
      const nvdaPerShare = normalizeDexPricePerShare1e8(
        nvdaRaw,
        '1.0028200945446666',
      );
      expect(nvdaPerShare).not.toBeNull();
      if (nvdaPerShare !== null) {
        expect(formatFixed1e8(nvdaPerShare, 4)).toBe('141.2189');
      }
    }

    // TSLAx multiplier "1", null, undefined -> unchanged; invalid/empty/underflow/overflow/0n -> null
    const tslaRaw = 39_263_290_000n;
    expect(normalizeDexPricePerShare1e8(tslaRaw, '1')).toBe(tslaRaw);
    expect(normalizeDexPricePerShare1e8(tslaRaw, null)).toBe(tslaRaw);
    expect(normalizeDexPricePerShare1e8(tslaRaw, undefined)).toBe(tslaRaw);
    expect(normalizeDexPricePerShare1e8(tslaRaw, '')).toBeNull();
    expect(normalizeDexPricePerShare1e8(tslaRaw, '   ')).toBeNull();
    expect(normalizeDexPricePerShare1e8(tslaRaw, '0')).toBeNull();
    expect(normalizeDexPricePerShare1e8(tslaRaw, '-2')).toBeNull();
    expect(normalizeDexPricePerShare1e8(tslaRaw, 'not-a-mult')).toBeNull();
    expect(normalizeDexPricePerShare1e8(tslaRaw, '1e-13')).toBeNull();
    expect(normalizeDexPricePerShare1e8(tslaRaw, '1e120')).toBeNull();
    expect(normalizeDexPricePerShare1e8(0n, '8')).toBeNull();
  });

  it('computes exact bps ratios for round-trip loss, top-10 concentration, spread, and turnover', () => {
    expect(parseAtomicBigInt('100000000')).toBe(100_000_000n);
    expect(parseAtomicBigInt('-1')).toBeNull();

    // ORDILINK exact replay round-trip: 100000000 -> 96079425 = 392 bps
    expect(computeRoundTripLossBps(100_000_000n, 96_079_425n)).toBe(392);
    // BERN exact replay round-trip: 100000000 -> 89672277 = 1032 bps
    expect(computeRoundTripLossBps(100_000_000n, 89_672_277n)).toBe(1032);

    // Top 10 concentration (clamped, sliced to 10, exact 1e21 BigInt)
    const balances = Array.from({ length: 12 }, () => 100n);
    expect(computeTop10ConcentrationBps(balances, 2_000n)).toBe(5_000);
    expect(computeTop10ConcentrationBps([1_500n], 1_000n)).toBe(10_000);
    expect(computeTop10ConcentrationBps([100n], 0n)).toBeNull();
    expect(
      computeTop10ConcentrationBps(
        [333_333_333_333_333_333_333n],
        1_000_000_000_000_000_000_000n,
      ),
    ).toBe(3_333);

    expect(percentStringToBps('64.7203')).toBe(6_472);
    expect(ratioStringToBps('-0.001667')).toBe(-16);

    // +150 bps and -200 bps signed spread
    expect(computeSignedSpreadBps(101_500_000n * 1n, 100_000_000n * 1n)).toBe(
      150,
    );
    expect(computeSignedSpreadBps(98_000_000n, 100_000_000n)).toBe(-200);
    expect(computeSignedSpreadBps(10n ** 25n, 1n)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(computeSignedSpreadBps(1n, 10n ** 25n)).toBe(-9999);
    expect(computeSignedSpreadBps(1n, 1n)).toBe(0);
    const refPrice = parseDecimalToFixed1e8('185.43210');
    const dexPrice = parseDecimalToFixed1e8('188.2135815');
    expect(refPrice).not.toBeNull();
    expect(dexPrice).not.toBeNull();
    if (refPrice !== null && dexPrice !== null) {
      expect(computeSignedSpreadBps(dexPrice, refPrice)).toBe(150);
    }

    // FDV & turnover
    expect(
      computeLiquidityToFdvBps(
        3_000_000n * SCALE_1E8,
        1_000_000_000n * SCALE_1E8,
      ),
    ).toBe(30);
    expect(computeTurnoverPct(482_703n * SCALE_1E8, 17_790n * SCALE_1E8)).toBe(
      2713n,
    );

    // Implied Jupiter execution price, spot divergence, and trades-per-trader
    const implied = computeJupiterImpliedPrice1e8(
      100n * SCALE_1E8,
      800_000n,
      6,
    );
    expect(implied).toBe(125n * SCALE_1E8);
    expect(computeJupiterImpliedPrice1e8(0n, 800_000n, 6)).toBeNull();
    expect(computeJupiterImpliedPrice1e8(100n * SCALE_1E8, 0n, 6)).toBeNull();
    expect(computeSpotDivergenceBps(131_250_000_00n, 125n * SCALE_1E8)).toBe(
      500,
    );
    expect(computeSpotDivergenceBps(118_750_000_00n, 125n * SCALE_1E8)).toBe(
      500,
    );
    expect(computeSpotDivergenceBps(0n, 125n * SCALE_1E8)).toBeNull();
    expect(computeTradesPerTraderX100(325, 10)).toBe(3_250n);
    expect(computeTradesPerTraderX100(10, 0)).toBeNull();
  });

  it('formats display strings cleanly at the edge', () => {
    expect(formatFixed1e8(12_450_000_000n, 4)).toBe('124.5');
    expect(formatAtomicAmount(552_478_459n, 6, 4)).toBe('552.4784');
    expect(formatUsdFrom1e8(3_054_111n * SCALE_1E8)).toBe('$3,054,111');
    expect(formatUsdFrom1e8(12_340_000_000n)).toBe('$123.40');
    expect(formatUsdFrom1e8(63_966n)).toBe('$0.000639');
    expect(formatBpsPercent(6_472)).toBe('64.72%');
    expect(formatTurnoverX(2_488n)).toBe('24.9x');
  });
});
