export const XSTOCK_PEG_DRIFT_BPS = 75;
export const XSTOCK_PEG_DISLOCATION_BPS = 150;

const BPS_DENOMINATOR_BIGINT = 10_000n;
const DRIFT_BPS_BIGINT = BigInt(XSTOCK_PEG_DRIFT_BPS);
const DISLOCATION_BPS_BIGINT = BigInt(XSTOCK_PEG_DISLOCATION_BPS);

export type EquitySpreadBand = 'CLEAN' | 'DRIFT' | 'DISLOCATION';

export function classifyEquitySpreadBps(spreadBps: number): EquitySpreadBand {
  const absSpread = Math.abs(spreadBps);
  if (absSpread > XSTOCK_PEG_DISLOCATION_BPS) return 'DISLOCATION';
  if (absSpread > XSTOCK_PEG_DRIFT_BPS) return 'DRIFT';
  return 'CLEAN';
}

export function equitySpreadSignalDirection(
  spreadBps: number,
): 'safe' | 'warn' | 'risk' {
  const band = classifyEquitySpreadBps(spreadBps);
  if (band === 'DISLOCATION') return 'risk';
  if (band === 'DRIFT') return 'warn';
  return 'safe';
}

export function classifyExactEquitySpreadBand(params: {
  readonly numerator: bigint;
  readonly denominator: bigint;
  readonly referencePriceUsd1e8: bigint;
}): EquitySpreadBand {
  if (
    params.numerator <= 0n ||
    params.denominator <= 0n ||
    params.referencePriceUsd1e8 <= 0n
  ) {
    return 'DISLOCATION';
  }
  const rhs = params.referencePriceUsd1e8 * params.denominator;
  const absDiff =
    params.numerator >= rhs ? params.numerator - rhs : rhs - params.numerator;
  const scaledDiff = absDiff * BPS_DENOMINATOR_BIGINT;
  if (scaledDiff <= rhs * DRIFT_BPS_BIGINT) return 'CLEAN';
  if (scaledDiff <= rhs * DISLOCATION_BPS_BIGINT) return 'DRIFT';
  return 'DISLOCATION';
}
