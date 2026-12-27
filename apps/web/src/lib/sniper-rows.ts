import type {
  FlagCategory,
  FlagSeverity,
  RiskFlag,
  SolanaGuardResponse,
} from '@carapace/schemas';
import {
  type VerdictTone,
  formatBpsPercent,
  formatPoolAge,
  formatUsdDepth,
  getTelemetrySourceBadge,
} from './format.js';

interface SniperCheckRow {
  readonly id: string;
  readonly checkTitle: string;
  readonly code: string;
  readonly message: string;
  readonly observedValue: string;
  readonly meterPercent: number;
  readonly status: 'PASS' | 'WARN' | 'FAIL';
  readonly tone: VerdictTone;
  readonly sourceLabel: string;
  readonly sourceUrl: string;
}

const CATEGORY_TITLE_MAP: Readonly<Record<FlagCategory, string>> = {
  TOKEN_2022: 'Token-2022 Extension',
  AUTHORITY: 'Mint & Holder Authority',
  LIQUIDITY: 'Pool Depth & Age',
  WASH_TRADING: 'Wash-Pool Screen',
  EXIT_SIM: 'Jupiter Exit Simulation',
  XSTOCK_PEG: 'xStocks Equity Peg',
};

function severityToRowStyle(severity: FlagSeverity): {
  readonly status: 'PASS' | 'WARN' | 'FAIL';
  readonly tone: VerdictTone;
  readonly meterPercent: number;
} {
  switch (severity) {
    case 'CRITICAL':
      return { status: 'FAIL', tone: 'block', meterPercent: 98 };
    case 'HIGH':
      return { status: 'FAIL', tone: 'block', meterPercent: 82 };
    case 'MEDIUM':
      return { status: 'WARN', tone: 'caution', meterPercent: 58 };
    case 'INFO':
      return { status: 'PASS', tone: 'execute', meterPercent: 20 };
  }
}

export function inferSourceBadge(
  sourceUrl: string,
  cgBadge: 'CG ↗' | 'GT ↗' | 'N/A',
): string {
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return cgBadge;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password)
    return cgBadge;
  switch (url.hostname) {
    case 'solscan.io':
      return 'RPC ↗';
    case 'jup.ag':
    case 'api.jup.ag':
      return 'Jup ↗';
    case 'api.diadata.org':
      return 'DIA ↗';
    case 'xstocks.fi':
    case 'api.xstocks.fi':
      return 'xStocks ↗';
    default:
      return cgBadge;
  }
}

function flagToRow(
  flag: RiskFlag,
  index: number,
  cgBadge: 'CG ↗' | 'GT ↗' | 'N/A',
): SniperCheckRow {
  const style = severityToRowStyle(flag.severity);
  return {
    id: `flag-${flag.code}-${index}`,
    checkTitle: CATEGORY_TITLE_MAP[flag.category],
    code: flag.code,
    message: flag.message,
    observedValue: flag.observedValue,
    meterPercent: style.meterPercent,
    status: style.status,
    tone: style.tone,
    sourceLabel: inferSourceBadge(flag.sourceUrl, cgBadge),
    sourceUrl: flag.sourceUrl,
  };
}

function buildBaselinePassRows(
  guard: SolanaGuardResponse,
  flaggedCategories: ReadonlySet<FlagCategory>,
  cgBadge: 'CG ↗' | 'GT ↗' | 'N/A',
): SniperCheckRow[] {
  const { telemetry } = guard;
  const solscanUrl = `https://solscan.io/token/${guard.mint}`;
  const rows: SniperCheckRow[] = [];

  if (
    !flaggedCategories.has('TOKEN_2022') &&
    telemetry.tokenProgram !== 'unknown'
  ) {
    const programLabel =
      telemetry.tokenProgram === 'token-2022'
        ? `Token-2022 (${telemetry.token2022Extensions.length} ext)`
        : 'SPL Token (standard)';
    rows.push({
      id: 'baseline-token-program',
      checkTitle: 'Token Program Inspection',
      code: 'TOKEN_PROGRAM_CLEAN',
      message:
        'No high-risk Token-2022 permanent delegate, transfer hook, or excessive fee flags.',
      observedValue: programLabel,
      meterPercent: 12,
      status: 'PASS',
      tone: 'execute',
      sourceLabel: 'RPC ↗',
      sourceUrl: solscanUrl,
    });
  }

  if (
    !flaggedCategories.has('AUTHORITY') &&
    telemetry.holders?.status !== 'UNAVAILABLE'
  ) {
    const authLabel =
      !telemetry.mintAuthorityActive && !telemetry.freezeAuthorityActive
        ? 'Mint off · Freeze off'
        : `Mint ${telemetry.mintAuthorityActive ? 'on' : 'off'} · Freeze ${telemetry.freezeAuthorityActive ? 'on' : 'off'}`;
    const top10Text =
      telemetry.top10ConcentrationBps !== null
        ? ` · Top-10 ${formatBpsPercent(telemetry.top10ConcentrationBps)}`
        : '';
    rows.push({
      id: 'baseline-authorities',
      checkTitle: 'Mint & Holder Authority',
      code: 'AUTHORITY_AND_SUPPLY_PASS',
      message:
        'No active authority warning. Holder figures may include pool accounts.',
      observedValue: `${authLabel}${top10Text}`,
      meterPercent: 18,
      status: 'PASS',
      tone: 'execute',
      sourceLabel: 'RPC ↗',
      sourceUrl: solscanUrl,
    });
  }

  if (
    !flaggedCategories.has('EXIT_SIM') &&
    telemetry.jupiterSimulation.exitRouteAvailable
  ) {
    const lossText =
      telemetry.jupiterSimulation.roundTripLossBps !== null
        ? `${telemetry.jupiterSimulation.roundTripLossBps} bps`
        : '0 bps';
    const routerText = telemetry.jupiterSimulation.router ?? 'jupiter-v2';
    rows.push({
      id: 'baseline-exit-sim',
      checkTitle: 'Jupiter Exit Simulation',
      code: 'EXIT_ROUTE_VERIFIED',
      message:
        'Read-only entry and exit simulation via Jupiter Swap V2 /order confirmed executable exit liquidity.',
      observedValue: `${lossText} (${routerText})`,
      meterPercent: 14,
      status: 'PASS',
      tone: 'execute',
      sourceLabel: 'Jup ↗',
      sourceUrl: telemetry.jupiterSimulation.sourceUrl,
    });
  }

  if (
    !flaggedCategories.has('LIQUIDITY') &&
    telemetry.market.liquidityUsd !== null
  ) {
    rows.push({
      id: 'baseline-liquidity',
      checkTitle: 'Pool Depth & Age',
      code: 'POOL_DEPTH_HEALTHY',
      message:
        'Primary DEX liquidity depth and pool age clear deterministic safety thresholds.',
      observedValue: `${formatUsdDepth(telemetry.market.liquidityUsd)} · ${formatPoolAge(telemetry.market.poolAgeHours)}`,
      meterPercent: 16,
      status: 'PASS',
      tone: 'execute',
      sourceLabel: cgBadge,
      sourceUrl: telemetry.market.sourceUrl,
    });
  }

  if (
    !flaggedCategories.has('WASH_TRADING') &&
    guard.verdict !== 'NO_POOL' &&
    telemetry.market.volume24hUsd !== null
  ) {
    rows.push({
      id: 'baseline-wash',
      checkTitle: 'Wash-Pool Screen',
      code: 'TURNOVER_NOMINAL',
      message:
        '24h DEX volume relative to pool liquidity is within nominal organic trading bounds.',
      observedValue: `24h Vol ${formatUsdDepth(telemetry.market.volume24hUsd)}`,
      meterPercent: 15,
      status: 'PASS',
      tone: 'execute',
      sourceLabel: cgBadge,
      sourceUrl: telemetry.market.sourceUrl,
    });
  }

  return rows;
}

export function buildSniperCheckRows(
  guard: SolanaGuardResponse,
): readonly SniperCheckRow[] {
  const cgBadge = getTelemetrySourceBadge(guard.telemetry.market.attribution);
  const flaggedCategories = new Set<FlagCategory>(
    guard.flags.map((flag) => flag.category),
  );
  const flagRows = guard.flags.map((flag, index) =>
    flagToRow(flag, index, cgBadge),
  );
  const baselineRows = buildBaselinePassRows(guard, flaggedCategories, cgBadge);
  return [...flagRows, ...baselineRows];
}
