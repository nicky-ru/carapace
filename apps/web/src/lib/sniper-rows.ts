import type {
  FlagCategory,
  FlagSeverity,
  RiskFlag,
  SolanaGuardResponse,
} from '@carapace/schemas';
import { hasSpread, securityEvidence } from './equity.js';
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
  WASH_TRADING: 'Volume & Liquidity Activity',
  EXIT_SIM: 'Entry & Exit Liquidity',
  XSTOCK_PEG: 'Equity Reference & Price',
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

function checkTitle(flag: RiskFlag, sell: boolean) {
  if (sell && flag.code === 'REGULATED_RWA_AUTHORITY')
    return 'Settlement Asset Authority';
  if (
    [
      'UNVERIFIED_INSTRUMENT_IDENTITY',
      'ISSUER_AUTHORITY_MISMATCH',
      'ISSUER_VERIFICATION_UNAVAILABLE',
      'REGULATED_RWA_AUTHORITY',
    ].includes(flag.code)
  )
    return 'Issuer Authenticity';
  if (
    [
      'EQUITY_OFF_HOURS',
      'EQUITY_MARKET_CLOSED',
      'INPUT_TRANSFER_RESTRICTED',
      'XSTOCK_MULTIPLIER_PENDING',
    ].includes(flag.code)
  )
    return 'Session & Restrictions';
  if (flag.code.includes('CONCENTRATION')) return 'Holder Concentration';
  return CATEGORY_TITLE_MAP[flag.category];
}

function flagToRow(
  flag: RiskFlag,
  index: number,
  sell: boolean,
  cgBadge: 'CG ↗' | 'GT ↗' | 'N/A',
): SniperCheckRow {
  const style = severityToRowStyle(flag.severity);
  return {
    id: `flag-${flag.code}-${index}`,
    checkTitle: checkTitle(flag, sell),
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

function equityRows(guard: SolanaGuardResponse): SniperCheckRow[] {
  const security = securityEvidence(guard);
  if (!security.verified) return [];
  const peg = guard.telemetry.xstockPeg;
  const rows: SniperCheckRow[] = [];
  const pass = { status: 'PASS', tone: 'execute', meterPercent: 12 } as const;
  if (security.sell || !guard.reasonCodes.includes('REGULATED_RWA_AUTHORITY')) {
    rows.push({
      ...pass,
      id: 'equity-issuer',
      code: 'ISSUER_VERIFIED',
      checkTitle: 'Issuer Authenticity',
      message:
        'The security mint and its on-chain issuer roles match Backed xStocks.',
      observedValue: security.symbol ?? security.mint,
      sourceLabel: 'RPC ↗',
      sourceUrl: security.url,
    });
  }
  if (
    peg.marketSession === 'REGULAR' &&
    peg.xstockTradingOpen &&
    !guard.reasonCodes.some((code) =>
      [
        'EQUITY_MARKET_CLOSED',
        'EQUITY_OFF_HOURS',
        'TOKEN2022_MINT_PAUSED',
        'INPUT_TRANSFER_RESTRICTED',
        'EQUITY_REFERENCE_UNAVAILABLE',
      ].includes(code),
    )
  ) {
    rows.push({
      ...pass,
      id: 'equity-session',
      code: 'EQUITY_SESSION_REGULAR',
      checkTitle: 'Session & Restrictions',
      message:
        'Regular US equity hours. Transfer controls are checked separately.',
      observedValue: 'REGULAR',
      sourceLabel: 'xStocks ↗',
      sourceUrl: 'https://api.xstocks.fi/api/v2/public/assets',
    });
  }
  if (
    peg.referenceStatus === 'FRESH' &&
    hasSpread(peg) &&
    peg.spreadBps !== null &&
    Math.abs(peg.spreadBps) <= 75 &&
    peg.referenceSourceUrl &&
    !guard.flags.some(
      (f) => f.category === 'XSTOCK_PEG' && f.severity !== 'INFO',
    )
  ) {
    rows.push({
      ...pass,
      id: 'equity-reference',
      code: 'EQUITY_REFERENCE_ALIGNED',
      checkTitle: 'Equity Reference & Price',
      message:
        'Per-share price is within the clean spread range of the fresh reference.',
      observedValue: `${peg.spreadBps} bps`,
      sourceLabel: inferSourceBadge(peg.referenceSourceUrl, 'N/A'),
      sourceUrl: peg.referenceSourceUrl,
    });
  }
  return rows;
}

function buildBaselinePassRows(
  guard: SolanaGuardResponse,
  flaggedCategories: ReadonlySet<FlagCategory>,
  cgBadge: 'CG ↗' | 'GT ↗' | 'N/A',
): SniperCheckRow[] {
  const { telemetry } = guard;
  const solscanUrl = `https://solscan.io/token/${guard.mint}`;
  const rows = equityRows(guard);
  const security = securityEvidence(guard);

  if (
    !security.sell &&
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
    !security.sell &&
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
    telemetry.jupiterSimulation.exitRouteAvailable &&
    telemetry.jupiterSimulation.roundTripLossBps !== null
  ) {
    const lossText = `${telemetry.jupiterSimulation.roundTripLossBps} bps`;
    const routerText = telemetry.jupiterSimulation.router ?? 'jupiter-v2';
    rows.push({
      id: 'baseline-exit-sim',
      checkTitle: 'Entry & Exit Liquidity',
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
    !security.sell &&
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
    !security.sell &&
    !flaggedCategories.has('WASH_TRADING') &&
    guard.verdict !== 'NO_POOL' &&
    telemetry.market.volume24hUsd !== null
  ) {
    rows.push({
      id: 'baseline-wash',
      checkTitle: 'Volume & Liquidity Activity',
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
  const { sell } = securityEvidence(guard);
  const flagRows = guard.flags.map((flag, index) =>
    flagToRow(flag, index, sell, cgBadge),
  );
  const baselineRows = buildBaselinePassRows(guard, flaggedCategories, cgBadge);
  const severity = { FAIL: 0, WARN: 1, PASS: 2 };
  return [...flagRows, ...baselineRows].sort(
    (a, b) =>
      severity[a.status] - severity[b.status] || priority(a) - priority(b),
  );
}

function priority(row: SniperCheckRow): number {
  switch (row.checkTitle) {
    case 'Issuer Authenticity':
      return 0;
    case 'Session & Restrictions':
    case 'Token-2022 Extension':
    case 'Token Program Inspection':
      return 1;
    case 'Equity Reference & Price':
      return 2;
    case 'Entry & Exit Liquidity':
    case 'Pool Depth & Age':
      return 3;
    default:
      return 4;
  }
}
