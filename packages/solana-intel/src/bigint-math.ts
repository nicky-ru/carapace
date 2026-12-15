export const SCALE_1E8 = 100_000_000n;
export const BPS_DENOMINATOR = 10_000n;

const ATOMIC_INT_RE = /^\d+$/;
const SIGNED_INT_RE = /^[+-]?\d+$/;
const DECIMAL_SCI_RE =
  /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

function toDecimalStringInput(
  raw: string | number | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return raw.toString();
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseAtomicBigInt(
  raw: string | number | bigint | null | undefined,
): bigint | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'bigint') {
    return raw >= 0n ? raw : null;
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null;
    return BigInt(raw);
  }
  const trimmed = raw.trim();
  if (!ATOMIC_INT_RE.test(trimmed)) return null;
  return BigInt(trimmed);
}

export function parseSignedBigInt(
  raw: string | number | bigint | null | undefined,
): bigint | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) ? BigInt(raw) : null;
  }
  const trimmed = raw.trim();
  if (!SIGNED_INT_RE.test(trimmed)) return null;
  return BigInt(trimmed);
}

/**
 * Parses arbitrarily long decimal strings (including ~90-decimal GeckoTerminal values)
 * and scientific notation strings into exact scaled BigInt integers (value * 10^targetDecimals)
 * without passing through IEEE-754 floating point arithmetic.
 */
export function parseDecimalToScale(
  raw: string | number | null | undefined,
  targetDecimals: number,
): bigint | null {
  if (
    !Number.isInteger(targetDecimals) ||
    targetDecimals < 0 ||
    targetDecimals > 36
  ) {
    return null;
  }
  const text = toDecimalStringInput(raw);
  if (text === null) return null;

  const match = DECIMAL_SCI_RE.exec(text);
  if (!match) return null;

  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2] ?? '';
  const fracPart = match[3] ?? match[4] ?? '';
  const expText = match[5];
  const exp = expText !== undefined ? Number.parseInt(expText, 10) : 0;

  if (!Number.isSafeInteger(exp) || exp < -1000 || exp > 1000) {
    return null;
  }

  const digits = `${intPart}${fracPart}`;
  if (/^0*$/.test(digits)) return 0n;

  const targetPos = intPart.length + exp + targetDecimals;
  if (targetPos <= 0) return 0n;
  if (targetPos > 120) return null;

  const scaledDigits =
    digits.length >= targetPos
      ? digits.slice(0, targetPos)
      : digits.padEnd(targetPos, '0');

  if (/^0*$/.test(scaledDigits)) return 0n;
  return sign * BigInt(scaledDigits);
}

export function parseDecimalToFixed1e8(
  raw: string | number | null | undefined,
): bigint | null {
  return parseDecimalToScale(raw, 8);
}

export function pythPriceToFixed1e8(
  price: bigint | string | number,
  expo: number,
): bigint | null {
  const basePrice = parseSignedBigInt(price);
  if (basePrice === null) return null;
  if (!Number.isInteger(expo) || expo < -36 || expo > 18) return null;

  const shift = expo + 8;
  if (shift >= 0) {
    return basePrice * 10n ** BigInt(shift);
  }
  return basePrice / 10n ** BigInt(-shift);
}

function toSafeInteger(value: bigint): number | null {
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

export function computeRoundTripLossBps(
  inputAmountAtomic: bigint,
  exitOutAmountAtomic: bigint,
): number | null {
  if (inputAmountAtomic <= 0n || exitOutAmountAtomic < 0n) return null;
  const lossBps =
    ((inputAmountAtomic - exitOutAmountAtomic) * BPS_DENOMINATOR) /
    inputAmountAtomic;
  return toSafeInteger(lossBps);
}

export function computeTop10ConcentrationBps(
  topBalancesAtomic: readonly bigint[],
  totalSupplyAtomic: bigint,
): number | null {
  if (totalSupplyAtomic <= 0n) return null;
  let topSum = 0n;
  for (const balance of topBalancesAtomic.slice(0, 10)) {
    if (balance < 0n) return null;
    topSum += balance;
  }
  const rawBps = (topSum * BPS_DENOMINATOR) / totalSupplyAtomic;
  const clamped =
    rawBps > BPS_DENOMINATOR ? BPS_DENOMINATOR : rawBps < 0n ? 0n : rawBps;
  return Number(clamped);
}

export function percentStringToBps(
  raw: string | number | null | undefined,
): number | null {
  const scaled = parseDecimalToScale(raw, 2);
  if (scaled === null) return null;
  return toSafeInteger(scaled);
}

export function ratioStringToBps(
  raw: string | number | null | undefined,
): number | null {
  const scaled = parseDecimalToScale(raw, 4);
  if (scaled === null) return null;
  return toSafeInteger(scaled);
}

export function computeSignedSpreadBps(
  dexPrice1e8: bigint,
  refPrice1e8: bigint,
): number | null {
  if (dexPrice1e8 <= 0n || refPrice1e8 <= 0n) return null;
  const spreadBps =
    ((dexPrice1e8 - refPrice1e8) * BPS_DENOMINATOR) / refPrice1e8;
  return toSafeInteger(spreadBps);
}

export function computeConfidenceRatioBps(
  conf: bigint,
  price: bigint,
): bigint | null {
  if (price <= 0n || conf < 0n) return null;
  return (conf * BPS_DENOMINATOR) / price;
}

export function computeLiquidityToFdvBps(
  liquidity1e8: bigint,
  fdv1e8: bigint,
): number | null {
  if (fdv1e8 <= 0n || liquidity1e8 < 0n) return null;
  return toSafeInteger((liquidity1e8 * BPS_DENOMINATOR) / fdv1e8);
}

/**
 * Returns exact turnover ratio scaled by 100 (e.g., 100n = 1.00x, 2488n = 24.88x).
 */
export function computeTurnoverPct(
  volume24h1e8: bigint,
  liquidity1e8: bigint,
): bigint | null {
  if (liquidity1e8 <= 0n || volume24h1e8 < 0n) return null;
  return (volume24h1e8 * 100n) / liquidity1e8;
}

export function computeJupiterImpliedPrice1e8(
  inputUsd1e8: bigint,
  entryOutAtomic: bigint,
  tokenDecimals: number,
): bigint | null {
  if (
    inputUsd1e8 <= 0n ||
    entryOutAtomic <= 0n ||
    !Number.isInteger(tokenDecimals) ||
    tokenDecimals < 0 ||
    tokenDecimals > 18
  ) {
    return null;
  }
  return (inputUsd1e8 * 10n ** BigInt(tokenDecimals)) / entryOutAtomic;
}

export function computeSpotDivergenceBps(
  jupImplied1e8: bigint,
  cgSpot1e8: bigint,
): number | null {
  if (jupImplied1e8 <= 0n || cgSpot1e8 <= 0n) return null;
  const diff =
    jupImplied1e8 >= cgSpot1e8
      ? jupImplied1e8 - cgSpot1e8
      : cgSpot1e8 - jupImplied1e8;
  return toSafeInteger((diff * BPS_DENOMINATOR) / cgSpot1e8);
}

export function computeTradesPerTraderX100(
  txns24h: number,
  uniqueTraders24h: number,
): bigint | null {
  if (
    !Number.isSafeInteger(txns24h) ||
    !Number.isSafeInteger(uniqueTraders24h) ||
    txns24h < 0 ||
    uniqueTraders24h <= 0
  ) {
    return null;
  }
  return (BigInt(txns24h) * 100n) / BigInt(uniqueTraders24h);
}

export function formatFixedScale(
  value: bigint,
  scaleDecimals: number,
  maxFractionDigits = scaleDecimals,
): string {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;

  if (scaleDecimals === 0) {
    return `${sign}${abs.toString()}`;
  }

  const divisor = 10n ** BigInt(scaleDecimals);
  const whole = abs / divisor;
  const rem = abs % divisor;

  if (maxFractionDigits <= 0 || rem === 0n) {
    return `${sign}${whole.toString()}`;
  }

  const padded = rem.toString().padStart(scaleDecimals, '0');
  const sliced = padded.slice(0, Math.min(scaleDecimals, maxFractionDigits));
  const trimmed = sliced.replace(/0+$/, '');
  return trimmed.length > 0
    ? `${sign}${whole.toString()}.${trimmed}`
    : `${sign}${whole.toString()}`;
}

export function formatFixed1e8(value: bigint, maxFractionDigits = 8): string {
  return formatFixedScale(value, 8, maxFractionDigits);
}

export function formatAtomicAmount(
  atomic: bigint,
  decimals: number,
  maxFractionDigits = 6,
): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    return atomic.toString();
  }
  return formatFixedScale(atomic, decimals, maxFractionDigits);
}

function addGroupingCommas(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatUsdFrom1e8(value1e8: bigint): string {
  const sign = value1e8 < 0n ? '-' : '';
  const abs = value1e8 < 0n ? -value1e8 : value1e8;
  const whole = abs / SCALE_1E8;
  const rem = abs % SCALE_1E8;

  if (whole >= 1_000n) {
    return `${sign}$${addGroupingCommas(whole.toString())}`;
  }
  if (whole >= 1n) {
    const cents = (rem / 1_000_000n).toString().padStart(2, '0');
    return `${sign}$${whole.toString()}.${cents}`;
  }
  const frac = rem.toString().padStart(8, '0').slice(0, 6).replace(/0+$/, '');
  return frac.length > 0 ? `${sign}$0.${frac}` : '$0.00';
}

export function formatBpsPercent(bps: number): string {
  const sign = bps < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(bps));
  const whole = Math.floor(abs / 100);
  const hundredths = (abs % 100).toString().padStart(2, '0');
  return `${sign}${whole}.${hundredths}%`;
}

export function formatTurnoverX(turnoverPct: bigint): string {
  const clamped = turnoverPct < 0n ? 0n : turnoverPct;
  const tenths = (clamped + 5n) / 10n;
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return `${whole.toString()}.${frac.toString()}x`;
}
