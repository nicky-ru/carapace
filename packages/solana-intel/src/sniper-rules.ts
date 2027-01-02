import {
  type ScoringPolicyPort,
  type ThreatIntelPort,
  evaluatePolicyWithPorts,
} from '@carapace/agent-core';
import {
  type FlagCategory,
  type FlagSeverity,
  type GuardVerdict,
  type RiskFlag,
  TRANSIENT_UPSTREAM_DEGRADED_CODES,
  USDC_MINT,
  WSOL_MINT,
} from '@carapace/schemas';
import {
  SCALE_1E8,
  computeJupiterImpliedPrice1e8,
  computeLiquidityToFdvBps,
  computeSpotDivergenceBps,
  computeTradesPerTraderX100,
  computeTurnoverPct,
  formatBpsPercent,
  formatTurnoverX,
  formatUsdFrom1e8,
  parseAtomicBigInt,
} from './bigint-math.js';
import type { ParsedCoinGeckoTelemetry } from './coingecko-client.js';
import { classifyEquitySpreadBps } from './equity-spread.js';
import type { SecurityIdentityFailure } from './instrument-eligibility.js';
import type { ParsedJupiterRoundTrip } from './jupiter-v2.js';
import {
  PINNED_SETTLEMENT_MINTS,
  type RegulatedIssuer,
  USDT_MINT,
  resolveRegulatedIssuer,
  verifyIssuerRoles,
} from './rwa-registry.js';
import {
  type ParsedLargestAccounts,
  type ParsedSolanaMintAccount,
  SPL_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from './solana-rpc.js';
import type { EvaluatedXStockEquity } from './xstock-equity.js';

type JupiterOrderStatus =
  | 'VALID'
  | 'NO_ROUTE'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT_OR_DEGRADED';

type JupiterWithStatus = ParsedJupiterRoundTrip & {
  readonly entryStatus?: JupiterOrderStatus | undefined;
  readonly exitStatus?: JupiterOrderStatus | undefined;
};

type EquityTradingStatus =
  | 'CONFIRMED_OPEN_UNHALTED'
  | 'CONFIRMED_CLOSED'
  | 'CONFIRMED_HALTED'
  | 'UNVERIFIED';

interface EquityExecutionEvidenceLike {
  readonly tradingStatus?: EquityTradingStatus | undefined;
  readonly confirmedHalted?: boolean | undefined;
  readonly issuerOpenNow?: boolean | null | undefined;
}

type XStockWithEvidence = EvaluatedXStockEquity & {
  readonly executionEvidence?: EquityExecutionEvidenceLike | undefined;
};

const TRANSIENT_INFRA_FLAG_CODES: ReadonlySet<string> = new Set(
  TRANSIENT_UPSTREAM_DEGRADED_CODES,
);
const NO_POOL_ONLY_FLAG_CODES: ReadonlySet<string> = new Set([
  'MINT_NOT_FOUND',
  'NO_ACTIVE_POOL',
  'NO_ENTRY_ROUTE',
]);

const CRITICAL_THIN_LIQUIDITY_1E8 = 10_000n * SCALE_1E8;
const THIN_LIQUIDITY_1E8 = 50_000n * SCALE_1E8;
const DEEP_BLUECHIP_LIQUIDITY_1E8 = 500_000n * SCALE_1E8;
const PAPER_FDV_CRITICAL_FLOOR_1E8 = 500_000n * SCALE_1E8;

export interface SniperRulesInput {
  readonly settlementBlock?: string | undefined;
  readonly replay?: boolean;
  readonly neutral?: boolean;
  readonly disabled?: boolean;
  readonly held?: ParsedSolanaMintAccount | undefined;
  readonly securityIdentityFailure?: SecurityIdentityFailure | undefined;
  readonly mint: string;
  readonly inputMint: string;
  readonly amountAtomic: string;
  readonly maxSlippageBps: number;
  readonly solanaMint: ParsedSolanaMintAccount;
  readonly largestAccounts: ParsedLargestAccounts;
  readonly coingecko: ParsedCoinGeckoTelemetry;
  readonly jupiter: ParsedJupiterRoundTrip;
  readonly xstock: EvaluatedXStockEquity;
  readonly xstockSourceUrl?: string | undefined;
  readonly listedRwaMints?: ReadonlySet<string> | undefined;
  readonly scoringPolicy?: ScoringPolicyPort | undefined;
  readonly threatIntel?: ThreatIntelPort | undefined;
}

export interface SniperEvaluationResult {
  readonly verdict: GuardVerdict;
  readonly riskScore: number;
  readonly reasonCodes: readonly string[];
  readonly flags: readonly RiskFlag[];
  readonly top10ConcentrationBps: number | null;
  readonly spotDivergenceBps: number | null;
  readonly threatHits: number;
}

interface WeightedFlagEntry {
  readonly flag: RiskFlag;
  readonly weight: number;
}

interface RuleAccumulator {
  readonly entries: WeightedFlagEntry[];
  blockRisk: boolean;
  waitStaleNav: boolean;
  caution: boolean;
}

function pushFlag(
  acc: RuleAccumulator,
  params: {
    readonly code: string;
    readonly severity: FlagSeverity;
    readonly category: FlagCategory;
    readonly message: string;
    readonly sourceUrl: string;
    readonly observedValue: string;
    readonly weight: number;
  },
): void {
  acc.entries.push({
    flag: {
      code: params.code,
      severity: params.severity,
      category: params.category,
      message: params.message,
      sourceUrl: params.sourceUrl,
      observedValue: params.observedValue,
    },
    weight: params.weight,
  });
}

interface NoPoolState {
  readonly noPoolEvidence: boolean;
  readonly noEntryRoute: boolean;
}

function describeNonMintAccount(solanaMint: ParsedSolanaMintAccount): {
  readonly message: string;
  readonly observedValue: string;
} {
  if (solanaMint.accountOwner === SYSTEM_PROGRAM_ID) {
    return {
      message:
        'Account exists on Solana RPC as a System Program account (wallet), not an SPL Token or Token-2022 mint.',
      observedValue: 'system account (not a mint)',
    };
  }
  if (
    solanaMint.accountOwner === SPL_TOKEN_PROGRAM_ID ||
    solanaMint.accountOwner === TOKEN_2022_PROGRAM_ID
  ) {
    if (solanaMint.accountType === 'mint') {
      return {
        message:
          'Account is owned by a Solana token program but is an uninitialized mint, not an active SPL Token or Token-2022 mint.',
        observedValue: 'uninitialized mint',
      };
    }
    if (solanaMint.accountType !== null) {
      return {
        message: `Account exists on Solana RPC as an SPL Token ${solanaMint.accountType}, not a token mint.`,
        observedValue: `token ${solanaMint.accountType} (not a mint)`,
      };
    }
    return {
      message:
        'Account is owned by a Solana token program but does not contain a valid SPL Token or Token-2022 mint.',
      observedValue: 'invalid token program account (not a mint)',
    };
  }
  const ownerLabel = solanaMint.accountOwner ?? 'unknown';
  return {
    message: `Account exists on Solana RPC (owner ${ownerLabel}) and is not an SPL Token or Token-2022 mint.`,
    observedValue: solanaMint.accountType
      ? `${solanaMint.accountType} (not a mint)`
      : `non-mint account (owner ${ownerLabel})`,
  };
}

function checkAccountPresenceGate(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): 'MINT_NOT_FOUND' | 'NOT_A_TOKEN_MINT' | 'OK' {
  if (!input.solanaMint.exists && !input.solanaMint.degraded) {
    pushFlag(acc, {
      code: 'MINT_NOT_FOUND',
      severity: 'CRITICAL',
      category: 'AUTHORITY',
      message: 'Solana mint account does not exist on-chain.',
      sourceUrl: input.solanaMint.sourceUrl,
      observedValue: 'account missing',
      weight: 100,
    });
    return 'MINT_NOT_FOUND';
  }

  if (
    input.solanaMint.exists &&
    !input.solanaMint.isMint &&
    !input.solanaMint.degraded
  ) {
    const desc = describeNonMintAccount(input.solanaMint);
    pushFlag(acc, {
      code: 'NOT_A_TOKEN_MINT',
      severity: 'CRITICAL',
      category: 'AUTHORITY',
      message: desc.message,
      sourceUrl: input.solanaMint.sourceUrl,
      observedValue: desc.observedValue,
      weight: 100,
    });
    acc.blockRisk = true;
    return 'NOT_A_TOKEN_MINT';
  }

  return 'OK';
}

function evaluateZeroSupplyMint(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): void {
  // Native SOL (WSOL) and pinned settlement majors (USDC/USDT) must not be
  // blocked for zero mint supply on sell/exit flows.
  if (
    input.solanaMint.isMint &&
    !input.solanaMint.degraded &&
    !PINNED_SETTLEMENT_MINTS.has(input.mint) &&
    input.solanaMint.supplyBigInt === 0n
  ) {
    pushFlag(acc, {
      code: 'ZERO_SUPPLY_MINT',
      severity: 'CRITICAL',
      category: 'AUTHORITY',
      message:
        'Solana mint reports zero total supply on-chain; concentration math skipped cleanly.',
      sourceUrl: input.solanaMint.sourceUrl,
      observedValue: '0 supply',
      weight: 100,
    });
    acc.blockRisk = true;
  }
}

function detectNoPoolState(input: SniperRulesInput): NoPoolState {
  const jupiter = input.jupiter as JupiterWithStatus;
  const noPoolEvidence =
    !input.coingecko.degraded &&
    (input.coingecko.poolCount === 0 ||
      input.coingecko.liquidityUsd1e8 === 0n ||
      input.coingecko.notFound);
  const noEntryRoute =
    !jupiter.entryRouteAvailable &&
    jupiter.entryStatus !== 'INVALID_RESPONSE' &&
    jupiter.entryStatus !== 'TIMEOUT_OR_DEGRADED' &&
    !jupiter.degraded;
  return { noPoolEvidence, noEntryRoute };
}

function pushNoPoolFlags(
  input: SniperRulesInput,
  state: NoPoolState,
  acc: RuleAccumulator,
): void {
  if (state.noPoolEvidence && state.noEntryRoute) {
    pushFlag(acc, {
      code: 'NO_ACTIVE_POOL',
      severity: 'CRITICAL',
      category: 'LIQUIDITY',
      message: input.solanaMint.isMint
        ? 'Mint exists on Solana RPC with 0 active DEX liquidity pools.'
        : '0 active DEX liquidity pools found (Solana RPC mint inspection unavailable).',
      sourceUrl: input.coingecko.sourceUrl,
      observedValue: '0 pools',
      weight: 100,
    });
    pushFlag(acc, {
      code: 'NO_ENTRY_ROUTE',
      severity: 'CRITICAL',
      category: 'EXIT_SIM',
      message:
        'Jupiter Swap V2 /order returned no executable entry route for requested amount.',
      sourceUrl: input.jupiter.sourceUrl,
      observedValue: '0 entry routes',
      weight: 100,
    });
    return;
  }

  if (state.noEntryRoute) {
    pushFlag(acc, {
      code: 'NO_ENTRY_ROUTE',
      severity: 'CRITICAL',
      category: 'EXIT_SIM',
      message:
        'Jupiter Swap V2 /order returned no executable entry route (empty tx, errorCode, or 0 outAmount).',
      sourceUrl: input.jupiter.sourceUrl,
      observedValue: '0 entry routes',
      weight: 100,
    });
  }
}

function evaluateSpotDivergence(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): number | null {
  const { jupiter, coingecko, solanaMint } = input;
  const inputAmountBigInt = parseAtomicBigInt(input.amountAtomic);
  const isUsdInput =
    input.inputMint === USDC_MINT || input.inputMint === USDT_MINT;
  const inputUsd1e8 =
    jupiter.entryInUsdValue1e8 ??
    (isUsdInput && inputAmountBigInt !== null
      ? inputAmountBigInt * 100n
      : null);
  const entryOutBigInt = parseAtomicBigInt(jupiter.entryOutAmountAtomic);

  if (
    inputUsd1e8 === null ||
    entryOutBigInt === null ||
    coingecko.priceUsd1e8 === null
  ) {
    return null;
  }

  const jupImplied1e8 = computeJupiterImpliedPrice1e8(
    inputUsd1e8,
    entryOutBigInt,
    solanaMint.decimals,
  );
  if (jupImplied1e8 === null) return null;

  const spotDiffBps = computeSpotDivergenceBps(
    jupImplied1e8,
    coingecko.priceUsd1e8,
  );
  if (spotDiffBps === null) return null;

  if (spotDiffBps > 1_500) {
    pushFlag(acc, {
      code: 'SPOT_EXECUTION_DIVERGENCE_CRITICAL',
      severity: 'CRITICAL',
      category: 'EXIT_SIM',
      message:
        'Jupiter implied entry execution price diverges > 1,500 bps from the market spot price.',
      sourceUrl: jupiter.sourceUrl,
      observedValue: `${spotDiffBps} bps vs spot`,
      weight: 80,
    });
    acc.blockRisk = true;
  } else if (spotDiffBps > 500) {
    pushFlag(acc, {
      code: 'SPOT_EXECUTION_DIVERGENCE',
      severity: 'HIGH',
      category: 'EXIT_SIM',
      message:
        'Jupiter implied entry execution price diverges > 500 bps from the market spot price.',
      sourceUrl: jupiter.sourceUrl,
      observedValue: `${spotDiffBps} bps vs spot`,
      weight: 35,
    });
    acc.caution = true;
  } else if (spotDiffBps > 200) {
    pushFlag(acc, {
      code: 'SPOT_EXECUTION_DIVERGENCE',
      severity: 'MEDIUM',
      category: 'EXIT_SIM',
      message:
        'Jupiter implied entry execution price diverges > 200 bps from the market spot price.',
      sourceUrl: jupiter.sourceUrl,
      observedValue: `${spotDiffBps} bps vs spot`,
      weight: 15,
    });
    acc.caution = true;
  }

  return spotDiffBps;
}

function evaluateExitSimulation(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): number | null {
  const jupiter = input.jupiter as JupiterWithStatus;
  const { entryStatus, exitStatus } = jupiter;

  if (entryStatus === 'INVALID_RESPONSE') {
    pushFlag(acc, {
      code: 'JUPITER_QUOTE_INVALID',
      severity: 'MEDIUM',
      category: 'EXIT_SIM',
      message: 'Jupiter Swap V2 entry quote failed response validation.',
      sourceUrl: jupiter.sourceUrl,
      observedValue: 'invalid entry quote',
      weight: 20,
    });
    acc.caution = true;
    return null;
  }

  if (exitStatus === 'INVALID_RESPONSE') {
    pushFlag(acc, {
      code: 'JUPITER_QUOTE_INVALID',
      severity: 'MEDIUM',
      category: 'EXIT_SIM',
      message: 'Jupiter Swap V2 reverse exit quote failed response validation.',
      sourceUrl: jupiter.sourceUrl,
      observedValue: 'invalid reverse quote',
      weight: 20,
    });
    acc.caution = true;
  } else if (
    jupiter.entryRouteAvailable &&
    !jupiter.exitRouteAvailable &&
    (exitStatus === 'NO_ROUTE' ||
      (exitStatus === undefined && !jupiter.degraded))
  ) {
    pushFlag(acc, {
      code: 'NO_EXIT_ROUTE',
      severity: 'CRITICAL',
      category: 'EXIT_SIM',
      message:
        'Jupiter Swap V2 entry succeeded, but round-trip exit returned zero sell routes (honeypot trap).',
      sourceUrl: jupiter.sourceUrl,
      observedValue: '0 exit routes',
      weight: 100,
    });
    acc.blockRisk = true;
  } else if (
    exitStatus === 'TIMEOUT_OR_DEGRADED' ||
    entryStatus === 'TIMEOUT_OR_DEGRADED' ||
    jupiter.degraded
  ) {
    pushFlag(acc, {
      code: 'JUPITER_QUOTE_TIMEOUT',
      severity: 'MEDIUM',
      category: 'EXIT_SIM',
      message:
        'Jupiter Swap V2 /order simulation timed out or was rate-limited.',
      sourceUrl: jupiter.sourceUrl,
      observedValue: 'timeout / rate-limited',
      weight: 20,
    });
    acc.caution = true;
  }

  const lossBps = jupiter.roundTripLossBps;
  if (lossBps !== null) {
    const highThreshold = Math.max(input.maxSlippageBps * 2, 200);
    if (lossBps > 1_500) {
      pushFlag(acc, {
        code: 'HIGH_SLIPPAGE_CRITICAL',
        severity: 'CRITICAL',
        category: 'EXIT_SIM',
        message:
          'Round-trip entry+exit simulation loses > 15.00% of principal.',
        sourceUrl: jupiter.sourceUrl,
        observedValue: `${formatBpsPercent(lossBps)} (${lossBps} bps)`,
        weight: 85,
      });
      acc.blockRisk = true;
    } else if (lossBps >= 200 || lossBps > highThreshold) {
      pushFlag(acc, {
        code: 'HIGH_SLIPPAGE',
        severity: 'HIGH',
        category: 'EXIT_SIM',
        message:
          'Round-trip entry+exit simulation incurs elevated slippage/fee friction (200-1500 bps).',
        sourceUrl: jupiter.sourceUrl,
        observedValue: `${formatBpsPercent(lossBps)} (${lossBps} bps)`,
        weight: 40,
      });
      acc.caution = true;
    } else if (lossBps > input.maxSlippageBps) {
      pushFlag(acc, {
        code: 'HIGH_SLIPPAGE',
        severity: 'MEDIUM',
        category: 'EXIT_SIM',
        message:
          'Round-trip slippage exceeds requested maxSlippageBps policy tolerance.',
        sourceUrl: jupiter.sourceUrl,
        observedValue: `${formatBpsPercent(lossBps)} (${lossBps} bps)`,
        weight: 20,
      });
      acc.caution = true;
    }
  }

  return evaluateSpotDivergence(input, acc);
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
    pushFlag(acc, {
      code: 'TOKEN2022_EXCESSIVE_TRANSFER_FEE',
      severity: 'CRITICAL',
      category: 'TOKEN_2022',
      message:
        'Token-2022 transferFeeConfig imposes an excessive fee > 500 bps.',
      sourceUrl,
      observedValue: `${feeBps} bps`,
      weight: 85,
    });
    acc.blockRisk = true;
  } else if (feeBps > 100) {
    pushFlag(acc, {
      code: 'TOKEN2022_TRANSFER_FEE_PRESENT',
      severity: 'HIGH',
      category: 'TOKEN_2022',
      message:
        'Token-2022 transferFeeConfig deducts a significant transfer fee (101-500 bps).',
      sourceUrl,
      observedValue: `${feeBps} bps`,
      weight: 40,
    });
    acc.caution = true;
  } else if (feeBps > 0) {
    pushFlag(acc, {
      code: 'TOKEN2022_TRANSFER_FEE_PRESENT',
      severity: 'MEDIUM',
      category: 'TOKEN_2022',
      message:
        'Token-2022 transferFeeConfig deducts a transfer fee (1-100 bps).',
      sourceUrl,
      observedValue: `${feeBps} bps`,
      weight: 20,
    });
    acc.caution = true;
  }

  if (mutable) {
    pushFlag(acc, {
      code: 'TOKEN2022_MUTABLE_TRANSFER_FEE',
      severity: 'MEDIUM',
      category: 'TOKEN_2022',
      message:
        'Token-2022 transferFeeConfigAuthority remains mutable and can raise transfer fees.',
      sourceUrl,
      observedValue: feeBps > 0 ? `mutable (${feeBps} bps)` : '0 bps (mutable)',
      weight: 25,
    });
    acc.caution = true;
    if (feeBps > 100 && (roundTripLossBps ?? 0) >= 500) {
      acc.blockRisk = true;
    }
  }
}

function evaluatePermanentDelegateExtension(
  delegate: string | number | boolean | null | undefined,
  verifiedRwa: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): boolean {
  if (delegate === null || delegate === undefined) return false;
  const delegateStr = String(delegate);
  if (verifiedRwa) {
    return true;
  }
  pushFlag(acc, {
    code: 'TOKEN2022_PERMANENT_DELEGATE',
    severity: 'CRITICAL',
    category: 'TOKEN_2022',
    message:
      'Active Token-2022 permanentDelegate can seize or burn tokens from any holder.',
    sourceUrl,
    observedValue: delegateStr,
    weight: 90,
  });
  acc.blockRisk = true;
  return false;
}

function evaluateConfidentialMintExtension(
  details: Readonly<Record<string, string | number | boolean | null>>,
  verifiedRwa: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): boolean {
  const autoApprove = details.autoApproveNewAccounts === true;

  if (verifiedRwa && !autoApprove) {
    return true;
  }

  if (!autoApprove) {
    pushFlag(acc, {
      code: 'TOKEN2022_CONFIDENTIAL_TRANSFER_GATED',
      severity: 'HIGH',
      category: 'TOKEN_2022',
      message:
        'Token-2022 confidentialTransferMint requires manual account approval (autoApproveNewAccounts=false).',
      sourceUrl,
      observedValue: 'autoApprove=false',
      weight: 40,
    });
  } else {
    pushFlag(acc, {
      code: 'TOKEN2022_CONFIDENTIAL_TRANSFER',
      severity: 'MEDIUM',
      category: 'TOKEN_2022',
      message:
        'Token-2022 confidentialTransferMint masks transfer amounts and balances.',
      sourceUrl,
      observedValue: 'autoApprove=true',
      weight: 25,
    });
  }
  acc.caution = true;
  return false;
}

function evaluatePausableExtension(
  details: Readonly<Record<string, string | number | boolean | null>>,
  verifiedRwa: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): boolean {
  if (details.paused === true) {
    pushFlag(acc, {
      code: 'TOKEN2022_MINT_PAUSED',
      severity: 'CRITICAL',
      category: 'TOKEN_2022',
      message:
        'Token-2022 pausableConfig reports all transfers are actively paused on-chain.',
      sourceUrl,
      observedValue: 'paused=true',
      weight: 100,
    });
    acc.blockRisk = true;
    return false;
  }

  const authority =
    typeof details.authority === 'string' ? details.authority : null;
  if (authority === null) return false;
  if (verifiedRwa) {
    return true;
  }

  pushFlag(acc, {
    code: 'TOKEN2022_PAUSABLE_AUTHORITY',
    severity: 'MEDIUM',
    category: 'TOKEN_2022',
    message: 'Token-2022 pausable authority is configured.',
    sourceUrl,
    observedValue: 'pausable (unpaused)',
    weight: 20,
  });
  acc.caution = true;
  return false;
}

function evaluateDefaultAccountStateExtension(
  accountState: unknown,
  verifiedRwa: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): void {
  if (accountState !== 'frozen') return;
  const isCanonical = verifiedRwa;
  pushFlag(acc, {
    code: 'TOKEN2022_DEFAULT_FROZEN',
    severity: isCanonical ? 'MEDIUM' : 'CRITICAL',
    category: 'TOKEN_2022',
    message:
      'Token-2022 defaultAccountState freezes newly created token accounts.',
    sourceUrl,
    observedValue: 'frozen',
    weight: isCanonical ? 20 : 85,
  });
  if (isCanonical) {
    acc.caution = true;
  } else {
    acc.blockRisk = true;
  }
}

function evaluateMintCloseExtension(
  closeAuthority: unknown,
  issuer: RegulatedIssuer | null,
  verifiedRwa: boolean,
  sourceUrl: string,
  acc: RuleAccumulator,
): boolean {
  if (typeof closeAuthority !== 'string') return false;
  if (verifiedRwa && issuer?.authorities.has(closeAuthority)) {
    return true;
  }
  pushFlag(acc, {
    code: 'TOKEN2022_MINT_CLOSEABLE',
    severity: 'MEDIUM',
    category: 'TOKEN_2022',
    message: 'Token-2022 mintCloseAuthority remains active.',
    sourceUrl,
    observedValue: closeAuthority,
    weight: 15,
  });
  acc.caution = true;
  return false;
}

function evaluateSingleToken2022Extension(
  ext: ParsedSolanaMintAccount['token2022Extensions'][number],
  issuer: RegulatedIssuer | null,
  verifiedRwa: boolean,
  sourceUrl: string,
  roundTripLossBps: number | null,
  acc: RuleAccumulator,
): boolean {
  switch (ext.type) {
    case 'nonTransferable':
      pushFlag(acc, {
        code: 'TOKEN2022_NON_TRANSFERABLE',
        severity: 'CRITICAL',
        category: 'TOKEN_2022',
        message:
          'Token-2022 nonTransferable extension prevents user transfers.',
        sourceUrl,
        observedValue: 'nonTransferable=true',
        weight: 100,
      });
      acc.blockRisk = true;
      return false;
    case 'permanentDelegate':
      return evaluatePermanentDelegateExtension(
        ext.details.delegate,
        verifiedRwa,
        sourceUrl,
        acc,
      );
    case 'transferHook':
      if (ext.details.programId !== null && ext.details.active === true) {
        pushFlag(acc, {
          code: 'TOKEN2022_TRANSFER_HOOK',
          severity: 'CRITICAL',
          category: 'TOKEN_2022',
          message:
            'Active Token-2022 transferHook executes arbitrary external program logic on every transfer.',
          sourceUrl,
          observedValue: String(ext.details.programId),
          weight: 85,
        });
        acc.blockRisk = true;
      }
      return false;
    case 'transferFeeConfig':
      evaluateTransferFeeExtension(
        ext.details,
        sourceUrl,
        roundTripLossBps,
        acc,
      );
      return false;
    case 'defaultAccountState':
      evaluateDefaultAccountStateExtension(
        ext.details.accountState,
        verifiedRwa,
        sourceUrl,
        acc,
      );
      return false;
    case 'confidentialTransferMint':
      return evaluateConfidentialMintExtension(
        ext.details,
        verifiedRwa,
        sourceUrl,
        acc,
      );
    case 'confidentialTransferFeeConfig':
      if (!verifiedRwa) {
        pushFlag(acc, {
          code: 'TOKEN2022_CONFIDENTIAL_TRANSFER',
          severity: 'MEDIUM',
          category: 'TOKEN_2022',
          message:
            'Token-2022 confidentialTransferFeeConfig is enabled on mint.',
          sourceUrl,
          observedValue: 'confidentialFeeConfig',
          weight: 25,
        });
        acc.caution = true;
      }
      return false;
    case 'pausableConfig':
    case 'pausable':
      return evaluatePausableExtension(
        ext.details,
        verifiedRwa,
        sourceUrl,
        acc,
      );
    case 'mintCloseAuthority':
      return evaluateMintCloseExtension(
        ext.details.closeAuthority,
        issuer,
        verifiedRwa,
        sourceUrl,
        acc,
      );
    case 'scaledUiAmountConfig':
      pushFlag(acc, {
        code: 'TOKEN2022_SCALED_UI_AMOUNT',
        severity: 'INFO',
        category: 'TOKEN_2022',
        message:
          'Token-2022 scaledUiAmountConfig multiplier decoded for UI/corporate-action scaling.',
        sourceUrl,
        observedValue: String(
          ext.details.newMultiplier ?? ext.details.multiplier ?? 'active',
        ),
        weight: 0,
      });
      return false;
    default:
      return false;
  }
}

interface RwaClassification {
  readonly issuer: RegulatedIssuer | null;
  readonly verified: boolean;
}

function classifyVerifiedRwa(input: SniperRulesInput): RwaClassification {
  const issuer = resolveRegulatedIssuer(input.mint, input.listedRwaMints);
  const verified =
    !!issuer && verifyIssuerRoles(issuer, input.solanaMint, input.replay);
  return { issuer, verified };
}

function evaluateToken2022Extensions(
  input: SniperRulesInput,
  issuer: RegulatedIssuer | null,
  verifiedRwa: boolean,
  acc: RuleAccumulator,
): boolean {
  const { solanaMint, jupiter } = input;
  let hasRegulatedRwaExtension = false;

  for (const ext of solanaMint.token2022Extensions) {
    if (
      evaluateSingleToken2022Extension(
        ext,
        issuer,
        verifiedRwa,
        solanaMint.sourceUrl,
        jupiter.roundTripLossBps,
        acc,
      )
    ) {
      hasRegulatedRwaExtension = true;
    }
  }

  return hasRegulatedRwaExtension;
}

function pushNonCanonicalAuthorityFlag(params: {
  readonly code: 'MINT_AUTHORITY_ACTIVE' | 'FREEZE_AUTHORITY_ACTIVE';
  readonly message: string;
  readonly observedValue: string;
  readonly sourceUrl: string;
  readonly isThinOrUnverified: boolean;
  readonly highWeight: number;
  readonly acc: RuleAccumulator;
}): void {
  pushFlag(params.acc, {
    code: params.code,
    severity: params.isThinOrUnverified ? 'CRITICAL' : 'HIGH',
    category: 'AUTHORITY',
    message: params.message,
    sourceUrl: params.sourceUrl,
    observedValue: params.observedValue,
    weight: params.isThinOrUnverified ? 75 : params.highWeight,
  });
  if (params.isThinOrUnverified) {
    params.acc.blockRisk = true;
  } else {
    params.acc.caution = true;
  }
}

function evaluateAuthorities(
  input: SniperRulesInput,
  regulated: RwaClassification,
  hasRegulatedRwaExtension: boolean,
  acc: RuleAccumulator,
): boolean {
  const { solanaMint, coingecko } = input;
  if (solanaMint.degraded && regulated.issuer) return false;
  const mintAuthActive = solanaMint.degraded
    ? coingecko.mintAuthorityHint === true
    : solanaMint.mintAuthorityActive;
  const freezeAuthActive = solanaMint.degraded
    ? coingecko.freezeAuthorityHint === true
    : solanaMint.freezeAuthorityActive;

  const isExpectedRegulated = regulated.verified;
  const isPinnedMintAuth = isExpectedRegulated && mintAuthActive;
  const isPinnedFreezeAuth = isExpectedRegulated && freezeAuthActive;

  if (
    isExpectedRegulated &&
    (isPinnedMintAuth || isPinnedFreezeAuth || hasRegulatedRwaExtension)
  ) {
    const capabilities = [
      isPinnedMintAuth ? 'mintAuthority' : null,
      isPinnedFreezeAuth ? 'freezeAuthority' : null,
      hasRegulatedRwaExtension ? 'token2022RwaControls' : null,
    ]
      .filter((item): item is string => item !== null)
      .join(', ');
    pushFlag(acc, {
      code: 'REGULATED_RWA_AUTHORITY',
      severity: 'INFO',
      category: 'AUTHORITY',
      message:
        'Issuer membership, expected mint and compliance authorities verified.',
      sourceUrl: solanaMint.sourceUrl,
      observedValue: capabilities,
      weight: 0,
    });
  }

  const isThinOrUnverified =
    (coingecko.liquidityUsd1e8 !== null &&
      coingecko.liquidityUsd1e8 < THIN_LIQUIDITY_1E8) ||
    (!input.neutral && !coingecko.gtVerified);

  let hasActiveNonCanonicalAuth = false;

  if (mintAuthActive && !isPinnedMintAuth) {
    hasActiveNonCanonicalAuth = true;
    pushNonCanonicalAuthorityFlag({
      code: 'MINT_AUTHORITY_ACTIVE',
      message:
        'Mint authority is not renounced; issuer can mint arbitrary supply.',
      observedValue: 'mintAuthority active',
      sourceUrl: solanaMint.sourceUrl,
      isThinOrUnverified,
      highWeight: 35,
      acc,
    });
  }

  if (freezeAuthActive && !isPinnedFreezeAuth) {
    hasActiveNonCanonicalAuth = true;
    pushNonCanonicalAuthorityFlag({
      code: 'FREEZE_AUTHORITY_ACTIVE',
      message:
        'Freeze authority is active; issuer can freeze holder token accounts.',
      observedValue: 'freezeAuthority active',
      sourceUrl: solanaMint.sourceUrl,
      isThinOrUnverified,
      highWeight: 40,
      acc,
    });
  }

  return hasActiveNonCanonicalAuth;
}

function evaluateLiquidityAndAge(
  input: SniperRulesInput,
  hasActiveNonCanonicalAuth: boolean,
  hasWashTurnover: boolean,
  acc: RuleAccumulator,
): { readonly hasThinLiquidity: boolean; readonly isImmaturePool: boolean } {
  const { coingecko } = input;
  const liq1e8 = coingecko.liquidityUsd1e8;
  const fdv1e8 = coingecko.fdvUsd1e8;
  const isDeepVerifiedBluechip =
    coingecko.gtVerified &&
    liq1e8 !== null &&
    liq1e8 >= DEEP_BLUECHIP_LIQUIDITY_1E8;

  let hasThinLiquidity = false;
  if (liq1e8 !== null && liq1e8 < CRITICAL_THIN_LIQUIDITY_1E8) {
    hasThinLiquidity = true;
    pushFlag(acc, {
      code: 'THIN_LIQUIDITY_CRITICAL',
      severity: 'CRITICAL',
      category: 'LIQUIDITY',
      message: 'Aggregate pool liquidity is below $10,000 critical threshold.',
      sourceUrl: coingecko.sourceUrl,
      observedValue: formatUsdFrom1e8(liq1e8),
      weight: 80,
    });
    acc.blockRisk = true;
  } else if (liq1e8 !== null && liq1e8 < THIN_LIQUIDITY_1E8) {
    hasThinLiquidity = true;
    pushFlag(acc, {
      code: 'THIN_LIQUIDITY',
      severity: 'HIGH',
      category: 'LIQUIDITY',
      message: 'Aggregate pool liquidity is below $50,000 threshold.',
      sourceUrl: coingecko.sourceUrl,
      observedValue: formatUsdFrom1e8(liq1e8),
      weight: 35,
    });
    acc.caution = true;
  }

  if (
    !isDeepVerifiedBluechip &&
    liq1e8 !== null &&
    fdv1e8 !== null &&
    fdv1e8 > 0n
  ) {
    const liqToFdvBps = computeLiquidityToFdvBps(liq1e8, fdv1e8);
    if (
      liqToFdvBps !== null &&
      liqToFdvBps < 10 &&
      fdv1e8 >= PAPER_FDV_CRITICAL_FLOOR_1E8
    ) {
      pushFlag(acc, {
        code: 'PAPER_LIQUIDITY_FDV_CRITICAL',
        severity: 'CRITICAL',
        category: 'LIQUIDITY',
        message:
          'Pool depth is < 0.10% of FDV with FDV >= $500,000 (critical paper valuation mismatch).',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${formatBpsPercent(liqToFdvBps)} depth/FDV`,
        weight: 75,
      });
      acc.blockRisk = true;
    } else if (liqToFdvBps !== null && liqToFdvBps < 50) {
      pushFlag(acc, {
        code: 'PAPER_LIQUIDITY_FDV_MISMATCH',
        severity: 'HIGH',
        category: 'LIQUIDITY',
        message:
          'Pool depth is < 0.50% of FDV, indicating thin paper valuation.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${formatBpsPercent(liqToFdvBps)} depth/FDV`,
        weight: 35,
      });
      acc.caution = true;
    } else if (liqToFdvBps !== null && liqToFdvBps < 100) {
      pushFlag(acc, {
        code: 'PAPER_LIQUIDITY_FDV_MISMATCH',
        severity: 'MEDIUM',
        category: 'LIQUIDITY',
        message: 'Pool depth is < 1.00% of FDV.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${formatBpsPercent(liqToFdvBps)} depth/FDV`,
        weight: 15,
      });
      acc.caution = true;
    }
  }

  let isImmaturePool = false;
  const age = coingecko.poolAgeHours;
  if (age !== null) {
    if (age < 1 && (hasActiveNonCanonicalAuth || hasWashTurnover)) {
      isImmaturePool = true;
      pushFlag(acc, {
        code: 'POOL_AGE_FRESH_TRAP',
        severity: 'CRITICAL',
        category: 'LIQUIDITY',
        message:
          'Primary pool is < 1 hour old paired with active authority or wash turnover.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${age.toFixed(1)}h`,
        weight: 75,
      });
      acc.blockRisk = true;
    } else if (age < 6) {
      isImmaturePool = true;
      pushFlag(acc, {
        code: 'POOL_AGE_IMMATURE',
        severity: 'HIGH',
        category: 'LIQUIDITY',
        message: 'Primary liquidity pool is younger than 6 hours.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${age.toFixed(1)}h`,
        weight: 35,
      });
      acc.caution = true;
    } else if (age < 24) {
      isImmaturePool = true;
      pushFlag(acc, {
        code: 'POOL_AGE_IMMATURE',
        severity: 'MEDIUM',
        category: 'LIQUIDITY',
        message: 'Primary liquidity pool is younger than 24 hours.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${age.toFixed(1)}h`,
        weight: 15,
      });
      acc.caution = true;
    }
  }

  if (coingecko.gtScore !== null) {
    if (coingecko.gtScore < 20) {
      pushFlag(acc, {
        code: 'LOW_GT_SCORE',
        severity: 'HIGH',
        category: 'LIQUIDITY',
        message: 'GeckoTerminal security score is critically low (< 20).',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${coingecko.gtScore.toFixed(1)}/100`,
        weight: 35,
      });
      acc.caution = true;
    } else if (coingecko.gtScore < 40) {
      pushFlag(acc, {
        code: 'LOW_GT_SCORE',
        severity: 'MEDIUM',
        category: 'LIQUIDITY',
        message: 'GeckoTerminal security score is below 40.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${coingecko.gtScore.toFixed(1)}/100`,
        weight: 15,
      });
      acc.caution = true;
    }
  }

  return { hasThinLiquidity, isImmaturePool };
}

function evaluateWashSignals(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): { readonly hasWashTurnover: boolean; readonly hasBotRatio: boolean } {
  const { coingecko } = input;
  const liq1e8 = coingecko.liquidityUsd1e8;
  const vol1e8 = coingecko.volume24h1e8;

  const turnoverPct =
    liq1e8 !== null && vol1e8 !== null
      ? computeTurnoverPct(vol1e8, liq1e8)
      : null;

  let hasWashTurnover = false;
  if (turnoverPct !== null && turnoverPct > 2_500n) {
    hasWashTurnover = true;
    pushFlag(acc, {
      code: 'WASH_VOLUME_TURNOVER_EXTREME',
      severity: 'HIGH',
      category: 'WASH_TRADING',
      message: '24h trading volume exceeds 25x pool liquidity.',
      sourceUrl: coingecko.sourceUrl,
      observedValue: formatTurnoverX(turnoverPct),
      weight: 40,
    });
    acc.caution = true;
  } else if (turnoverPct !== null && turnoverPct > 1_000n) {
    hasWashTurnover = true;
    pushFlag(acc, {
      code: 'WASH_VOLUME_TURNOVER',
      severity: 'MEDIUM',
      category: 'WASH_TRADING',
      message: '24h trading volume exceeds 10x pool liquidity.',
      sourceUrl: coingecko.sourceUrl,
      observedValue: formatTurnoverX(turnoverPct),
      weight: 20,
    });
    acc.caution = true;
  }

  let hasBotRatio = false;
  if (
    coingecko.txns24h !== null &&
    coingecko.txns24h >= 50 &&
    coingecko.uniqueTraders24h !== null &&
    coingecko.uniqueTraders24h > 0
  ) {
    const tradesPerTraderX100 = computeTradesPerTraderX100(
      coingecko.txns24h,
      coingecko.uniqueTraders24h,
    );
    if (tradesPerTraderX100 !== null && tradesPerTraderX100 > 4_000n) {
      hasBotRatio = true;
      const tenths = tradesPerTraderX100 / 10n;
      pushFlag(acc, {
        code: 'BOT_TRADES_PER_TRADER_EXTREME',
        severity: 'HIGH',
        category: 'WASH_TRADING',
        message: 'Trades per unique trader exceeds 40x in 24h.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${(tenths / 10n).toString()}.${(tenths % 10n).toString()} txns/trader`,
        weight: 40,
      });
      acc.caution = true;
    } else if (tradesPerTraderX100 !== null && tradesPerTraderX100 > 1_500n) {
      hasBotRatio = true;
      const tenths = tradesPerTraderX100 / 10n;
      pushFlag(acc, {
        code: 'BOT_TRADES_PER_TRADER',
        severity: 'MEDIUM',
        category: 'WASH_TRADING',
        message: 'Trades per unique trader exceeds 15x in 24h.',
        sourceUrl: coingecko.sourceUrl,
        observedValue: `${(tenths / 10n).toString()}.${(tenths % 10n).toString()} txns/trader`,
        weight: 20,
      });
      acc.caution = true;
    }
  }

  return { hasWashTurnover, hasBotRatio };
}

function evaluateHolderConcentration(
  input: SniperRulesInput,
  top10Bps: number | null,
  compoundSignals: {
    readonly hasThinLiquidity: boolean;
    readonly hasActiveNonCanonicalAuth: boolean;
    readonly hasWashTurnover: boolean;
  },
  acc: RuleAccumulator,
): void {
  if (top10Bps === null) return;
  const { coingecko, solanaMint, largestAccounts } = input;
  const top1Bps = largestAccounts.top1ConcentrationBps;
  const top10SourceUrl =
    largestAccounts.top10ConcentrationBps !== null
      ? solanaMint.sourceUrl
      : coingecko.sourceUrl;

  const liq1e8 = coingecko.liquidityUsd1e8;
  const isDeepVerifiedBluechip =
    coingecko.gtVerified &&
    liq1e8 !== null &&
    liq1e8 >= DEEP_BLUECHIP_LIQUIDITY_1E8;

  const isExtreme = top10Bps > 9_000 || (top1Bps !== null && top1Bps > 5_000);
  const hasCompoundTrigger =
    compoundSignals.hasThinLiquidity ||
    compoundSignals.hasActiveNonCanonicalAuth ||
    compoundSignals.hasWashTurnover;

  if (isExtreme && hasCompoundTrigger) {
    pushFlag(acc, {
      code: 'EXTREME_HOLDER_CONCENTRATION',
      severity: 'CRITICAL',
      category: 'AUTHORITY',
      message:
        'Extreme non-LP holder concentration paired with thin liquidity, active authority, or wash signals.',
      sourceUrl: top10SourceUrl,
      observedValue: formatBpsPercent(top10Bps),
      weight: 75,
    });
    acc.blockRisk = true;
    return;
  }

  if (isExtreme || top10Bps > 8_000) {
    pushFlag(acc, {
      code: 'HIGH_HOLDER_CONCENTRATION',
      severity: 'HIGH',
      category: 'AUTHORITY',
      message: 'Top-holder concentration exceeds 80.00% threshold.',
      sourceUrl: top10SourceUrl,
      observedValue: formatBpsPercent(top10Bps),
      weight: 35,
    });
    acc.caution = true;
    return;
  }

  if (
    top10Bps > 5_000 &&
    !isDeepVerifiedBluechip &&
    (!input.neutral || liq1e8 !== null)
  ) {
    pushFlag(acc, {
      code: 'HIGH_HOLDER_CONCENTRATION',
      severity: 'MEDIUM',
      category: 'AUTHORITY',
      message:
        'Top-10 holder concentration exceeds 50.00% without deep verified liquidity.',
      sourceUrl: top10SourceUrl,
      observedValue: formatBpsPercent(top10Bps),
      weight: 15,
    });
    acc.caution = true;
  }
}

function evaluateMarketAndWash(
  input: SniperRulesInput,
  top10Bps: number | null,
  hasActiveNonCanonicalAuth: boolean,
  acc: RuleAccumulator,
): void {
  const { hasWashTurnover, hasBotRatio } = evaluateWashSignals(input, acc);
  const { hasThinLiquidity, isImmaturePool } = evaluateLiquidityAndAge(
    input,
    hasActiveNonCanonicalAuth,
    hasWashTurnover,
    acc,
  );

  evaluateHolderConcentration(
    input,
    top10Bps,
    { hasThinLiquidity, hasActiveNonCanonicalAuth, hasWashTurnover },
    acc,
  );

  if (hasWashTurnover && (hasBotRatio || isImmaturePool)) {
    acc.blockRisk = true;
  }
}

function formatSignedBps(bps: number): string {
  return `${bps >= 0 ? '+' : ''}${bps} bps`;
}

function formatSpreadPhrase(spreadBps: number | null): string {
  if (spreadBps === null) return '';
  return ` · ${formatSignedBps(spreadBps)} spread`;
}

function formatUnavailableDetail(
  reason: EvaluatedXStockEquity['unavailableReason'],
  httpStatus: number | null,
): string | null {
  switch (reason) {
    case 'RATE_LIMITED':
      return 'HTTP 429';
    case 'TIMEOUT_OR_NETWORK':
      return 'timeout';
    case 'NO_FEED':
      return 'no feed';
    case 'HALT_STATUS_UNVERIFIED':
      return 'halt status unverified';
    case 'NON_USD_UNDERLYING':
      return 'non-USD underlying';
    case 'HTTP_ERROR':
      return httpStatus !== null ? `HTTP ${httpStatus}` : 'HTTP error';
    case 'INVALID_PRICE':
      return 'invalid price';
    default:
      return null;
  }
}

function sourceDisplayName(
  source: EvaluatedXStockEquity['referenceSource'],
): string {
  if (source === 'DIA_LUMINA') return 'DIA Lumina v2';
  if (source === 'XSTOCKS_ISSUER') return 'xStocks Issuer v2';
  return 'equity reference';
}

function evaluatePegSpreadFlag(
  xstock: EvaluatedXStockEquity,
  refUrl: string,
  acc: RuleAccumulator,
): void {
  if (xstock.spreadBps === null) return;
  const band = classifyEquitySpreadBps(xstock.spreadBps);
  const signedSpread = formatSignedBps(xstock.spreadBps);
  const sourceLabel = sourceDisplayName(xstock.referenceSource);
  const ageSuffix =
    xstock.ageSeconds !== null
      ? ` (${xstock.ageSeconds}s old)`
      : ' (age unverified)';
  const observedSuffix =
    xstock.ageSeconds !== null
      ? ` · ${xstock.ageSeconds}s age`
      : ' · age unverified';
  const transitionNote = xstock.scaledUiMultiplierPending
    ? ' Note: Token-2022 scaledUiAmountConfig multiplier transition is active within +/- 24h.'
    : '';

  if (band === 'DISLOCATION') {
    pushFlag(acc, {
      code: 'XSTOCK_PEG_DISLOCATION',
      severity: 'HIGH',
      category: 'XSTOCK_PEG',
      message: `Computed per-share Solana DEX price diverges ${signedSpread} (> 150 bps) from ${sourceLabel} reference${ageSuffix}.${transitionNote}`,
      sourceUrl: refUrl,
      observedValue: `${signedSpread}${observedSuffix}`,
      weight: 40,
    });
    acc.waitStaleNav = true;
    return;
  }

  if (band === 'DRIFT') {
    pushFlag(acc, {
      code: 'XSTOCK_PEG_DRIFT',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message: `Computed per-share Solana DEX price drifts ${signedSpread} (76-150 bps) from ${sourceLabel} reference${ageSuffix}.${transitionNote}`,
      sourceUrl: refUrl,
      observedValue: `${signedSpread}${observedSuffix}`,
      weight: 20,
    });
    acc.caution = true;
  }
}

function evaluateXStockReferenceData(
  xstock: EvaluatedXStockEquity,
  refUrl: string,
  acc: RuleAccumulator,
  settlementBlock: string | undefined,
): void {
  if (xstock.referenceStatus === 'STALE') {
    const age = xstock.ageSeconds ?? 0;
    const spreadNote =
      xstock.spreadBps !== null
        ? `, ${formatSignedBps(xstock.spreadBps)} spread`
        : '';
    pushFlag(acc, {
      code: 'EQUITY_REFERENCE_STALE',
      severity: 'HIGH',
      category: 'XSTOCK_PEG',
      message: `${sourceDisplayName(xstock.referenceSource)} equity reference is stale (${age}s old${spreadNote}); cannot validate NAV peg.`,
      sourceUrl: refUrl,
      observedValue: `${age}s age${formatSpreadPhrase(xstock.spreadBps)}`,
      weight: 35,
    });
    acc.waitStaleNav = true;
    return;
  }

  if (xstock.referenceStatus === 'FRESH') {
    if (xstock.spreadBps === null || settlementBlock) {
      pushFlag(acc, {
        code: 'EQUITY_REFERENCE_UNAVAILABLE',
        severity: 'MEDIUM',
        category: 'XSTOCK_PEG',
        message:
          settlementBlock ??
          'Solana DEX per-share price or peg spread could not be computed against the equity reference; cannot confirm peg alignment.',
        sourceUrl: refUrl,
        observedValue: settlementBlock
          ? 'settlement USD price unavailable'
          : 'spread uncomputed',
        weight: 20,
      });
      acc.caution = true;
    }
    evaluatePegSpreadFlag(xstock, refUrl, acc);
    return;
  }

  if (xstock.referenceStatus === 'UNVERIFIED_AGE') {
    pushFlag(acc, {
      code: 'ISSUER_QUOTE_UNVERIFIED_AGE',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message:
        'Using Backed xStocks Issuer v2 /price-data quote without an upstream publish timestamp; quote age cannot be independently verified.',
      sourceUrl: refUrl,
      observedValue:
        xstock.spreadBps !== null
          ? `age unverified · ${formatSignedBps(xstock.spreadBps)} spread`
          : 'age unverified · spread uncomputed',
      weight: 20,
    });
    acc.caution = true;
    evaluatePegSpreadFlag(xstock, refUrl, acc);
    return;
  }

  if (xstock.referenceStatus === 'UNAVAILABLE') {
    if (xstock.marketSession === 'CLOSED') {
      return;
    }
    const detail = formatUnavailableDetail(
      xstock.unavailableReason,
      xstock.unavailableHttpStatus,
    );
    pushFlag(acc, {
      code: 'EQUITY_REFERENCE_UNAVAILABLE',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message: detail
        ? `Equity reference price unavailable (${detail}); cannot verify off-chain NAV peg.`
        : 'Equity reference price unavailable; cannot verify off-chain NAV peg.',
      sourceUrl: refUrl,
      observedValue: detail ? `UNAVAILABLE (${detail})` : 'UNAVAILABLE',
      weight: 20,
    });
    acc.caution = true;
  }
}

function describeReferenceContext(xstock: EvaluatedXStockEquity): {
  readonly sentenceSuffix: string;
  readonly valueSuffix: string;
} {
  if (xstock.referenceStatus === 'UNVERIFIED_AGE') {
    if (xstock.spreadBps !== null) {
      const signedSpread = formatSignedBps(xstock.spreadBps);
      return {
        sentenceSuffix: `xStocks issuer quote age is unverified (${signedSpread} spread).`,
        valueSuffix: ` · ${signedSpread} · age unverified`,
      };
    }
    return {
      sentenceSuffix: 'xStocks issuer quote age is unverified.',
      valueSuffix: ' · age unverified',
    };
  }
  if (xstock.referenceStatus !== 'FRESH') {
    const stateLabel =
      xstock.referenceStatus === 'STALE' ? 'stale' : 'unavailable';
    return {
      sentenceSuffix: `Equity reference is ${stateLabel}.`,
      valueSuffix: '',
    };
  }
  const age = xstock.ageSeconds ?? 0;
  const sourceLabel = sourceDisplayName(xstock.referenceSource);
  if (xstock.spreadBps !== null) {
    const signedSpread = formatSignedBps(xstock.spreadBps);
    return {
      sentenceSuffix: `${sourceLabel} reference is fresh (${age}s old) with ${signedSpread} spread.`,
      valueSuffix: ` · ${signedSpread} · ${age}s age`,
    };
  }
  return {
    sentenceSuffix: `${sourceLabel} reference is fresh (${age}s old).`,
    valueSuffix: ` · ${age}s age`,
  };
}

function evaluateXStockMarketSession(
  xstock: EvaluatedXStockEquity,
  refUrl: string,
  acc: RuleAccumulator,
): void {
  const sessionUrl = xstock.marketSessionSourceUrl ?? refUrl;
  const evidence = (xstock as XStockWithEvidence).executionEvidence;

  if (xstock.isTradingHalted || evidence?.confirmedHalted === true) {
    pushFlag(acc, {
      code: 'EQUITY_MARKET_CLOSED',
      severity: 'HIGH',
      category: 'XSTOCK_PEG',
      message:
        'xStocks issuer reports trading halted for this asset; wait until trading resumes.',
      sourceUrl: sessionUrl,
      observedValue: 'xStocks trading halted',
      weight: 35,
    });
    acc.waitStaleNav = true;
    return;
  }

  if (xstock.marketSession === 'CLOSED') {
    const ctx = describeReferenceContext(xstock);
    pushFlag(acc, {
      code: 'EQUITY_MARKET_CLOSED',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message: `Regular US equity markets and xStocks 24/5 sessions are closed; ${ctx.sentenceSuffix}`,
      sourceUrl: sessionUrl,
      observedValue: `markets closed${ctx.valueSuffix}`,
      weight: 15,
    });
    acc.caution = true;
    return;
  }

  if (
    xstock.marketSession === 'EXTENDED' ||
    xstock.marketSession === 'OVERNIGHT'
  ) {
    const sessionLabel =
      xstock.marketSession === 'EXTENDED' ? 'extended' : 'overnight';
    const ctx = describeReferenceContext(xstock);
    pushFlag(acc, {
      code: 'EQUITY_OFF_HOURS',
      severity: 'INFO',
      category: 'XSTOCK_PEG',
      message: `Outside regular NYSE/Nasdaq hours (xStocks ${sessionLabel} 24/5 session open); ${ctx.sentenceSuffix}`,
      sourceUrl: sessionUrl,
      observedValue: `${sessionLabel} (24/5)${ctx.valueSuffix}`,
      weight: 0,
    });
  }

  if (evidence?.tradingStatus !== 'UNVERIFIED') return;

  if (evidence.issuerOpenNow === false) {
    pushFlag(acc, {
      code: 'EQUITY_MARKET_CLOSED',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message:
        'xStocks issuer reports trading is not currently open (openNow=false); wait for an open session or acknowledge caution.',
      sourceUrl: sessionUrl,
      observedValue: 'openNow=false (issuer reports trading closed)',
      weight: 15,
    });
    acc.caution = true;
    return;
  }

  if (
    !acc.entries.some(
      (entry) => entry.flag.code === 'EQUITY_REFERENCE_UNAVAILABLE',
    )
  ) {
    pushFlag(acc, {
      code: 'EQUITY_REFERENCE_UNAVAILABLE',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message:
        'xStocks issuer trading and halt status could not be verified even though a reference price is shown.',
      sourceUrl: sessionUrl,
      observedValue: 'xStocks halt status unverified',
      weight: 20,
    });
  }
  acc.caution = true;
}

function evaluateXStockPegRules(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): void {
  const { xstock } = input;
  if (!xstock.isXStock) return;

  const refUrl =
    xstock.referenceSourceUrl ?? 'https://api.xstocks.fi/api/v2/public/assets';

  evaluateXStockReferenceData(xstock, refUrl, acc, input.settlementBlock);
  evaluateXStockMarketSession(xstock, refUrl, acc);

  if (xstock.scaledUiMultiplierPending) {
    pushFlag(acc, {
      code: 'XSTOCK_MULTIPLIER_PENDING',
      severity: 'MEDIUM',
      category: 'XSTOCK_PEG',
      message:
        'Token-2022 scaledUiAmountConfig corporate-action multiplier transition falls within +/- 24h window.',
      sourceUrl: input.xstockSourceUrl ?? input.solanaMint.sourceUrl,
      observedValue: xstock.scaledUiMultiplier ?? 'transition pending',
      weight: 20,
    });
    acc.caution = true;
  }
}

function isVerifiedEquityDisabledMarketCase(input: SniperRulesInput): boolean {
  if (
    input.disabled !== true ||
    input.neutral !== true ||
    input.securityIdentityFailure !== undefined ||
    !input.xstock.isXStock
  ) {
    return false;
  }
  const buyIssuer = resolveRegulatedIssuer(input.mint, input.listedRwaMints);
  if (
    buyIssuer?.kind === 'XSTOCK' &&
    verifyIssuerRoles(buyIssuer, input.solanaMint, input.replay)
  ) {
    return true;
  }
  if (input.held !== undefined) {
    const sellIssuer = resolveRegulatedIssuer(
      input.inputMint,
      input.listedRwaMints,
    );
    if (
      sellIssuer?.kind === 'XSTOCK' &&
      verifyIssuerRoles(sellIssuer, input.held, input.replay)
    ) {
      return true;
    }
  }
  return false;
}

function evaluateUpstreamDegradation(
  input: SniperRulesInput,
  acc: RuleAccumulator,
): void {
  if (input.solanaMint.degraded) {
    pushFlag(acc, {
      code: 'SOLANA_RPC_DEGRADED',
      severity: 'HIGH',
      category: 'AUTHORITY',
      message: 'Solana RPC mint account inspection failed or timed out.',
      sourceUrl: input.solanaMint.sourceUrl,
      observedValue: 'RPC unavailable',
      weight: 35,
    });
    acc.caution = true;
  }
  if (input.coingecko.degraded) {
    const isVerifiedDisabledEquity = isVerifiedEquityDisabledMarketCase(input);
    pushFlag(acc, {
      code: input.neutral ? 'MARKET_UNAVAILABLE' : 'COINGECKO_DEGRADED',
      severity: isVerifiedDisabledEquity ? 'INFO' : 'MEDIUM',
      category: 'LIQUIDITY',
      message: 'Optional market evidence unavailable.',
      sourceUrl: input.neutral
        ? input.solanaMint.sourceUrl
        : input.coingecko.sourceUrl,
      observedValue: input.disabled
        ? 'Market provider disabled'
        : 'telemetry degraded',
      weight: input.disabled ? 0 : 20,
    });
    if (!isVerifiedDisabledEquity) {
      acc.caution = true;
    }
  }
}

function resolveVerdictAndScore(
  noPoolTriggered: boolean,
  acc: RuleAccumulator,
): { readonly verdict: GuardVerdict; readonly riskScore: number } {
  const totalScore = Math.min(
    100,
    acc.entries.reduce((sum, entry) => sum + entry.weight, 0),
  );

  const riskEntries = acc.entries.filter(
    (entry) => !NO_POOL_ONLY_FLAG_CODES.has(entry.flag.code),
  );
  const hasCritical = riskEntries.some(
    (entry) => entry.flag.severity === 'CRITICAL',
  );
  const nonPegRiskEntries = riskEntries.filter(
    (entry) =>
      entry.flag.category !== 'XSTOCK_PEG' &&
      !TRANSIENT_INFRA_FLAG_CODES.has(entry.flag.code),
  );
  const distinctNonPegHighLayers = new Set(
    nonPegRiskEntries
      .filter((entry) => entry.flag.severity === 'HIGH')
      .map((entry) => entry.flag.category),
  ).size;
  const nonPegScore = nonPegRiskEntries.reduce(
    (sum, entry) => sum + entry.weight,
    0,
  );
  const hasHighOrMedium = acc.entries.some(
    (entry) =>
      entry.flag.severity === 'HIGH' || entry.flag.severity === 'MEDIUM',
  );

  if (
    acc.blockRisk ||
    hasCritical ||
    distinctNonPegHighLayers >= 2 ||
    nonPegScore >= 75
  ) {
    return { verdict: 'BLOCK_RISK', riskScore: totalScore };
  }
  if (noPoolTriggered) {
    return { verdict: 'NO_POOL', riskScore: totalScore };
  }
  if (acc.waitStaleNav) {
    return { verdict: 'WAIT_STALE_NAV', riskScore: totalScore };
  }
  if (acc.caution || hasHighOrMedium || totalScore >= 30) {
    return { verdict: 'CAUTION', riskScore: totalScore };
  }
  return { verdict: 'EXECUTE', riskScore: totalScore };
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
    entries: [],
    blockRisk: false,
    waitStaleNav: false,
    caution: false,
  };

  const top10ConcentrationBps =
    input.mint === WSOL_MINT
      ? null
      : input.largestAccounts.top10ConcentrationBps !== null
        ? input.largestAccounts.top10ConcentrationBps
        : input.largestAccounts.excludedPoolAccountCount > 0
          ? null
          : input.coingecko.top10FallbackBps;

  let spotDivergenceBps: number | null = null;
  if (
    input.held?.token2022Extensions.some(
      (e) => e.details.paused === true || e.type === 'nonTransferable',
    )
  ) {
    pushFlag(acc, {
      code: 'INPUT_TRANSFER_RESTRICTED',
      severity: 'CRITICAL',
      category: 'TOKEN_2022',
      message: 'Held token transfers are paused or non-transferable.',
      sourceUrl: input.held.sourceUrl,
      observedValue: input.inputMint,
      weight: 100,
    });
    acc.blockRisk = true;
  }
  if (input.securityIdentityFailure) {
    const failure = input.securityIdentityFailure;
    pushFlag(acc, {
      code: failure.code,
      severity: 'CRITICAL',
      category: 'AUTHORITY',
      message: failure.message,
      sourceUrl:
        failure.mint === input.mint
          ? input.solanaMint.sourceUrl
          : (input.held?.sourceUrl ??
            `https://solscan.io/token/${failure.mint}`),
      observedValue: failure.mint,
      weight: 100,
    });
    acc.blockRisk = true;
  }
  const accountGate = checkAccountPresenceGate(input, acc);
  let noPoolTriggered = accountGate === 'MINT_NOT_FOUND';

  if (accountGate === 'OK') {
    evaluateZeroSupplyMint(input, acc);
    const poolState = detectNoPoolState(input);
    noPoolTriggered = poolState.noEntryRoute;
    const regulated = classifyVerifiedRwa(input);

    if (!noPoolTriggered) {
      spotDivergenceBps = evaluateExitSimulation(input, acc);
      const hasRegulatedRwaExt = evaluateToken2022Extensions(
        input,
        regulated.issuer,
        regulated.verified,
        acc,
      );
      const hasActiveNonCanonicalAuth = evaluateAuthorities(
        input,
        regulated,
        hasRegulatedRwaExt,
        acc,
      );
      if (!PINNED_SETTLEMENT_MINTS.has(input.mint)) {
        evaluateMarketAndWash(
          input,
          top10ConcentrationBps,
          hasActiveNonCanonicalAuth,
          acc,
        );
      }
      evaluateXStockPegRules(input, acc);
      evaluateUpstreamDegradation(input, acc);
    } else {
      const hasRegulatedRwaExt = evaluateToken2022Extensions(
        input,
        regulated.issuer,
        regulated.verified,
        acc,
      );
      evaluateAuthorities(input, regulated, hasRegulatedRwaExt, acc);
      pushNoPoolFlags(input, poolState, acc);
      evaluateUpstreamDegradation(input, acc);
    }
  }

  const { verdict: baseVerdict, riskScore: baseRiskScore } =
    resolveVerdictAndScore(noPoolTriggered, acc);
  const flags = acc.entries.map((entry) => entry.flag);

  const policyOut = await evaluatePolicyWithPorts({
    chain: 'solana',
    asset: input.mint,
    baseVerdict,
    baseRiskScore,
    flags,
    ...(input.scoringPolicy ? { scoringPolicy: input.scoringPolicy } : {}),
    ...(input.threatIntel ? { threatIntel: input.threatIntel } : {}),
  });

  return {
    verdict: policyOut.verdict,
    riskScore: policyOut.riskScore,
    reasonCodes: uniqueReasonCodes(flags),
    flags,
    top10ConcentrationBps,
    spotDivergenceBps,
    threatHits: policyOut.threatHits,
  };
}
