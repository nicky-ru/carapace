import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type PresetItem,
  type ReplayManifest,
  ReplayManifestSchema,
  type ReplaySnapshotFixture,
  ReplaySnapshotSchema,
  USDC_MINT,
} from '@carapace/schemas';

export const NO_POOL_PRESET_MINT =
  '9NoPoo11111111111111111111111111111111111111';
export const NO_POOL_FIXTURE_ID = 'no-pool';
export const NO_POOL_CAPTURED_AT = '2026-12-15T08:20:31.057Z';

export interface LoadedReplaySnapshot {
  readonly snapshot: ReplaySnapshotFixture;
  readonly symbol: string;
  readonly sha256: string | null;
  readonly isSyntheticNoPool: boolean;
}

export class ReplayFixtureNotFoundError extends Error {
  readonly code = 'REPLAY_FIXTURE_NOT_FOUND';
  readonly statusCode = 404;

  constructor(mintOrId: string) {
    super(`No verified recorded replay snapshot found for "${mintOrId}"`);
    this.name = 'ReplayFixtureNotFoundError';
  }
}

function resolveReplayDirectory(customDir?: string): string {
  if (customDir) return customDir;

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, '../../../fixtures/replay'),
    path.resolve(process.cwd(), 'fixtures/replay'),
  ];

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'manifest.json'))) {
      return candidate;
    }
  }
  return candidates[0] ?? path.resolve(process.cwd(), 'fixtures/replay');
}

function buildSyntheticNoPoolSnapshot(): ReplaySnapshotFixture {
  return ReplaySnapshotSchema.parse({
    fixtureId: NO_POOL_FIXTURE_ID,
    label: 'Unlisted / No Pool Mint',
    category: 'NO_POOL',
    capturedAt: NO_POOL_CAPTURED_AT,
    mint: NO_POOL_PRESET_MINT,
    inputMint: USDC_MINT,
    defaultAmountAtomic: '100000000',
    sources: {
      coingeckoToken: {
        errors: [{ status: '404', title: 'Not Found' }],
      },
      coingeckoInfo: {
        errors: [{ status: '404', title: 'Not Found' }],
      },
      coingeckoPools: {
        data: [],
      },
      solanaMintAccount: {
        jsonrpc: '2.0',
        result: {
          context: { slot: 481739000 },
          value: {
            data: {
              parsed: {
                info: {
                  decimals: 6,
                  freezeAuthority: null,
                  isInitialized: true,
                  mintAuthority: null,
                  supply: '1000000000000',
                },
                type: 'mint',
              },
              program: 'spl-token',
            },
            owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
          },
        },
        id: 1,
      },
      solanaLargestAccounts: {
        jsonrpc: '2.0',
        result: {
          context: { slot: 481739000 },
          value: [],
        },
        id: 1,
      },
      jupiterEntryOrder: {
        errorCode: 'COULD_NOT_FIND_ANY_ROUTE',
        errorMessage: 'No route found',
      },
      jupiterExitOrder: {
        errorCode: 'NO_ENTRY_ROUTE',
      },
      pythEquityLatest: null,
    },
  });
}

let cachedDefaultBundle:
  | {
      readonly manifest: ReplayManifest;
      readonly entries: readonly LoadedReplaySnapshot[];
    }
  | undefined;

export function loadVerifiedReplayManifest(customDir?: string): ReplayManifest {
  const dir = resolveReplayDirectory(customDir);
  const manifestPath = path.join(dir, 'manifest.json');
  const raw = readFileSync(manifestPath, 'utf8');
  return ReplayManifestSchema.parse(JSON.parse(raw));
}

export function loadReplaySnapshots(
  customDir?: string,
): readonly LoadedReplaySnapshot[] {
  if (!customDir && cachedDefaultBundle) {
    return cachedDefaultBundle.entries;
  }

  const dir = resolveReplayDirectory(customDir);
  const manifest = loadVerifiedReplayManifest(dir);
  const entries: LoadedReplaySnapshot[] = [];

  for (const entry of manifest.fixtures) {
    const filePath = path.join(dir, entry.file);
    const bytes = readFileSync(filePath);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== entry.sha256) {
      throw new Error(
        `Replay fixture SHA-256 mismatch for ${entry.file}: expected ${entry.sha256}, got ${digest}`,
      );
    }
    const snapshot = ReplaySnapshotSchema.parse(
      JSON.parse(bytes.toString('utf8')),
    );
    if (
      snapshot.fixtureId !== entry.fixtureId ||
      snapshot.mint !== entry.mint
    ) {
      throw new Error(
        `Replay fixture metadata mismatch for ${entry.file} (${entry.fixtureId})`,
      );
    }
    entries.push({
      snapshot,
      symbol: entry.symbol,
      sha256: digest,
      isSyntheticNoPool: false,
    });
  }

  entries.push({
    snapshot: buildSyntheticNoPoolSnapshot(),
    symbol: 'NOPOOL',
    sha256: null,
    isSyntheticNoPool: true,
  });

  if (!customDir) {
    cachedDefaultBundle = { manifest, entries };
  }

  return entries;
}

export function findReplaySnapshotByMintOrId(
  mintOrId: string,
  customDir?: string,
): LoadedReplaySnapshot | null {
  const normalized = mintOrId.trim();
  const entries = loadReplaySnapshots(customDir);
  return (
    entries.find(
      (item) =>
        item.snapshot.mint === normalized ||
        item.snapshot.fixtureId === normalized,
    ) ?? null
  );
}

export function listReplayPresetDefinitions(
  customDir?: string,
): readonly PresetItem[] {
  const entries = loadReplaySnapshots(customDir);
  return entries.map((entry) => {
    const expectedVerdictHint =
      entry.snapshot.category === 'SAFE'
        ? 'EXECUTE'
        : entry.snapshot.category === 'NO_POOL'
          ? 'NO_POOL'
          : entry.snapshot.fixtureId === 'nvdax-xstock'
            ? 'WAIT_STALE_NAV'
            : 'BLOCK_RISK';

    return {
      id: entry.snapshot.fixtureId,
      label: entry.snapshot.label,
      category: entry.snapshot.category,
      mint: entry.snapshot.mint,
      symbol: entry.symbol,
      inputMint: entry.snapshot.inputMint,
      defaultAmountAtomic: entry.snapshot.defaultAmountAtomic,
      replayFixtureId: entry.snapshot.fixtureId,
      expectedVerdictHint,
    };
  });
}
