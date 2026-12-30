import type { SolanaGuardResponse } from '@carapace/schemas';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SafeRoutePanel } from '../components/SafeRoutePanel.js';
import { equityExamples, isCurrentTrade, routeActions } from './equity.js';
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
});
