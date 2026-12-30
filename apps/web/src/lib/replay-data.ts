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

export const DEFAULT_REPLAY_MINT =
  'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';

export function getInitialPresets(): readonly UiPresetOption[] {
  return bundle.presets.presets.map((preset) => ({
    ...preset,
    shortLabel: 'Stock',
  }));
}

export function getReplaySnapshotByMint(
  mint: string,
): SolanaGuardResponse | null {
  if (mint !== DEFAULT_REPLAY_MINT) {
    return null;
  }
  return bundle.responsesByMint[mint] ?? null;
}

export function getDefaultReplaySnapshot(): SolanaGuardResponse {
  const fallback = getReplaySnapshotByMint(DEFAULT_REPLAY_MINT);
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
