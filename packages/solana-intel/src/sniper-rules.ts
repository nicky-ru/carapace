import {
  type ScoringPolicyPort,
  type ThreatIntelPort,
  evaluatePolicyWithPorts,
} from '@carapace/agent-core';
import type {
  FlagCategory,
  FlagSeverity,
  GuardVerdict,
  RiskFlag,
} from '@carapace/schemas';
import {
  SCALE_1E8,
  computeLiquidityToFdvBps,
  computeTurnoverPct,
  formatBpsPercent,
  formatTurnoverX,
  formatUsdFrom1e8,
} from './bigint-math.js';
import type { ParsedCoinGeckoTelemetry } from './coingecko-client.js';
import type { ParsedJupiterRoundTrip } from './jupiter-v2.js';
import {
  type EvaluatedPythEquity,
  MAX_PYTH_CONFIDENCE_BPS,
  MAX_XSTOCK_PEG_SPREAD_BPS,
} from './pyth-equity.js';
import type {
  ParsedLargestAccounts,
  ParsedSolanaMintAccount,
} from './solana-rpc.js';

const THIN_LIQUIDITY_1E8 = 50_000n * SCALE_1E8;
const MODERATE_LIQUIDITY_1E8 = 100_000n * SCALE_1E8;
const DEEP_BLUECHIP_LIQUIDITY_1E8 = 500_000n * SCALE_1E8;

export interface SniperRulesInput {
  readonly mint: string;
  readonly inputMint: string;
  readonly amountAtomic: string;
  readonly maxSlippageBps: number;
  readonly solanaMint: ParsedSolanaMintAccount;
  readonly largestAccounts: ParsedLargestAccounts;
  readonly coingecko: ParsedCoinGeckoTelemetry;
  readonly jupiter: ParsedJupiterRoundTrip;
  readonly xstock: EvaluatedPythEquity;
  readonly scoringPolicy?: ScoringPolicyPort | undefined;
  readonly threatIntel?: ThreatIntelPort | undefined;
}

export interface SniperEvaluationResult {
  readonly verdict: GuardVerdict;
  readonly riskScore: number;
  readonly reasonCodes: readonly string[];
  readonly flags: readonly RiskFlag[];
  readonly top10ConcentrationBps: number | null;
  readonly threatHits: number;
}

interface RuleAccumulator {
  readonly flags: RiskFlag[];
  blockRisk: boolean;
  waitStaleNav: boolean;
  caution: boolean;
}

function pushFlag(
  acc: RuleAccumulator,
  code: string,
  severity: FlagSeverity,
  category: FlagCategory,
  message: string,
  sourceUrl: string,
  observedValue: string,
): void {
  acc.flags.push({
    code,
    severity,
    category,
    message,
    sourceUrl,
    observedValue,
  });
}

function checkNoPoolGate(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): boolean {
  if (!input.solanaMint.exists && !input.solanaMint.degraded) {
    pushFlag(
      acc,
      'MINT_NOT_FOUND',
      'CRITICAL',
      'AUTHORITY',
      'Solana mint account does not exist on-chain.',
      input.solanaMint.sourceUrl,
      'account missing',
    );
    return true;
  }

  const noPoolsAndNoRoute =
    input.coingecko.poolCount === 0 &&
    !input.jupiter.entryRouteAvailable &&
    !input.coingecko.degraded &&
    !input.jupiter.degraded;

  const explicitNotFound =
    input.coingecko.notFound &&
    !input.jupiter.entryRouteAvailable &&
    !input.jupiter.degraded;

  if (noPoolsAndNoRoute || explicitNotFound) {
    pushFlag(
      acc,
      'NO_ACTIVE_POOL',
      'HIGH',
      'LIQUIDITY',
      'Mint exists on Solana RPC with 0 active DEX pools and 0 Jupiter swap routes.',
      input.coingecko.sourceUrl,
      '0 pools / 0 routes',
    );
    return true;
  }

  return false;
}

function evaluateExitSimulation(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): void {
  const { jupiter } = input;
  if (jupiter.entryRouteAvailable && !jupiter.exitRouteAvailable) {
    pushFlag(
      acc,
      'NO_EXIT_ROUTE',
      'CRITICAL',
      'EXIT_SIM',
      'Jupiter Swap V2 entry succeeded, but round-trip exit returned zero sell routes (honeypot trap).',
      jupiter.sourceUrl,
      '0 exit routes',
    );
    acc.blockRisk = true;
  } else if (!jupiter.entryRouteAvailable) {
    if (jupiter.degraded) {
      pushFlag(
        acc,
        'JUPITER_QUOTE_TIMEOUT',
        'MEDIUM',
        'EXIT_SIM',
        'Jupiter Swap V2 /order simulation timed out or was rate-limited.',
        jupiter.sourceUrl,
        'timeout / rate-limited',
      );
      acc.caution = true;
    } else if (input.coingecko.poolCount > 0) {
      pushFlag(
        acc,
        'LOW_POOL_LIQUIDITY',
        'HIGH',
        'LIQUIDITY',
        'Pools exist on-chain, but Jupiter Swap V2 found no executable entry route for requested amount.',
        jupiter.sourceUrl,
        '0 entry routes',
      );
      acc.caution = true;
    }
  }

  const lossBps = jupiter.roundTripLossBps;
  if (lossBps === null) return;

  if (lossBps >= 1_000) {
    pushFlag(
      acc,
      'HIGH_ROUND_TRIP_SLIPPAGE',
      'CRITICAL',
      'EXIT_SIM',
      'Round-trip entry+exit simulation loses >= 10.00% of principal.',
      jupiter.sourceUrl,
      `${formatBpsPercent(lossBps)} (${lossBps} bps)`,
    );
    acc.blockRisk = true;
  } else if (lossBps >= 200) {
    pushFlag(
      acc,
      'MODERATE_ROUND_TRIP_SLIPPAGE',
      'MEDIUM',
      'EXIT_SIM',
      'Round-trip entry+exit simulation incurs elevated slippage/fee friction (200-999 bps).',
      jupiter.sourceUrl,
      `${formatBpsPercent(lossBps)} (${lossBps} bps)`,
    );
    acc.caution = true;
  }
}

function evaluateTransferFeeExtension(
  details: Readonly<Record<string, string | number | boolean | null>>,
  sourceUrl: string,
  roundTripLossBps: number | null,
  acc: RuleAccumulator,
): void {
  const feeBps =
    typeof details.transferFeeBasisPoints === 'number'
      ? details.transferFeeBasisPoints
      : 0;
  const mutable = details.mutable === true;

  if (feeBps > 500) {
    pushFlag(
      acc,
      'TOKEN2022_EXCESSIVE_TRANSFER_FEE',
      'CRITICAL',
      'TOKEN_2022',
      'Token-2022 transferFeeConfig imposes an excessive fee > 500 bps.',
      sourceUrl,
      `${feeBps} bps`,
    );
    acc.blockRisk = true;
  } else if (feeBps > 0) {
    pushFlag(
      acc,
      'TOKEN2022_TRANSFER_FEE',
      'HIGH',
      'TOKEN_2022',
      'Token-2022 transferFeeConfig deducts a protocol transfer fee on every swap.',
      sourceUrl,
      `${feeBps} bps`,
    );
    acc.caution = true;
    if (mutable) {
      pushFlag(
        acc,
        'TOKEN2022_MUTABLE_TRANSFER_FEE',
        'HIGH',
        'TOKEN_2022',
        'Token-2022 transferFeeConfigAuthority remains mutable and can raise transfer fees.',
        sourceUrl,
        `mutable (${feeBps} bps)`,
      );
    }
  } else if (mutable) {
    pushFlag(
      acc,
      'TOKEN2022_MUTABLE_TRANSFER_FEE',
      'MEDIUM',
      'TOKEN_2022',
      'Token-2022 transferFeeConfigAuthority is non-null (0 bps currently, mutable).',
      sourceUrl,
      '0 bps (mutable authority)',
    );
    acc.caution = true;
  }

  if (mutable && feeBps > 0 && (roundTripLossBps ?? 0) >= 500) {
    acc.blockRisk = true;
  }
}

function evaluatePermanentDelegateExtension(
  delegate: string | number | boolean | null | undefined,
  isXStock: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): boolean {
  if (delegate === null || delegate === undefined) return false;
  if (isXStock) return true;
  pushFlag(
    acc,
    'TOKEN2022_PERMANENT_DELEGATE',
    'CRITICAL',
    'TOKEN_2022',
    'Active Token-2022 permanentDelegate can seize or burn tokens from any holder.',
    sourceUrl,
    String(delegate),
  );
  acc.blockRisk = true;
  return false;
}

function evaluateTransferHookExtension(
  details: Readonly<Record<string, string | number | boolean | null>>,
  isXStock: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): void {
  if (details.programId === null || details.active !== true) return;
  if (isXStock) {
    pushFlag(
      acc,
      'TOKEN2022_TRANSFER_HOOK',
      'HIGH',
      'TOKEN_2022',
      'Active Token-2022 transferHook executes external program logic on transfer.',
      sourceUrl,
      String(details.programId),
    );
    acc.caution = true;
    return;
  }
  pushFlag(
    acc,
    'TOKEN2022_TRANSFER_HOOK',
    'CRITICAL',
    'TOKEN_2022',
    'Active Token-2022 transferHook executes arbitrary program code on every transfer.',
    sourceUrl,
    String(details.programId),
  );
  acc.blockRisk = true;
}

function evaluatePausableExtension(
  details: Readonly<Record<string, string | number | boolean | null>>,
  isXStock: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): boolean {
  if (details.paused === true) {
    pushFlag(
      acc,
      'TOKEN2022_PAUSABLE',
      isXStock ? 'HIGH' : 'CRITICAL',
      'TOKEN_2022',
      'Token-2022 pausable extension reports transfers are currently paused.',
      sourceUrl,
      'paused=true',
    );
    if (isXStock) {
      acc.caution = true;
    } else {
      acc.blockRisk = true;
    }
    return false;
  }
  if (details.authority === null) return false;
  if (isXStock) return true;
  pushFlag(
    acc,
    'TOKEN2022_PAUSABLE',
    'MEDIUM',
    'TOKEN_2022',
    'Token-2022 pausable authority is configured.',
    sourceUrl,
    'pausable (unpaused)',
  );
  acc.caution = true;
  return false;
}

function evaluateToken2022Extensions(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): boolean {
  const { solanaMint, xstock, jupiter } = input;
  let hasRegulatedRwaExtension = false;

  for (const ext of solanaMint.token2022Extensions) {
    switch (ext.type) {
      case 'nonTransferable':
        pushFlag(
          acc,
          'TOKEN2022_NON_TRANSFERABLE',
          'CRITICAL',
          'TOKEN_2022',
          'Token-2022 nonTransferable extension prevents user transfers.',
          solanaMint.sourceUrl,
          'nonTransferable=true',
        );
        acc.blockRisk = true;
        break;
      case 'permanentDelegate':
        if (
          evaluatePermanentDelegateExtension(
            ext.details.delegate,
            xstock.isXStock,
            solanaMint.sourceUrl,
            acc,
          )
        ) {
          hasRegulatedRwaExtension = true;
        }
        break;
      case 'transferHook':
        evaluateTransferHookExtension(
          ext.details,
          xstock.isXStock,
          solanaMint.sourceUrl,
          acc,
        );
        break;
      case 'transferFeeConfig':
        evaluateTransferFeeExtension(
          ext.details,
          solanaMint.sourceUrl,
          jupiter.roundTripLossBps,
          acc,
        );
        break;
      case 'defaultAccountState':
        if (ext.details.accountState === 'frozen') {
          pushFlag(
            acc,
            'TOKEN2022_DEFAULT_FROZEN',
            'HIGH',
            'TOKEN_2022',
            'Token-2022 defaultAccountState freezes newly created token accounts.',
            solanaMint.sourceUrl,
            'frozen',
          );
          acc.caution = true;
        }
        break;
      case 'pausableConfig':
      case 'pausable':
        if (
          evaluatePausableExtension(
            ext.details,
            xstock.isXStock,
            solanaMint.sourceUrl,
            acc,
          )
        ) {
          hasRegulatedRwaExtension = true;
        }
        break;
      case 'mintCloseAuthority':
        if (ext.details.closeAuthority !== null) {
          if (xstock.isXStock) {
            hasRegulatedRwaExtension = true;
          } else {
            pushFlag(
              acc,
              'TOKEN2022_MINT_CLOSEABLE',
              'MEDIUM',
              'TOKEN_2022',
              'Token-2022 mintCloseAuthority remains active.',
              solanaMint.sourceUrl,
              String(ext.details.closeAuthority),
            );
            acc.caution = true;
          }
        }
        break;
      default:
        break;
    }
  }

  return hasRegulatedRwaExtension;
}

function evaluateAuthorities(
  input: SniperRulesInput,
  hasRegulatedRwaExtension: boolean,
  acc: RuleAccumulator,
): void {
  const { solanaMint, coingecko, xstock } = input;
  const mintAuthActive = solanaMint.degraded
    ? coingecko.mintAuthorityHint === true
    : solanaMint.mintAuthorityActive;
  const freezeAuthActive = solanaMint.degraded
    ? coingecko.freezeAuthorityHint === true
    : solanaMint.freezeAuthorityActive;

  const isThinLiquidity =
    coingecko.liquidityUsd1e8 !== null &&
    coingecko.liquidityUsd1e8 < THIN_LIQUIDITY_1E8;

  if (xstock.isXStock) {
    if (mintAuthActive || freezeAuthActive || hasRegulatedRwaExtension) {
      const capabilities = [
        mintAuthActive ? 'mintAuthority' : null,
        freezeAuthActive ? 'freezeAuthority' : null,
        hasRegulatedRwaExtension ? 'token2022RwaControls' : null,
      ]
        .filter((item): item is string => item !== null)
        .join(', ');
      pushFlag(
        acc,
        'REGULATED_RWA_AUTHORITY',
        'INFO',
        'AUTHORITY',
        'Verified tokenized equity carries regulated issuer compliance authorities (not an unvetted rug trap).',
        solanaMint.sourceUrl,
        capabilities,
      );
    }
    return;
  }

  if (mintAuthActive) {
    pushFlag(
      acc,
      'MINT_AUTHORITY_ACTIVE',
      isThinLiquidity ? 'CRITICAL' : 'HIGH',
      'AUTHORITY',
      'Mint authority is not renounced; issuer can mint arbitrary supply.',
      solanaMint.sourceUrl,
      'mintAuthority active',
    );
    if (isThinLiquidity) {
      acc.blockRisk = true;
    } else {
      acc.caution = true;
    }
  }

  if (freezeAuthActive) {
    pushFlag(
      acc,
      'FREEZE_AUTHORITY_ACTIVE',
      isThinLiquidity ? 'CRITICAL' : 'HIGH',
      'AUTHORITY',
      'Freeze authority is active; issuer can freeze holder token accounts.',
      solanaMint.sourceUrl,
      'freezeAuthority active',
    );
    if (isThinLiquidity) {
      acc.blockRisk = true;
    } else {
      acc.caution = true;
    }
  }
}

function evaluateLiquidityAndAge(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): boolean {
  const { coingecko } = input;
  const liq1e8 = coingecko.liquidityUsd1e8;
  const fdv1e8 = coingecko.fdvUsd1e8;

  if (liq1e8 !== null && liq1e8 < THIN_LIQUIDITY_1E8) {
    pushFlag(
      acc,
      'LOW_POOL_LIQUIDITY',
      'HIGH',
      'LIQUIDITY',
      'Aggregate pool liquidity is below $50,000 threshold.',
      coingecko.sourceUrl,
      formatUsdFrom1e8(liq1e8),
    );
    acc.caution = true;
  }

  if (liq1e8 !== null && fdv1e8 !== null && fdv1e8 > 0n) {
    const liqToFdvBps = computeLiquidityToFdvBps(liq1e8, fdv1e8);
    if (
      liqToFdvBps !== null &&
      liqToFdvBps < 10 &&
      (!coingecko.gtVerified || liq1e8 < MODERATE_LIQUIDITY_1E8)
    ) {
      pushFlag(
        acc,
        'PAPER_LIQUIDITY_FDV_MISMATCH',
        'MEDIUM',
        'LIQUIDITY',
        'Pool depth is < 0.10% of FDV, indicating thin paper valuation.',
        coingecko.sourceUrl,
        `${formatBpsPercent(liqToFdvBps)} depth/FDV`,
      );
      acc.caution = true;
    }
  }

  const isYoungPool =
    coingecko.poolAgeHours !== null && coingecko.poolAgeHours < 72;
  if (isYoungPool && coingecko.poolAgeHours !== null) {
    pushFlag(
      acc,
      'YOUNG_POOL',
      coingecko.poolAgeHours < 24 ? 'HIGH' : 'MEDIUM',
      'LIQUIDITY',
      'Primary liquidity pool is younger than 72 hours.',
      coingecko.sourceUrl,
      `${coingecko.poolAgeHours.toFixed(1)}h`,
    );
    acc.caution = true;
  }

  return isYoungPool;
}

function evaluateWashSignals(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): bigint | null {
  const { coingecko } = input;
  const liq1e8 = coingecko.liquidityUsd1e8;
  const vol1e8 = coingecko.volume24h1e8;

  const turnoverPct =
    liq1e8 !== null && vol1e8 !== null
      ? computeTurnoverPct(vol1e8, liq1e8)
      : null;
  if (turnoverPct !== null && turnoverPct >= 500n) {
    pushFlag(
      acc,
      'WASH_TRADING_TURNOVER',
      turnoverPct >= 1_000n ? 'HIGH' : 'MEDIUM',
      'WASH_TRADING',
      '24h trading volume relative to pool liquidity indicates anomalous turnover.',
      coingecko.sourceUrl,
      formatTurnoverX(turnoverPct),
    );
    acc.caution = true;
  }

  if (
    coingecko.txns24h !== null &&
    coingecko.uniqueTraders24h !== null &&
    coingecko.uniqueTraders24h > 0
  ) {
    const txnsPerTraderTenths =
      (BigInt(coingecko.txns24h) * 10n) / BigInt(coingecko.uniqueTraders24h);
    if (txnsPerTraderTenths >= 100n) {
      const whole = txnsPerTraderTenths / 10n;
      const frac = txnsPerTraderTenths % 10n;
      pushFlag(
        acc,
        'WASH_TRADING_BOT_RATIO',
        txnsPerTraderTenths >= 250n ? 'HIGH' : 'MEDIUM',
        'WASH_TRADING',
        'High transactions-per-unique-trader ratio suggests automated wash activity.',
        coingecko.sourceUrl,
        `${whole.toString()}.${frac.toString()} txns/trader`,
      );
      acc.caution = true;
    }
  }

  return turnoverPct;
}

function evaluateTop10Concentration(
  input: SniperRulesInput,
  top10Bps: number | null,
  acc: RuleAccumulator,
): void {
  if (top10Bps === null) return;
  const { coingecko, solanaMint, largestAccounts } = input;
  const liq1e8 = coingecko.liquidityUsd1e8;
  const top10SourceUrl =
    largestAccounts.top10ConcentrationBps !== null
      ? solanaMint.sourceUrl
      : coingecko.sourceUrl;

  if (top10Bps >= 7_500) {
    pushFlag(
      acc,
      'TOP10_CONCENTRATION_CRITICAL',
      'HIGH',
      'AUTHORITY',
      'Top-10 holder concentration >= 75.00% of total supply.',
      top10SourceUrl,
      formatBpsPercent(top10Bps),
    );
    acc.caution = true;
    return;
  }

  if (
    top10Bps >= 5_500 &&
    ((liq1e8 !== null && liq1e8 < DEEP_BLUECHIP_LIQUIDITY_1E8) ||
      !coingecko.gtVerified)
  ) {
    pushFlag(
      acc,
      'TOP10_CONCENTRATION_HIGH',
      'MEDIUM',
      'AUTHORITY',
      'Top-10 holder concentration >= 55.00% without deep verified liquidity.',
      top10SourceUrl,
      formatBpsPercent(top10Bps),
    );
    acc.caution = true;
  }
}

function evaluateMarketAndWash(
  input: SniperRulesInput,
  top10Bps: number | null,
  acc: RuleAccumulator,
): void {
  const isYoungPool = evaluateLiquidityAndAge(input, acc);
  const turnoverPct = evaluateWashSignals(input, acc);
  evaluateTop10Concentration(input, top10Bps, acc);

  if (
    isYoungPool &&
    turnoverPct !== null &&
    turnoverPct >= 1_000n &&
    (input.jupiter.roundTripLossBps ?? 0) >= 300
  ) {
    acc.blockRisk = true;
  }

  if (
    top10Bps !== null &&
    top10Bps >= 7_500 &&
    turnoverPct !== null &&
    turnoverPct >= 1_000n
  ) {
    acc.blockRisk = true;
  }
}

function evaluateXStockPegRules(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): void {
  const { xstock } = input;
  if (!xstock.isXStock) return;

  const pythUrl =
    xstock.referenceSourceUrl ?? 'https://hermes.pyth.network/v2/price_feeds';

  if (xstock.referenceStatus === 'STALE_OFF_HOURS') {
    const code =
      xstock.isMarketOpen === false
        ? 'NYSE_OFF_HOURS_STALE_NAV'
        : xstock.confidenceRatioBps !== null &&
            xstock.confidenceRatioBps > MAX_PYTH_CONFIDENCE_BPS
          ? 'EQUITY_REFERENCE_WIDE_CONFIDENCE'
          : 'EQUITY_REFERENCE_STALE';
    const observedValue =
      xstock.isMarketOpen === false
        ? 'NYSE/Nasdaq closed'
        : xstock.confidenceRatioBps !== null &&
            xstock.confidenceRatioBps > MAX_PYTH_CONFIDENCE_BPS
          ? `${xstock.confidenceRatioBps.toString()} bps conf`
          : `${xstock.ageSeconds ?? 0}s age`;
    pushFlag(
      acc,
      code,
      'MEDIUM',
      'XSTOCK_PEG',
      'Pyth equity reference feed is stale, off-hours, or wide-confidence.',
      pythUrl,
      observedValue,
    );
    acc.waitStaleNav = true;
  }

  if (
    (xstock.referenceStatus === 'FRESH' ||
      xstock.referenceStatus === 'STALE_OFF_HOURS') &&
    xstock.spreadBps !== null &&
    Math.abs(xstock.spreadBps) > MAX_XSTOCK_PEG_SPREAD_BPS
  ) {
    const sign = xstock.spreadBps >= 0 ? '+' : '';
    pushFlag(
      acc,
      'XSTOCK_PEG_DISLOCATION',
      'HIGH',
      'XSTOCK_PEG',
      'Computed Solana DEX price diverges > 150 bps from Pyth US equity reference.',
      pythUrl,
      `${sign}${xstock.spreadBps} bps`,
    );
    acc.waitStaleNav = true;
  }

  if (xstock.referenceStatus === 'UNAVAILABLE') {
    pushFlag(
      acc,
      'EQUITY_REFERENCE_UNAVAILABLE',
      'MEDIUM',
      'XSTOCK_PEG',
      'Pyth Hermes equity reference price unavailable; cannot verify off-chain NAV peg.',
      pythUrl,
      'UNAVAILABLE',
    );
    acc.caution = true;
  }
}

function evaluateUpstreamDegradation(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): void {
  if (input.solanaMint.degraded) {
    pushFlag(
      acc,
      'SOLANA_RPC_DEGRADED',
      'HIGH',
      'AUTHORITY',
      'Solana RPC mint account inspection failed or timed out.',
      input.solanaMint.sourceUrl,
      'RPC unavailable',
    );
    acc.caution = true;
  }
  if (input.coingecko.degraded) {
    pushFlag(
      acc,
      'COINGECKO_DEGRADED',
      'MEDIUM',
      'LIQUIDITY',
      'CoinGecko and GeckoTerminal telemetry cascade degraded.',
      input.coingecko.sourceUrl,
      'telemetry degraded',
    );
    acc.caution = true;
  }
}

const SEVERITY_WEIGHT: Readonly<Record<FlagSeverity, number>> = {
  CRITICAL: 40,
  HIGH: 25,
  MEDIUM: 15,
  INFO: 0,
};

function computeBaseRiskScore(
  verdict: GuardVerdict,
  flags: readonly RiskFlag[],
): number {
  const rawSum = flags.reduce(
    (sum, flag) => sum + SEVERITY_WEIGHT[flag.severity],
    0,
  );
  switch (verdict) {
    case 'NO_POOL':
      return flags.some((flag) => flag.code === 'MINT_NOT_FOUND') ? 100 : 75;
    case 'BLOCK_RISK':
      return Math.min(100, Math.max(80, rawSum));
    case 'WAIT_STALE_NAV':
      return Math.min(74, Math.max(45, rawSum + 30));
    case 'CAUTION':
      return Math.min(70, Math.max(25, rawSum + 10));
    case 'EXECUTE':
      return Math.min(20, rawSum);
  }
}

function uniqueReasonCodes(flags: readonly RiskFlag[]): string[] {
  if (flags.length === 0) return ['CLEAN_PASS'];
  const seen = new Set<string>();
  const codes: string[] = [];
  for (const flag of flags) {
    if (!seen.has(flag.code)) {
      seen.add(flag.code);
      codes.push(flag.code);
    }
  }
  return codes;
}

export async function evaluateSolanaSniperRules(
  input: SniperRulesInput,
): Promise<SniperEvaluationResult> {
  const acc: RuleAccumulator = {
    flags: [],
    blockRisk: false,
    waitStaleNav: false,
    caution: false,
  };

  const top10ConcentrationBps =
    input.largestAccounts.top10ConcentrationBps ??
    input.coingecko.top10FallbackBps;

  let baseVerdict: GuardVerdict;
  if (checkNoPoolGate(input, acc)) {
    baseVerdict = 'NO_POOL';
  } else {
    evaluateExitSimulation(input, acc);
    const hasRegulatedRwaExt = evaluateToken2022Extensions(input, acc);
    evaluateAuthorities(input, hasRegulatedRwaExt, acc);
    evaluateMarketAndWash(input, top10ConcentrationBps, acc);
    evaluateXStockPegRules(input, acc);
    evaluateUpstreamDegradation(input, acc);

    baseVerdict = acc.blockRisk
      ? 'BLOCK_RISK'
      : acc.waitStaleNav
        ? 'WAIT_STALE_NAV'
        : acc.caution
          ? 'CAUTION'
          : 'EXECUTE';
  }

  const baseRiskScore = computeBaseRiskScore(baseVerdict, acc.flags);
  const policyOut = await evaluatePolicyWithPorts({
    chain: 'solana',
    asset: input.mint,
    baseVerdict,
    baseRiskScore,
    flags: acc.flags,
    ...(input.scoringPolicy ? { scoringPolicy: input.scoringPolicy } : {}),
    ...(input.threatIntel ? { threatIntel: input.threatIntel } : {}),
  });

  return {
    verdict: policyOut.verdict,
    riskScore: policyOut.riskScore,
    reasonCodes: uniqueReasonCodes(acc.flags),
    flags: acc.flags,
    top10ConcentrationBps,
    threatHits: policyOut.threatHits,
  };
}
