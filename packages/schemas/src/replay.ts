import { z } from 'zod';
import { AtomicAmountSchema, SolanaMintSchema } from './guard-solana.js';

export const ReplayCategorySchema = z.enum([
  'SAFE',
  'TRAP',
  'XSTOCK',
  'NO_POOL',
]);
export type ReplayCategory = z.infer<typeof ReplayCategorySchema>;

export const ReplaySnapshotSchema = z.object({
  fixtureId: z.string().min(1),
  label: z.string().min(1),
  category: ReplayCategorySchema,
  capturedAt: z.string().datetime({ offset: true }),
  mint: SolanaMintSchema,
  inputMint: SolanaMintSchema,
  defaultAmountAtomic: AtomicAmountSchema,
  sources: z.object({
    coingeckoToken: z.unknown(),
    coingeckoInfo: z.unknown(),
    coingeckoPools: z.unknown(),
    solanaMintAccount: z.unknown(),
    solanaLargestAccounts: z.unknown(),
    jupiterEntryOrder: z.unknown(),
    jupiterExitOrder: z.unknown(),
    pythEquityLatest: z.unknown().nullable(),
  }),
});
export type ReplaySnapshotFixture = z.infer<typeof ReplaySnapshotSchema>;

export const ReplayManifestEntrySchema = z.object({
  fixtureId: z.string().min(1),
  file: z.string().min(1),
  category: ReplayCategorySchema,
  mint: SolanaMintSchema,
  symbol: z.string().min(1),
  label: z.string().min(1),
  capturedAt: z.string().datetime({ offset: true }),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ReplayManifestEntry = z.infer<typeof ReplayManifestEntrySchema>;

export const ReplayManifestSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  generatedAt: z.string().datetime({ offset: true }),
  fixtures: z.array(ReplayManifestEntrySchema).min(1),
});
export type ReplayManifest = z.infer<typeof ReplayManifestSchema>;
