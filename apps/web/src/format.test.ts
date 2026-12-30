import type { GuardVerdict } from '@carapace/schemas';
import { describe, expect, it } from 'vitest';
import {
  COINGECKO_API_UTM_URL,
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_UTM_URL,
  GECKOTERMINAL_ATTRIBUTION_TEXT,
  GECKOTERMINAL_UTM_URL,
  QUARANTINE_BODY,
  QUARANTINE_TITLE,
  SAFE_ROUTE_FEE_COPY,
  XSTOCK_COMPUTED_LABEL,
  ZERO_CUSTODY_NOTE,
  ZERO_LLM_BLOCK_BADGE,
  ZERO_LLM_SHORT_CIRCUIT_BADGE,
  formatAtomicToDecimalString,
  formatBpsPercent,
  formatNarrativeCostBadge,
  formatOrderSizeLabel,
  formatPoolAge,
  formatProvenanceLabel,
  formatTradeAmountDisplay,
  formatUsdCompact,
  formatUsdDepth,
  formatUsdPrice,
  getVerdictUiConfig,
  parseDecimalToAtomicString,
  truncateAuditHash,
  truncateMint,
} from './lib/format.js';
import {
  DEFAULT_REPLAY_MINT,
  getDefaultReplaySnapshot,
  getInitialPresets,
  getReplaySnapshotByMint,
  resolveQueryToMint,
} from './lib/replay-data.js';
import { buildSniperCheckRows } from './lib/sniper-rows.js';

const BANNED_COPY_PATTERNS: readonly RegExp[] = [
  /\bAI-powered alpha\b/i,
  /\b100% safe\b/i,
  /\brug-proof\b/i,
  /\bguaranteed\b/i,
  /\bto the moon\b/i,
  /\bape in\b/i,
  /\bdegen\b/i,
  /\bfinancial advice\b/i,
  /\bdeposit\b/i,
  /\bvault\b/i,
  /\bwithdraw\b/i,
  /\byield\b/i,
  /\bstake\b/i,
  /\bpartner with Coingecko\b/i,
  /\bofficial data partner\b/i,
  /\bendorsed by\b/i,
];

const EMOJI_PATTERN = /[\u{1F300}-\u{1FAFF}]/u;

describe('carapace web formatting and truncation', () => {
  it('truncates Solana mints using exact 4-4 pattern', () => {
    expect(truncateMint('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN')).toBe(
      'JUPy...DvCN',
    );
    expect(truncateMint('CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo')).toBe(
      'CKfa...CWxo',
    );
    expect(truncateMint('short')).toBe('short');
  });

  it('truncates SHA-256 audit hashes using exact 10-6 pattern', () => {
    expect(
      truncateAuditHash(
        '187b002eb65844794ebdc3add994b4bde695ca0979112c0d6495dace8e9c7c7e',
      ),
    ).toBe('0x187b002eb6...9c7c7e');
    expect(
      truncateAuditHash(
        '0x9f4a81d2aa11223344556677889900aabbccddeeff00112233445566d04a8c',
      ),
    ).toBe('0x9f4a81d2aa...d04a8c');
  });

  it('formats USD prices, depths, compact FDV, bps %, age, and order sizes', () => {
    expect(formatUsdPrice('0.00063966')).toBe('$0.000640');
    expect(formatUsdPrice('0.18127895')).toBe('$0.1813');
    expect(formatUsdPrice('124.87809156')).toBe('$124.88');
    expect(formatUsdPrice(null)).toBe('N/A');

    expect(formatUsdDepth('3054111.86')).toBe('$3,054,112');
    expect(formatUsdCompact('1243842886.77')).toBe('$1.24B');
    expect(formatUsdCompact('603123.82')).toBe('$603.1K');
    expect(formatBpsPercent(6472)).toBe('64.72%');
    expect(formatBpsPercent(null)).toBe('N/A');
    expect(formatPoolAge(39.65)).toBe('39.6h');
    expect(formatPoolAge(24029.11)).toBe('1,001d');
    expect(formatOrderSizeLabel('500000000')).toBe('500 USDC');
    expect(formatOrderSizeLabel('1000000')).toBe('1 USDC');
    expect(formatOrderSizeLabel('1250000')).toBe('1.25 USDC');
    expect(parseDecimalToAtomicString('1.25', 6)).toBe('1250000');
    expect(parseDecimalToAtomicString('0.000001', 6)).toBe('1');
    expect(parseDecimalToAtomicString('0.0000001', 6)).toBeNull();
    expect(parseDecimalToAtomicString('0', 6)).toBeNull();
    expect(parseDecimalToAtomicString('-1', 6)).toBeNull();
    expect(parseDecimalToAtomicString('1e5', 6)).toBeNull();
    expect(formatAtomicToDecimalString('1250000', 6)).toBe('1.25');
    expect(formatAtomicToDecimalString('1000000000', 9)).toBe('1');
    expect(formatTradeAmountDisplay('123456789', 8, 'SPYx')).toBe(
      '1.23456789 SPYx',
    );
    expect(formatTradeAmountDisplay('1', 8, 'NVDAx')).toBe('0.00000001 NVDAx');
    expect(formatTradeAmountDisplay('12345678', 6, 'JUP')).toBe(
      '12.345678 JUP',
    );
    expect(formatTradeAmountDisplay('12345678', null, 'JUP')).toBe(
      '12,345,678 base units',
    );
  });
});

describe('verdict UI configs and attribution constants', () => {
  it('defines distinct UI configs for all 5 GuardVerdict states', () => {
    const verdicts: readonly GuardVerdict[] = [
      'EXECUTE',
      'CAUTION',
      'WAIT_STALE_NAV',
      'BLOCK_RISK',
      'NO_POOL',
    ];
    for (const verdict of verdicts) {
      const cfg = getVerdictUiConfig(verdict);
      expect(cfg.verdict).toBe(verdict);
      expect(cfg.label).toBe(verdict);
      expect(cfg.headline.length).toBeGreaterThan(10);
    }

    expect(getVerdictUiConfig('EXECUTE')).toMatchObject({
      tone: 'execute',
      swapAllowed: true,
      requiresAck: false,
    });
    expect(getVerdictUiConfig('CAUTION')).toMatchObject({
      tone: 'caution',
      swapAllowed: true,
      requiresAck: true,
    });
    expect(getVerdictUiConfig('WAIT_STALE_NAV')).toMatchObject({
      tone: 'stale',
      swapAllowed: false,
      requiresAck: false,
    });
    expect(getVerdictUiConfig('BLOCK_RISK')).toMatchObject({
      tone: 'block',
      swapAllowed: false,
      requiresAck: false,
    });
    expect(getVerdictUiConfig('NO_POOL')).toMatchObject({
      tone: 'nopool',
      swapAllowed: false,
      requiresAck: false,
    });
  });

  it('includes mandatory CoinGecko and GeckoTerminal UTM attribution URLs', () => {
    expect(COINGECKO_UTM_URL).toBe(
      'https://www.coingecko.com?utm_source=carapace&utm_medium=referral',
    );
    expect(COINGECKO_API_UTM_URL).toBe(
      'https://www.coingecko.com/en/api?utm_source=carapace&utm_medium=referral',
    );
    expect(GECKOTERMINAL_UTM_URL).toBe(
      'https://www.geckoterminal.com?utm_source=carapace&utm_medium=referral',
    );
    expect(COINGECKO_ATTRIBUTION_TEXT).toBe('Data provided by CoinGecko');
    expect(GECKOTERMINAL_ATTRIBUTION_TEXT).toBe(
      'On-chain data provided by GeckoTerminal',
    );
    expect(XSTOCK_COMPUTED_LABEL).toBe(
      'Computed: CoinGecko DEX price vs. equity reference',
    );
  });

  it('formats provenance labels for Analyst, Demo Fallback, and Recorded Replay', () => {
    expect(
      formatProvenanceLabel('LIVE_ANALYST', null, '2026-12-15T08:20:31.057Z'),
    ).toEqual({
      label: 'LIVE · CoinGecko Analyst',
      tone: 'execute',
    });
    expect(
      formatProvenanceLabel('LIVE_DEMO', null, '2026-12-15T08:20:31.057Z'),
    ).toEqual({
      label: 'LIVE · CoinGecko Demo Fallback',
      tone: 'stale',
    });
    expect(
      formatProvenanceLabel(
        'RECORDED_REPLAY',
        '2026-12-15T08:19:25.414Z',
        '2026-12-15T08:20:31.057Z',
      ),
    ).toEqual({
      label: 'REPLAY · 2026-12-15',
      tone: 'caution',
    });
  });
});

describe('replay snapshots and deterministic sniper row derivation', () => {
  it('loads stock-only replay presets with expected verdicts and rows', () => {
    const presets = getInitialPresets();
    expect(presets).toHaveLength(1);
    expect(presets.map((preset) => preset.id)).toEqual(['nvdax-xstock']);

    const defaultSnap = getDefaultReplaySnapshot();
    expect(defaultSnap.mint).toBe(DEFAULT_REPLAY_MINT);
    expect(defaultSnap.mint).toBe(
      'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    );
    expect(defaultSnap.verdict).toBe('CAUTION');
    expect(formatNarrativeCostBadge(defaultSnap)).toBe(
      ZERO_LLM_SHORT_CIRCUIT_BADGE,
    );

    expect(
      getReplaySnapshotByMint('CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo'),
    ).toBeNull();
    expect(
      getReplaySnapshotByMint('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'),
    ).toBeNull();
    expect(
      getReplaySnapshotByMint('52q2iL94y9pF3V4vB1B7eC4hK7uK1F2y1T1111111111'),
    ).toBeNull();
    expect(
      getReplaySnapshotByMint('9NoPoo11111111111111111111111111111111111111'),
    ).toBeNull();
    expect(defaultSnap.symbol).toBe('NVDAx');

    expect(resolveQueryToMint('JUP', presets)).toBeNull();
    expect(resolveQueryToMint('nvdax', presets)).toBe(
      'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    );
    expect(resolveQueryToMint('not-a-mint', presets)).toBeNull();

    for (const preset of presets) {
      const snap = getReplaySnapshotByMint(preset.mint);
      expect(snap).not.toBeNull();
      if (!snap) continue;
      expect(snap.verdict).toBe(preset.expectedVerdictHint);
      const simulation = snap.telemetry.jupiterSimulation;
      expect(simulation.sourceUrl).toBe(
        `https://jup.ag/swap?sell=${snap.mint}&buy=${simulation.inputMint}`,
      );
      expect(JSON.stringify(snap)).not.toContain('https://api.jup.ag/');
      const rows = buildSniperCheckRows(snap);
      expect(rows.length).toBeGreaterThanOrEqual(3);
      for (const row of rows) {
        expect(row.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
        expect(row.sourceUrl.startsWith('https://')).toBe(true);
      }
    }

    const nvdaxSnap = getReplaySnapshotByMint(
      'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    );
    expect(nvdaxSnap).not.toBeNull();
    if (nvdaxSnap) {
      const customRows = buildSniperCheckRows({
        ...nvdaxSnap,
        flags: [
          {
            code: 'EQUITY_OFF_HOURS',
            severity: 'INFO',
            category: 'XSTOCK_PEG',
            message: 'xStocks extended 24/5 session open.',
            sourceUrl: 'https://api.xstocks.fi/api/v2/public/assets/NVDAx',
            observedValue: 'extended (24/5) · +15 bps · 0s age',
          },
          {
            code: 'EQUITY_REFERENCE_STALE',
            severity: 'HIGH',
            category: 'XSTOCK_PEG',
            message: 'DIA Lumina quote stale.',
            sourceUrl: 'https://api.diadata.org/v2/quotation/stocks/NVDA',
            observedValue: '1200s age',
          },
        ],
      });
      expect(customRows[0]).toMatchObject({
        code: 'EQUITY_REFERENCE_STALE',
        status: 'FAIL',
        sourceLabel: 'DIA ↗',
      });
      expect(
        customRows.find((row) => row.code === 'EQUITY_OFF_HOURS')?.sourceLabel,
      ).toBe('xStocks ↗');
    }
  });
});

describe('banned microcopy enforcement', () => {
  it('contains zero banned crypto hype, custody words, or emojis', () => {
    const presets = getInitialPresets();
    const verdictStrings = (
      ['EXECUTE', 'CAUTION', 'WAIT_STALE_NAV', 'BLOCK_RISK', 'NO_POOL'] as const
    ).flatMap((verdict) => {
      const cfg = getVerdictUiConfig(verdict);
      return [cfg.label, cfg.headline, cfg.shortCircuitBadge];
    });

    const copyPool = [
      COINGECKO_ATTRIBUTION_TEXT,
      GECKOTERMINAL_ATTRIBUTION_TEXT,
      XSTOCK_COMPUTED_LABEL,
      SAFE_ROUTE_FEE_COPY,
      QUARANTINE_TITLE,
      QUARANTINE_BODY,
      ZERO_LLM_BLOCK_BADGE,
      ZERO_LLM_SHORT_CIRCUIT_BADGE,
      ZERO_CUSTODY_NOTE,
      ...verdictStrings,
      ...presets.flatMap((p) => [p.label, p.shortLabel]),
    ];

    for (const text of copyPool) {
      expect(EMOJI_PATTERN.test(text)).toBe(false);
      for (const pattern of BANNED_COPY_PATTERNS) {
        expect(pattern.test(text)).toBe(false);
      }
    }
  });
});
