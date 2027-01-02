import type {
  SafeRouteBuildResponse,
  SolanaGuardResponse,
} from '@carapace/schemas';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SafeRoutePanel } from '../components/SafeRoutePanel.js';
import {
  type EquityPriceCheckNotice,
  equityExamples,
  evaluateSwapBuildReview,
  isCurrentTrade,
  routeActions,
} from './equity.js';
import { getDefaultReplaySnapshot } from './replay-data.js';
import { buildSniperCheckRows } from './sniper-rows.js';

const sample = getDefaultReplaySnapshot();
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';

function makeLiveEquityGuard(
  overrides: Partial<SolanaGuardResponse> = {},
): SolanaGuardResponse {
  const guard = structuredClone(sample);
  guard.dataMode = 'LIVE';
  guard.recordedAt = null;
  guard.telemetry.issuerVerification = {
    issuer: 'xstocks-ecosystem',
    status: 'VERIFIED',
    source: 'PINNED',
  };
  return {
    ...guard,
    ...overrides,
  };
}

function renderPanel(
  guard: SolanaGuardResponse,
  options: {
    readonly quoteChanged?: boolean;
    readonly cautionAck?: boolean;
    readonly connected?: boolean;
    readonly explaining?: boolean;
    readonly equityPriceNotice?: EquityPriceCheckNotice | null | undefined;
    readonly priceCheckReviewPending?: boolean | undefined;
  } = {},
) {
  const noop = vi.fn();
  return renderToStaticMarkup(
    createElement(SafeRoutePanel, {
      guard,
      connected: options.connected ?? true,
      quoteChanged: options.quoteChanged ?? false,
      explaining: options.explaining ?? false,
      tradeSide: 'buy',
      walletCapability: {
        canSign: true,
        source: 'wallet-standard',
        transactionVersion: 1,
      },
      cautionAck: options.cautionAck ?? false,
      signingAction: null,
      signingPhase: null,
      ...(options.equityPriceNotice !== undefined
        ? { equityPriceNotice: options.equityPriceNotice }
        : {}),
      ...(options.priceCheckReviewPending !== undefined
        ? { priceCheckReviewPending: options.priceCheckReviewPending }
        : {}),
      onCautionAckChange: noop,
      onSignSwap: noop,
      onAnchorMemo: noop,
      onRunLiveCheck: noop,
      onCheckPending: noop,
    }),
  );
}

function getActionStackButtons(html: string): string[] {
  const stack = html.split('c-action-stack')[1] ?? '';
  return stack.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
}

describe('equity safety UI rendering', () => {
  it('renders INFO MARKET_UNAVAILABLE as PASS (never WARN or FAIL), while preserving WARN for MEDIUM', () => {
    const infoGuard = makeLiveEquityGuard({
      verdict: 'EXECUTE',
      riskScore: 0,
      reasonCodes: ['MARKET_UNAVAILABLE'],
      flags: [
        {
          code: 'MARKET_UNAVAILABLE',
          severity: 'INFO',
          category: 'LIQUIDITY',
          message: 'Optional market evidence unavailable.',
          observedValue: 'Market provider disabled',
          sourceUrl: `https://www.geckoterminal.com/solana/tokens/${NVDAX_MINT}`,
        },
      ],
      safeRoute: {
        ...sample.safeRoute,
        allowed: true,
        requiresCautionAck: false,
      },
    });
    const infoRows = buildSniperCheckRows(infoGuard);
    const infoRow = infoRows.find((row) => row.code === 'MARKET_UNAVAILABLE');
    expect(infoRow).toMatchObject({
      status: 'PASS',
      tone: 'execute',
      observedValue: 'Market provider disabled',
    });
    expect(infoRows.some((row) => row.code === 'POOL_DEPTH_HEALTHY')).toBe(
      false,
    );

    const mediumGuard = makeLiveEquityGuard({
      verdict: 'CAUTION',
      riskScore: 20,
      reasonCodes: ['MARKET_UNAVAILABLE'],
      flags: [
        {
          code: 'MARKET_UNAVAILABLE',
          severity: 'MEDIUM',
          category: 'LIQUIDITY',
          message: 'Market telemetry provider unavailable.',
          observedValue: 'provider degraded',
          sourceUrl: `https://www.geckoterminal.com/solana/tokens/${NVDAX_MINT}`,
        },
      ],
    });
    const mediumRow = buildSniperCheckRows(mediumGuard).find(
      (row) => row.code === 'MARKET_UNAVAILABLE',
    );
    expect(mediumRow).toMatchObject({
      status: 'WARN',
      tone: 'caution',
    });
  });

  it('blocks confirmed halts with swapBlocked=true, needsAck=false, no ack checkbox, and disabled swap button', () => {
    const haltedGuard = makeLiveEquityGuard({
      verdict: 'WAIT_STALE_NAV',
      riskScore: 35,
      reasonCodes: ['EQUITY_MARKET_CLOSED'],
      flags: [
        {
          code: 'EQUITY_MARKET_CLOSED',
          severity: 'HIGH',
          category: 'XSTOCK_PEG',
          message: 'xStocks issuer reports trading is halted.',
          observedValue: 'xStocks trading halted',
          sourceUrl: 'https://api.xstocks.fi/api/v2/public/assets',
        },
      ],
      safeRoute: {
        ...sample.safeRoute,
        allowed: false,
        requiresCautionAck: false,
      },
    });

    expect(routeActions(haltedGuard, true, false)).toMatchObject({
      swapBlocked: true,
      needsAck: false,
      swap: false,
    });
    expect(routeActions(haltedGuard, true, true)).toMatchObject({
      swapBlocked: true,
      needsAck: false,
      swap: false,
    });

    const html = renderPanel(haltedGuard, { cautionAck: true });
    expect(html).not.toContain('caution-ack-checkbox');
    expect(html).toContain('Swap Blocked by Policy (WAIT_STALE_NAV)');
    const buttons = getActionStackButtons(html);
    expect(buttons[0]).toContain('disabled=""');
    expect(buttons[0]).toContain('Swap Blocked by Policy (WAIT_STALE_NAV)');
  });

  it('disables wallet signing actions for stale, mismatched, and recorded replay states', () => {
    const cautionGuard = makeLiveEquityGuard({
      verdict: 'CAUTION',
      safeRoute: {
        ...sample.safeRoute,
        allowed: true,
        requiresCautionAck: true,
      },
    });

    // Stale quote (quoteChanged: true) disables both swap and memo buttons and hides ack checkbox.
    const staleHtml = renderPanel(cautionGuard, {
      quoteChanged: true,
      cautionAck: true,
    });
    expect(staleHtml).toContain(
      'Run the guard again to check the updated trade before signing.',
    );
    expect(staleHtml).not.toContain('caution-ack-checkbox');
    const staleButtons = getActionStackButtons(staleHtml);
    expect(staleButtons).toHaveLength(2);
    expect(staleButtons[0]).toContain('disabled=""');
    expect(staleButtons[1]).toContain('disabled=""');

    // Mismatched trade (wrong amount, wrong side, wrong mint) disables swap and memo actions.
    expect(isCurrentTrade(cautionGuard, sample.mint, 'buy', '100.000001')).toBe(
      false,
    );
    expect(isCurrentTrade(cautionGuard, sample.mint, 'sell', '100')).toBe(
      false,
    );
    expect(
      isCurrentTrade(cautionGuard, 'OtherMint1111111111', 'buy', '100'),
    ).toBe(false);
    expect(routeActions(cautionGuard, false, true)).toMatchObject({
      needsAck: false,
      swap: false,
      memo: false,
    });

    // Recorded sample disables both wallet actions while keeping Run Live Check enabled.
    expect(sample.dataMode).toBe('RECORDED_REPLAY');
    expect(routeActions(sample, true, true)).toMatchObject({
      needsAck: false,
      swap: false,
      memo: false,
    });
    const replayHtml = renderPanel(sample, { cautionAck: true });
    expect(replayHtml).toContain('Recorded Replay Snapshot');
    expect(replayHtml).toContain('Live Check Required to Sign');
    expect(replayHtml).not.toContain('caution-ack-checkbox');
    const replayButtons = getActionStackButtons(replayHtml);
    expect(replayButtons).toHaveLength(3);
    expect(replayButtons[0]).toContain('Run Live Check');
    expect(replayButtons[0]).not.toContain('disabled=""');
    expect(replayButtons[1]).toContain('disabled=""');
    expect(replayButtons[2]).toContain('disabled=""');
    expect(equityExamples.length).toBeGreaterThanOrEqual(4);
  });

  it('shows unchecked equity fill notice before signing only on eligible non-fresh live trades (#94)', () => {
    const baseSafeRoute = {
      ...sample.safeRoute,
      allowed: true,
      requiresCautionAck: true,
    };

    const closedGuard = makeLiveEquityGuard({
      verdict: 'CAUTION',
      reasonCodes: ['EQUITY_MARKET_CLOSED'],
      safeRoute: baseSafeRoute,
    });
    closedGuard.telemetry.xstockPeg.referenceStatus = 'UNAVAILABLE';
    closedGuard.telemetry.xstockPeg.marketSession = 'CLOSED';
    const closedHtml = renderPanel(closedGuard);
    expect(closedHtml).toContain('id="unchecked-equity-fill-notice"');
    expect(closedHtml).toContain(
      'Equity Price Check Skipped · EQUITY_MARKET_CLOSED',
    );
    expect(closedHtml).toContain('150 bps slippage limit');
    expect(closedHtml).toContain(
      'aria-describedby="unchecked-equity-fill-notice"',
    );

    const issuerGuard = makeLiveEquityGuard({
      verdict: 'CAUTION',
      reasonCodes: ['ISSUER_QUOTE_UNVERIFIED_AGE'],
      safeRoute: baseSafeRoute,
    });
    issuerGuard.telemetry.xstockPeg.referenceStatus = 'UNVERIFIED_AGE';
    issuerGuard.telemetry.xstockPeg.marketSession = 'EXTENDED';
    expect(renderPanel(issuerGuard)).toContain(
      'Equity Price Check Skipped · ISSUER_QUOTE_UNVERIFIED_AGE',
    );

    // Server build notice overrides guard notice and pauses with clear CTA when pending review
    const overrideHtml = renderPanel(issuerGuard, {
      cautionAck: true,
      equityPriceNotice: {
        reason: 'EQUITY_MARKET_CLOSED',
        message: 'Server shifted to closed market.',
      },
      priceCheckReviewPending: true,
    });
    expect(overrideHtml).toContain(
      'Equity Price Check Skipped · EQUITY_MARKET_CLOSED',
    );
    expect(overrideHtml).toContain('Server shifted to closed market.');
    expect(overrideHtml).toContain('Continue without equity price check');

    // Hidden on FRESH EXECUTE, FRESH CAUTION, blocked trades, quoteChanged, unverified identity, and replay
    const freshExecute = makeLiveEquityGuard({
      verdict: 'EXECUTE',
      reasonCodes: ['CLEAN_PASS'],
      safeRoute: {
        ...sample.safeRoute,
        allowed: true,
        requiresCautionAck: false,
      },
    });
    freshExecute.telemetry.xstockPeg.referenceStatus = 'FRESH';
    expect(renderPanel(freshExecute)).not.toContain(
      'unchecked-equity-fill-notice',
    );

    const freshCaution = makeLiveEquityGuard({
      verdict: 'CAUTION',
      reasonCodes: ['HIGH_HOLDER_CONCENTRATION'],
      safeRoute: baseSafeRoute,
    });
    freshCaution.telemetry.xstockPeg.referenceStatus = 'FRESH';
    expect(renderPanel(freshCaution)).not.toContain(
      'unchecked-equity-fill-notice',
    );

    const blockedStale = makeLiveEquityGuard({
      verdict: 'WAIT_STALE_NAV',
      reasonCodes: ['EQUITY_REFERENCE_STALE'],
      safeRoute: {
        ...sample.safeRoute,
        allowed: false,
        requiresCautionAck: false,
      },
    });
    blockedStale.telemetry.xstockPeg.referenceStatus = 'STALE';
    expect(renderPanel(blockedStale)).not.toContain(
      'unchecked-equity-fill-notice',
    );

    const blockedRisk = makeLiveEquityGuard({
      verdict: 'BLOCK_RISK',
      reasonCodes: ['ISSUER_AUTHORITY_MISMATCH'],
      safeRoute: {
        ...sample.safeRoute,
        allowed: false,
        requiresCautionAck: false,
      },
    });
    expect(renderPanel(blockedRisk)).not.toContain(
      'unchecked-equity-fill-notice',
    );

    expect(renderPanel(closedGuard, { quoteChanged: true })).not.toContain(
      'unchecked-equity-fill-notice',
    );

    const unverified = makeLiveEquityGuard({
      verdict: 'CAUTION',
      reasonCodes: ['UNVERIFIED_INSTRUMENT_IDENTITY'],
      safeRoute: baseSafeRoute,
    });
    unverified.telemetry.xstockPeg.referenceStatus = 'UNAVAILABLE';
    expect(renderPanel(unverified)).not.toContain(
      'unchecked-equity-fill-notice',
    );

    expect(renderPanel(sample)).not.toContain('unchecked-equity-fill-notice');
  });

  it('suppresses unchecked fill warning when build verified pricing at 70 bps and pauses without preflight when reason shifts', () => {
    const baseSafeRoute = {
      ...sample.safeRoute,
      allowed: true,
      requiresCautionAck: true,
    };
    const closedGuard = makeLiveEquityGuard({
      verdict: 'CAUTION',
      reasonCodes: ['EQUITY_MARKET_CLOSED'],
      safeRoute: baseSafeRoute,
    });
    closedGuard.telemetry.xstockPeg.referenceStatus = 'UNAVAILABLE';
    closedGuard.telemetry.xstockPeg.marketSession = 'CLOSED';

    const baseBuilt: SafeRouteBuildResponse = {
      unsignedTransactionBase64: 'AQAAAAAAAA==',
      transactionVersion: 1,
      lastValidBlockHeight: 1,
      auditHash: 'a'.repeat(64),
      memoText: null,
      protocolFeeBps: 0,
      feeAccountUsed: null,
      inputMint: sample.telemetry.jupiterSimulation.inputMint,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: false,
      simulationSummary: {
        inAmountAtomic: '1000000',
        outAmountAtomic: '1000',
        minOutAmountAtomic: '993',
        priceImpactBps: 0,
        router: 'Metis',
        effectiveSlippageBps: 70,
      },
      expiresAt: '2027-01-02T14:49:00Z',
      validForSeconds: 60,
      signingGuidance: 'Rebuild before signing.',
    };

    // Finding 1: build verified pricing at 70 bps -> equityPriceNotice is null -> warning cleared
    const freshBuildReview = evaluateSwapBuildReview({
      guard: closedGuard,
      built: { ...baseBuilt, equityPriceChecked: true },
      simInputMint: sample.telemetry.jupiterSimulation.inputMint,
      taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      requireFreshReference: false,
      reviewedAccounts: undefined,
      reviewedEquityReason: undefined,
    });
    expect(freshBuildReview.kind).toBe('proceed');
    if (freshBuildReview.kind !== 'proceed') {
      throw new Error('Expected proceed result');
    }
    expect(freshBuildReview.state.equityPriceNotice).toBeNull();
    const freshVerifiedHtml = renderPanel(closedGuard, {
      cautionAck: true,
      equityPriceNotice: freshBuildReview.state.equityPriceNotice,
      priceCheckReviewPending: freshBuildReview.state.priceCheckReviewPending,
    });
    expect(freshVerifiedHtml).not.toContain('unchecked-equity-fill-notice');
    expect(freshVerifiedHtml).not.toContain('150 bps');

    // Before build or after a funding error, equityPriceNotice is undefined -> fallback warning stays visible
    expect(
      renderPanel(closedGuard, {
        cautionAck: true,
        equityPriceNotice: undefined,
      }),
    ).toContain('id="unchecked-equity-fill-notice"');

    // Finding 2: optional preflight omitted + shifted unchecked reason -> pauses for review with server notice
    const issuerGuard = makeLiveEquityGuard({
      verdict: 'CAUTION',
      reasonCodes: ['ISSUER_QUOTE_UNVERIFIED_AGE'],
      safeRoute: baseSafeRoute,
    });
    issuerGuard.telemetry.xstockPeg.referenceStatus = 'UNVERIFIED_AGE';
    issuerGuard.telemetry.xstockPeg.marketSession = 'EXTENDED';
    const shiftedReview = evaluateSwapBuildReview({
      guard: issuerGuard,
      built: {
        ...baseBuilt,
        simulationSummary: {
          ...baseBuilt.simulationSummary,
          effectiveSlippageBps: 150,
        },
        equityPriceChecked: false,
        equityPriceCheckReason: 'EQUITY_MARKET_CLOSED',
        equityPriceCheckMessage: 'Closed during build without preflight.',
      },
      simInputMint: sample.telemetry.jupiterSimulation.inputMint,
      taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      requireFreshReference: false,
      reviewedAccounts: undefined,
      reviewedEquityReason: undefined,
    });
    expect(shiftedReview.kind).toBe('review_pending');
    if (shiftedReview.kind !== 'review_pending') {
      throw new Error('Expected review_pending result');
    }
    const pausedHtml = renderPanel(issuerGuard, {
      cautionAck: true,
      equityPriceNotice: shiftedReview.state.equityPriceNotice,
      priceCheckReviewPending: shiftedReview.state.priceCheckReviewPending,
    });
    expect(pausedHtml).toContain(
      'Equity Price Check Skipped · EQUITY_MARKET_CLOSED',
    );
    expect(pausedHtml).toContain('Closed during build without preflight.');
    expect(pausedHtml).toContain('Continue without equity price check');
  });
});
