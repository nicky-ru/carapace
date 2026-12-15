import type {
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

export interface UiPresetOption extends PresetItem {
  readonly shortLabel: string;
}

const PRESET_ORDER_AND_LABELS: readonly {
  readonly id: string;
  readonly shortLabel: string;
}[] = [
  { id: 'token2022-trap', shortLabel: 'Token-2022 Trap (BERN)' },
  { id: 'wash-pool-trap', shortLabel: 'Wash-Pool Trap (ORDILINK)' },
  { id: 'nvdax-xstock', shortLabel: 'NVDAx xStock' },
  { id: 'jup-usdc-safe', shortLabel: 'Safe Blue-Chip (JUP)' },
  { id: 'no-pool', shortLabel: 'No Pool' },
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

export function mergePresetSummaries(
  current: readonly UiPresetOption[],
  incoming: readonly PresetItem[],
): readonly UiPresetOption[] {
  const byMint = new Map(incoming.map((item) => [item.mint, item]));
  return current.map((preset) => {
    const updated = byMint.get(preset.mint);
    if (!updated) return preset;
    return {
      ...preset,
      priceUsd: updated.priceUsd ?? preset.priceUsd ?? null,
      liquidityUsd: updated.liquidityUsd ?? preset.liquidityUsd ?? null,
    };
  });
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
  presets: readonly UiPresetOption[],
): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (BASE58_MINT_RE.test(trimmed)) {
    return trimmed;
  }
  const normalized = trimmed.toLowerCase();
  const match = presets.find(
    (item) =>
      item.symbol.toLowerCase() === normalized ||
      item.id.toLowerCase() === normalized ||
      item.shortLabel.toLowerCase() === normalized ||
      item.label.toLowerCase() === normalized,
  );
  return match?.mint ?? null;
}
