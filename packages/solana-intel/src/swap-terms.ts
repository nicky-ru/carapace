import type {
  EquityPriceCheckReason,
  GuardVerdict,
  SolanaGuardResponse,
} from '@carapace/schemas';
import {
  BPS_DENOMINATOR,
  SCALE_1E12,
  parseAtomicBigInt,
  parseDecimalToScale,
} from './bigint-math.js';
import {
  type EquitySpreadBand,
  classifyExactEquitySpreadBand,
} from './equity-spread.js';
import type { JupiterBuildPayload } from './jupiter-v2.js';

export type FinalSwapTermsStatus =
  | 'VALID'
  | 'INVALID_TERMS'
  | 'UNVERIFIABLE_BOUNDS'
  | 'OUT_OF_POLICY';

export interface FinalSwapTermsInput {
  readonly payload: Pick<
    JupiterBuildPayload,
    | 'inputMint'
    | 'outputMint'
    | 'inAmount'
    | 'outAmount'
    | 'minOutAmount'
    | 'effectiveSlippageBps'
  >;
  readonly request: {
    readonly inputMint: string;
    readonly outputMint: string;
    readonly amountAtomic: string;
  };
  readonly direction: 'BUY' | 'SELL';
  readonly guardVerdict: GuardVerdict;
  readonly referenceStatus:
    | 'FRESH'
    | 'UNVERIFIED_AGE'
    | 'STALE'
    | 'UNAVAILABLE'
    | 'NOT_APPLICABLE';
  readonly referencePriceUsd1e8: bigint | null;
  readonly securityDecimals: number | null;
  readonly settlementDecimals: number | null;
  readonly settlementUsdPrice1e8: bigint | null;
  readonly scaledUiActiveMultiplier: string | null;
}

export interface FinalSwapTermsValidationResult {
  readonly status: FinalSwapTermsStatus;
  readonly reasonCode: string | null;
  readonly verdict: GuardVerdict | null;
  readonly requiresCautionAck: boolean;
  readonly message: string;
  readonly minOutAmountAtomic: string | null;
  readonly quoteSpreadBand: EquitySpreadBand | null;
  readonly adverseSpreadBand: EquitySpreadBand | null;
  readonly equityPriceChecked: boolean;
}

function isValidDecimals(decimals: number | null): decimals is number {
  return (
    decimals !== null &&
    Number.isInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 18
  );
}

function parseActiveMultiplier1e12(raw: string | null): bigint | null {
  if (raw === null) return SCALE_1E12;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = parseDecimalToScale(trimmed, 12);
  return parsed !== null && parsed > 0n ? parsed : null;
}

function invalidTerms(
  guardVerdict: GuardVerdict,
  minOutAmountAtomic: string | null,
  message: string,
): FinalSwapTermsValidationResult {
  return {
    status: 'INVALID_TERMS',
    reasonCode: 'SWAP_BUILD_TERMS_INVALID',
    verdict: guardVerdict,
    requiresCautionAck: false,
    message,
    minOutAmountAtomic,
    quoteSpreadBand: null,
    adverseSpreadBand: null,
    equityPriceChecked: false,
  };
}

function unverifiableBounds(
  minOutAmountAtomic: string,
  message: string,
): FinalSwapTermsValidationResult {
  return {
    status: 'UNVERIFIABLE_BOUNDS',
    reasonCode: 'EQUITY_REFERENCE_UNAVAILABLE',
    verdict: 'CAUTION',
    requiresCautionAck: false,
    message,
    minOutAmountAtomic,
    quoteSpreadBand: null,
    adverseSpreadBand: null,
    equityPriceChecked: false,
  };
}

function validateStructuralTerms(input: FinalSwapTermsInput):
  | {
      readonly ok: true;
      readonly inAtomic: bigint;
      readonly outAtomic: bigint;
      readonly minOutAtomic: bigint;
    }
  | { readonly ok: false; readonly result: FinalSwapTermsValidationResult } {
  const { payload, request, guardVerdict } = input;
  const reqInAtomic = parseAtomicBigInt(request.amountAtomic);
  const inAtomic = parseAtomicBigInt(payload.inAmount);
  const outAtomic = parseAtomicBigInt(payload.outAmount);
  const minOutAtomic = parseAtomicBigInt(payload.minOutAmount);
  const minOutStr = minOutAtomic !== null ? minOutAtomic.toString() : null;

  if (payload.inputMint === null || payload.inputMint !== request.inputMint) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload inputMint is missing or does not match the request.',
      ),
    };
  }
  if (
    payload.outputMint === null ||
    payload.outputMint !== request.outputMint
  ) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload outputMint is missing or does not match the request.',
      ),
    };
  }
  if (
    reqInAtomic === null ||
    reqInAtomic <= 0n ||
    inAtomic === null ||
    inAtomic <= 0n ||
    inAtomic !== reqInAtomic
  ) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload inAmount does not match the requested positive amountAtomic.',
      ),
    };
  }
  if (outAtomic === null || outAtomic <= 0n) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload outAmount must be a positive atomic amount.',
      ),
    };
  }
  if (minOutAtomic === null || minOutAtomic <= 0n) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload is missing a positive minOutAmount (otherAmountThreshold).',
      ),
    };
  }
  if (minOutAtomic > outAtomic) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload minOutAmount exceeds the quoted outAmount.',
      ),
    };
  }
  if (
    !Number.isSafeInteger(payload.effectiveSlippageBps) ||
    payload.effectiveSlippageBps < 1 ||
    payload.effectiveSlippageBps > 10_000
  ) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        'Build payload effectiveSlippageBps must be an integer between 1 and 10000.',
      ),
    };
  }
  const minPermitted =
    (outAtomic * BigInt(10_000 - payload.effectiveSlippageBps)) /
    BPS_DENOMINATOR;
  if (minOutAtomic < minPermitted) {
    return {
      ok: false,
      result: invalidTerms(
        guardVerdict,
        minOutStr,
        `Build payload minOutAmount violates the ${payload.effectiveSlippageBps} bps slippage limit.`,
      ),
    };
  }
  return { ok: true, inAtomic, outAtomic, minOutAtomic };
}

function resolveFillSpreadBand(params: {
  readonly settlementAtomic: bigint;
  readonly securityAtomic: bigint;
  readonly settlementUsdPrice1e8: bigint;
  readonly securityDecimals: number;
  readonly settlementDecimals: number;
  readonly mult1e12: bigint;
  readonly referencePriceUsd1e8: bigint;
}): EquitySpreadBand {
  const numerator =
    params.settlementAtomic *
    params.settlementUsdPrice1e8 *
    10n ** BigInt(params.securityDecimals) *
    SCALE_1E12;
  const denominator =
    params.securityAtomic *
    10n ** BigInt(params.settlementDecimals) *
    params.mult1e12;
  return classifyExactEquitySpreadBand({
    numerator,
    denominator,
    referencePriceUsd1e8: params.referencePriceUsd1e8,
  });
}

function resolveEquityPolicyResult(
  minOutAmountAtomic: string,
  quoteSpreadBand: EquitySpreadBand,
  adverseSpreadBand: EquitySpreadBand,
): FinalSwapTermsValidationResult {
  if (
    quoteSpreadBand === 'DISLOCATION' ||
    adverseSpreadBand === 'DISLOCATION'
  ) {
    const message =
      quoteSpreadBand === 'DISLOCATION'
        ? 'Final build quote breaches the 150 bps equity peg dislocation limit. Refresh the quote or lower slippage.'
        : 'Final build minimum fill breaches the 150 bps equity peg dislocation limit. Refresh the quote or lower slippage.';
    return {
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DISLOCATION',
      verdict: 'WAIT_STALE_NAV',
      requiresCautionAck: false,
      message,
      minOutAmountAtomic,
      quoteSpreadBand,
      adverseSpreadBand,
      equityPriceChecked: false,
    };
  }
  if (quoteSpreadBand === 'DRIFT') {
    const message =
      'Final build quote breaches the 75 bps equity peg drift limit. Refresh the guard and quote.';
    return {
      status: 'OUT_OF_POLICY',
      reasonCode: 'XSTOCK_PEG_DRIFT',
      verdict: 'CAUTION',
      requiresCautionAck: false,
      message,
      minOutAmountAtomic,
      quoteSpreadBand,
      adverseSpreadBand,
      equityPriceChecked: false,
    };
  }
  return {
    status: 'VALID',
    reasonCode: null,
    verdict: null,
    requiresCautionAck: false,
    message:
      'Final swap build terms passed structural and equity peg bound checks.',
    minOutAmountAtomic,
    quoteSpreadBand: 'CLEAN',
    adverseSpreadBand,
    equityPriceChecked: true,
  };
}

export function resolveEquityPriceCheckReason(guard: {
  readonly reasonCodes: readonly string[];
  readonly telemetry: {
    readonly xstockPeg: Pick<
      SolanaGuardResponse['telemetry']['xstockPeg'],
      'referenceStatus' | 'marketSession'
    >;
  };
}): EquityPriceCheckReason {
  const { referenceStatus, marketSession } = guard.telemetry.xstockPeg;
  if (referenceStatus === 'STALE') {
    return 'EQUITY_REFERENCE_STALE';
  }
  if (referenceStatus === 'UNVERIFIED_AGE') {
    return 'ISSUER_QUOTE_UNVERIFIED_AGE';
  }
  if (
    marketSession === 'CLOSED' ||
    guard.reasonCodes.includes('EQUITY_MARKET_CLOSED')
  ) {
    return 'EQUITY_MARKET_CLOSED';
  }
  return 'EQUITY_REFERENCE_UNAVAILABLE';
}

export function validateFinalSwapBuildTerms(
  input: FinalSwapTermsInput,
): FinalSwapTermsValidationResult {
  const structural = validateStructuralTerms(input);
  if (!structural.ok) {
    return structural.result;
  }

  const { inAtomic, outAtomic, minOutAtomic } = structural;
  const minOutAmountAtomic = minOutAtomic.toString();
  // Only a previously disclosed lack of fresh pricing may use the manual path.
  if (input.guardVerdict !== 'EXECUTE' && input.referenceStatus !== 'FRESH') {
    return {
      status: 'VALID',
      reasonCode: null,
      verdict: null,
      requiresCautionAck: false,
      message: 'Final swap build terms passed structural validation.',
      minOutAmountAtomic,
      quoteSpreadBand: null,
      adverseSpreadBand: null,
      equityPriceChecked: false,
    };
  }

  if (
    input.referenceStatus !== 'FRESH' ||
    input.referencePriceUsd1e8 === null ||
    input.referencePriceUsd1e8 <= 0n
  ) {
    return unverifiableBounds(
      minOutAmountAtomic,
      'Fresh equity reference price is required to verify final swap fill bounds.',
    );
  }
  if (
    !isValidDecimals(input.securityDecimals) ||
    !isValidDecimals(input.settlementDecimals)
  ) {
    return unverifiableBounds(
      minOutAmountAtomic,
      'Token decimals are missing or out of range for final swap fill verification.',
    );
  }
  if (
    input.settlementUsdPrice1e8 === null ||
    input.settlementUsdPrice1e8 <= 0n
  ) {
    return unverifiableBounds(
      minOutAmountAtomic,
      'Settlement asset USD price is unavailable to verify final swap fill bounds.',
    );
  }
  const mult1e12 = parseActiveMultiplier1e12(input.scaledUiActiveMultiplier);
  if (mult1e12 === null) {
    return unverifiableBounds(
      minOutAmountAtomic,
      'Token-2022 scaledUiAmountConfig multiplier is invalid for final swap fill verification.',
    );
  }

  const shared = {
    settlementUsdPrice1e8: input.settlementUsdPrice1e8,
    securityDecimals: input.securityDecimals,
    settlementDecimals: input.settlementDecimals,
    mult1e12,
    referencePriceUsd1e8: input.referencePriceUsd1e8,
  };
  const quoteSpreadBand = resolveFillSpreadBand({
    ...shared,
    settlementAtomic: input.direction === 'BUY' ? inAtomic : outAtomic,
    securityAtomic: input.direction === 'BUY' ? outAtomic : inAtomic,
  });
  const adverseSpreadBand = resolveFillSpreadBand({
    ...shared,
    settlementAtomic: input.direction === 'BUY' ? inAtomic : minOutAtomic,
    securityAtomic: input.direction === 'BUY' ? minOutAtomic : inAtomic,
  });

  return resolveEquityPolicyResult(
    minOutAmountAtomic,
    quoteSpreadBand,
    adverseSpreadBand,
  );
}
