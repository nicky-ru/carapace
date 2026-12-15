import { describe, expect, it } from 'vitest';
import {
  SCALE_1E8,
  computeConfidenceRatioBps,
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
  parseAtomicBigInt,
  parseDecimalToFixed1e8,
  parseDecimalToScale,
  percentStringToBps,
  pythPriceToFixed1e8,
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

  it('converts Pyth price * 10^expo cleanly into 1e8 fixed point', () => {
    expect(pythPriceToFixed1e8('12450000', -5)).toBe(12_450_000_000n);
    expect(pythPriceToFixed1e8('18127895', -8)).toBe(18_127_895n);
    expect(pythPriceToFixed1e8('42', 2)).toBe(420_000_000_000n);
    expect(pythPriceToFixed1e8('12.5', -5)).toBeNull();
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
    const pythRef = pythPriceToFixed1e8('18543210', -5);
    const dexPrice = parseDecimalToFixed1e8('188.2135815');
    expect(pythRef).not.toBeNull();
    expect(dexPrice).not.toBeNull();
    if (pythRef !== null && dexPrice !== null) {
      expect(computeSignedSpreadBps(dexPrice, pythRef)).toBe(150);
    }

    // Confidence width & FDV & turnover
    expect(computeConfidenceRatioBps(60n, 10_000n)).toBe(60n);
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
