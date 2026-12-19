import type {
  AssetCatalog,
  PresetItem,
  PresetsResponse,
  SolanaGuardResponse,
} from '@carapace/schemas';
import rawSnapshots from '../data/replay-snapshots.json' with { type: 'json' };

interface ReplaySnapshotsBundle {
  readonly presets: PresetsResponse;
  readonly responsesByMint: Readonly<Record<string, SolanaGuardResponse>>;
}

const bundle = rawSnapshots as unknown as ReplaySnapshotsBundle;

interface UiPresetOption extends PresetItem {
  readonly shortLabel: string;
}

const PRESET_ORDER_AND_LABELS: readonly {
  readonly id: string;
  readonly shortLabel: string;
}[] = [
  { id: 'token2022-trap', shortLabel: 'Token fees' },
  { id: 'wash-pool-trap', shortLabel: 'Pool activity' },
  { id: 'nvdax-xstock', shortLabel: 'Stock price' },
  { id: 'jup-usdc-safe', shortLabel: 'Liquidity' },
  { id: 'no-pool', shortLabel: 'Missing market' },
];

export const DEFAULT_REPLAY_MINT =
  'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo';

export function getInitialPresets(): readonly UiPresetOption[] {
  const byId = new Map<string, PresetItem>(
    bundle.presets.presets.map((item) => [item.id, item]),
  );
  const ordered: UiPresetOption[] = [];

  for (const spec of PRESET_ORDER_AND_LABELS) {
    const match = byId.get(spec.id);
    if (match) {
      ordered.push({
        ...match,
        shortLabel: spec.shortLabel,
      });
    }
  }

  for (const item of bundle.presets.presets) {
    if (!ordered.some((existing) => existing.id === item.id)) {
      ordered.push({
        ...item,
        shortLabel: item.label,
      });
    }
  }

  return ordered;
}

export function getReplaySnapshotByMint(
  mint: string,
): SolanaGuardResponse | null {
  return bundle.responsesByMint[mint] ?? null;
}

export function getDefaultReplaySnapshot(): SolanaGuardResponse {
  const fallback =
    bundle.responsesByMint[DEFAULT_REPLAY_MINT] ??
    Object.values(bundle.responsesByMint)[0];
  if (!fallback) {
    throw new Error('Missing replay snapshot fixtures');
  }
  return fallback;
}

const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function resolveQueryToMint(
  rawInput: string,
  presets: readonly {
    symbol: string;
    mint: string;
    aliases?: readonly string[];
  }[],
): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (BASE58_MINT_RE.test(trimmed)) {
    return trimmed;
  }
  const normalized = trimmed.toLowerCase();
  const matches = presets.filter((item) =>
    [item.symbol, ...(item.aliases ?? [])].some(
      (name) => name.toLowerCase() === normalized,
    ),
  );
  return matches.length === 1 ? (matches[0]?.mint ?? null) : null;
}

export function searchAssets(
  query: string,
  assets: AssetCatalog,
): AssetCatalog {
  const term = query.trim().toLowerCase();
  return assets.filter(
    (asset) =>
      [asset.symbol, ...asset.aliases].some((name) =>
        name.toLowerCase().includes(term),
      ) || asset.mint === query.trim(),
  );
}
