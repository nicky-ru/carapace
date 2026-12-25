import type {
  DataMode,
  GuardVerdict,
  SolanaGuardResponse,
} from '@carapace/schemas';

export type VerdictTone = 'execute' | 'caution' | 'stale' | 'block' | 'nopool';

interface VerdictUiConfig {
  readonly verdict: GuardVerdict;
  readonly tone: VerdictTone;
  readonly label: string;
  readonly headline: string;
  readonly shortCircuitBadge: string;
  readonly swapAllowed: boolean;
  readonly requiresAck: boolean;
}

export const COINGECKO_UTM_URL =
  'https://www.coingecko.com?utm_source=carapace&utm_medium=referral';
export const COINGECKO_API_UTM_URL =
  'https://www.coingecko.com/en/api?utm_source=carapace&utm_medium=referral';
export const GECKOTERMINAL_UTM_URL =
  'https://www.geckoterminal.com?utm_source=carapace&utm_medium=referral';

export const COINGECKO_ATTRIBUTION_TEXT = 'Data provided by CoinGecko';
export const GECKOTERMINAL_ATTRIBUTION_TEXT =
  'On-chain data provided by GeckoTerminal';
export const XSTOCK_COMPUTED_LABEL =
  'Computed: Coingecko DEX price vs. Pyth reference';
export const SAFE_ROUTE_FEE_COPY =
  'Safe-Route Fee: 0 bps (Hackathon) · Mainnet target: 10 bps blue-chip/xStocks, 15 bps long-tail via Jupiter Swap V2 /build.';
export const QUARANTINE_TITLE = 'Anti-Injection Metadata Quarantine';
export const QUARANTINE_BODY =
  'Unvetted token metadata (gt_verified: false) stripped prior to narrative synthesis.';
export const ZERO_LLM_BLOCK_BADGE = '$0.00 LLM Cost — Deterministic Block';
export const ZERO_LLM_SHORT_CIRCUIT_BADGE =
  '$0.00 LLM Cost — Deterministic Short-Circuit';
export const ZERO_CUSTODY_NOTE =
  'Zero Custody · Unsigned transaction — you sign in your wallet.';

export const USDC_INPUT_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export const KNOWN_TOKEN_DECIMALS: Readonly<Record<string, number>> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 6, // USDC
  So11111111111111111111111111111111111111112: 9, // WSOL
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6, // USDT
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6, // JUP
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: 8, // NVDAx
  XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB: 8, // TSLAx
  CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo: 5, // BERN
};

export const ORDER_SIZE_OPTIONS = [
  { label: '$1 USDC', value: '1000000', shortLabel: '$1' },
  { label: '$10 USDC', value: '10000000', shortLabel: '$10' },
  { label: '$100 USDC', value: '100000000', shortLabel: '$100' },
  { label: '$500 USDC', value: '500000000', shortLabel: '$500' },
  { label: '$1,000 USDC', value: '1000000000', shortLabel: '$1,000' },
] as const;

const VERDICT_UI_MAP: Readonly<Record<GuardVerdict, VerdictUiConfig>> = {
  EXECUTE: {
    verdict: 'EXECUTE',
    tone: 'execute',
    label: 'EXECUTE',
    headline:
      'All deterministic RPC, pool depth, and round-trip exit checks passed.',
    shortCircuitBadge: ZERO_LLM_SHORT_CIRCUIT_BADGE,
    swapAllowed: true,
    requiresAck: false,
  },
  CAUTION: {
    verdict: 'CAUTION',
    tone: 'caution',
    label: 'CAUTION',
    headline:
      'Policy flags or unverified equity NAV detected. Explicit acknowledgment is required before signing.',
    shortCircuitBadge: ZERO_LLM_SHORT_CIRCUIT_BADGE,
    swapAllowed: true,
    requiresAck: true,
  },
  WAIT_STALE_NAV: {
    verdict: 'WAIT_STALE_NAV',
    tone: 'stale',
    label: 'WAIT_STALE_NAV',
    headline:
      'Equity reference feed is stale, wide-confidence, halted, or dislocated beyond 150 bps threshold.',
    shortCircuitBadge: ZERO_LLM_SHORT_CIRCUIT_BADGE,
    swapAllowed: false,
    requiresAck: false,
  },
  BLOCK_RISK: {
    verdict: 'BLOCK_RISK',
    tone: 'block',
    label: 'BLOCK_RISK',
    headline:
      'Hard-blocked before signing by deterministic pre-sign security checks.',
    shortCircuitBadge: ZERO_LLM_BLOCK_BADGE,
    swapAllowed: false,
    requiresAck: false,
  },
  NO_POOL: {
    verdict: 'NO_POOL',
    tone: 'nopool',
    label: 'NO_POOL',
    headline:
      'Mint inspected on Solana RPC with zero active DEX pools and zero executable Jupiter routes.',
    shortCircuitBadge: ZERO_LLM_SHORT_CIRCUIT_BADGE,
    swapAllowed: false,
    requiresAck: false,
  },
};

export function getVerdictUiConfig(verdict: GuardVerdict): VerdictUiConfig {
  return VERDICT_UI_MAP[verdict];
}

export function truncateMint(mint: string): string {
  const trimmed = mint.trim();
  if (trimmed.length <= 8) return trimmed;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function truncateAuditHash(auditHash: string): string {
  const trimmed = auditHash.trim().toLowerCase();
  const hex = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
  if (hex.length < 16) return `0x${hex}`;
  return `0x${hex.slice(0, 10)}...${hex.slice(-6)}`;
}

export function formatUsdPrice(raw: string | null): string {
  if (raw === null) return 'N/A';
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return 'N/A';
  if (num === 0) return '$0.00';
  if (num < 0.01) {
    return `$${num.toFixed(6)}`;
  }
  if (num < 1) {
    return `$${num.toFixed(4)}`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatUsdDepth(raw: string | null): string {
  if (raw === null) return 'N/A';
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(num);
}

export function formatUsdCompact(raw: string | null): string {
  if (raw === null) return 'N/A';
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return 'N/A';
  if (num >= 1_000_000_000) {
    return `$${(num / 1_000_000_000).toFixed(2)}B`;
  }
  if (num >= 1_000_000) {
    return `$${(num / 1_000_000).toFixed(2)}M`;
  }
  if (num >= 1_000) {
    return `$${(num / 1_000).toFixed(1)}K`;
  }
  return `$${Math.round(num).toLocaleString('en-US')}`;
}

export function formatBpsPercent(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return 'N/A';
  const truncated = Math.trunc(bps);
  const sign = truncated < 0 ? '-' : '';
  const abs = Math.abs(truncated);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac}%`;
}

export function formatPoolAge(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours < 0) return 'N/A';
  if (hours < 72) {
    return `${hours.toFixed(1)}h`;
  }
  return `${Math.round(hours / 24).toLocaleString('en-US')}d`;
}

export function parseDecimalToAtomicString(
  raw: string,
  decimals: number,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !Number.isInteger(decimals) || decimals < 0) {
    return null;
  }
  if (!/^\d+(?:\.\d*)?$/.test(trimmed)) {
    return null;
  }
  const [intPart = '0', fracPart = ''] = trimmed.split('.');
  if (fracPart.length > decimals) {
    return null;
  }
  const paddedFrac = fracPart.padEnd(decimals, '0');
  const combined = `${intPart}${paddedFrac}`.replace(/^0+/, '');
  if (!combined || !/^[1-9][0-9]*$/.test(combined)) {
    return null;
  }
  return combined;
}

export function formatAtomicToDecimalString(
  atomic: string,
  decimals: number,
): string {
  const trimmed = atomic.trim();
  if (!/^[0-9]+$/.test(trimmed)) {
    return '0';
  }
  const value = BigInt(trimmed);
  if (!Number.isInteger(decimals) || decimals <= 0) {
    return value.toString();
  }
  const factor = 10n ** BigInt(decimals);
  const whole = value / factor;
  const frac = String(value % factor)
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  return frac.length > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

export function formatTradeAmountDisplay(
  atomic: string,
  decimals: number | null | undefined,
  symbol: string | null | undefined,
): string {
  const trimmed = atomic.trim();
  const suffix = symbol && symbol.trim().length > 0 ? ` ${symbol.trim()}` : '';
  if (!/^[0-9]+$/.test(trimmed)) {
    return `0${suffix}`;
  }
  const value = BigInt(trimmed);
  if (decimals === null || decimals === undefined || decimals < 0) {
    return `${value.toLocaleString('en-US')} base units`;
  }
  if (decimals === 0) {
    return `${value.toLocaleString('en-US')}${suffix}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = value / factor;
  const frac = String(value % factor)
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  const formattedFrac = frac.length > 6 ? frac.slice(0, 6) : frac;
  const numberText =
    formattedFrac.length > 0
      ? `${whole.toLocaleString('en-US')}.${formattedFrac}`
      : whole.toLocaleString('en-US');
  return `${numberText}${suffix}`;
}

export function formatOrderSizeLabel(amountAtomic: string): string {
  const match = ORDER_SIZE_OPTIONS.find((opt) => opt.value === amountAtomic);
  if (match) return match.shortLabel;
  if (/^[1-9][0-9]*$/.test(amountAtomic)) {
    const value = BigInt(amountAtomic);
    const whole = value / 1_000_000n;
    const rem = value % 1_000_000n;
    if (rem === 0n) {
      return `$${whole.toLocaleString('en-US')}`;
    }
    const frac = String(rem).padStart(6, '0').replace(/0+$/, '');
    return `$${whole.toLocaleString('en-US')}.${frac}`;
  }
  return '$100';
}

function formatCaptureDate(iso: string | null): string {
  if (!iso) return 'Snapshot';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return 'Snapshot';
  return new Date(parsed).toISOString().slice(0, 10);
}

export function formatProvenanceLabel(
  dataMode: DataMode,
  recordedAt: string | null,
  evaluatedAt: string,
): {
  readonly label: string;
  readonly tone: 'execute' | 'stale' | 'caution';
} {
  if (dataMode === 'LIVE_ANALYST') {
    return { label: 'LIVE · CoinGecko Analyst', tone: 'execute' };
  }
  if (dataMode === 'LIVE_DEMO') {
    return { label: 'LIVE · CoinGecko Demo Fallback', tone: 'stale' };
  }
  return {
    label: `REPLAY · ${formatCaptureDate(recordedAt ?? evaluatedAt)}`,
    tone: 'caution',
  };
}

export function getTelemetrySourceBadge(
  attribution: SolanaGuardResponse['telemetry']['coingecko']['attribution'],
): 'CG ↗' | 'GT ↗' {
  return attribution === 'Data provided by CoinGecko' ? 'CG ↗' : 'GT ↗';
}

export function formatNarrativeCostBadge(guard: SolanaGuardResponse): string {
  if (guard.verdict === 'BLOCK_RISK') {
    return ZERO_LLM_BLOCK_BADGE;
  }
  if (guard.narrative.status === 'GENERATED') {
    const model = guard.narrative.llmTelemetry.model ?? 'Gemini';
    const cost = guard.narrative.llmTelemetry.estimatedCostUsd.toFixed(6);
    return `${model} · $${cost} LLM Cost`;
  }
  return ZERO_LLM_SHORT_CIRCUIT_BADGE;
}

export function canSignSwap(
  guard: Pick<SolanaGuardResponse, 'dataMode' | 'verdict'>,
  ack: boolean,
): boolean {
  const config = getVerdictUiConfig(guard.verdict);
  return (
    (guard.dataMode === 'LIVE_ANALYST' || guard.dataMode === 'LIVE_DEMO') &&
    config.swapAllowed &&
    (!config.requiresAck || ack)
  );
}
