import type { SolanaGuardResponse } from '@carapace/schemas';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EquityProofStrip } from '../components/EquityProofStrip.js';
import { KpiStrip } from '../components/KpiStrip.js';
import { SafeRoutePanel } from '../components/SafeRoutePanel.js';
import { SniperChecksTable } from '../components/SniperChecksTable.js';
import { fetchAssets, fetchSolanaGuard } from './api-client.js';
import {
  WEB_SWAP_SLIPPAGE_BPS,
  equityExamples,
  evaluateSwapBuildReview,
  extractBuildEquityPriceNotice,
  isCurrentTrade,
  matchesTrade,
  needsEquityPriceReview,
  policyNotice,
  routeActions,
  securityEvidence,
  uncheckedEquityPriceNotice,
} from './equity.js';
import { KNOWN_TOKEN_DECIMALS, USDC_INPUT_MINT } from './format.js';
import { getDefaultReplaySnapshot, resolveQueryToMint } from './replay-data.js';
import { buildSniperCheckRows } from './sniper-rows.js';

const sample = getDefaultReplaySnapshot();
function live(sell = false): SolanaGuardResponse {
  const guard = structuredClone(sample);
  guard.dataMode = 'LIVE';
  guard.recordedAt = null;
  guard.telemetry.issuerVerification = {
    issuer: sell ? 'circle' : 'xstocks-ecosystem',
    status: 'VERIFIED',
    source: 'PINNED',
  };
  if (sell) {
    guard.mint = USDC_INPUT_MINT;
    guard.symbol = 'USDC';
    const telemetry = guard.telemetry;
    telemetry.heldToken = {
      mint: sample.mint,
      symbol: 'NVDAx',
      issuerStatus: 'VERIFIED',
      extensions: telemetry.token2022Extensions,
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
    };
    telemetry.token2022Extensions = [];
    Object.assign(telemetry.jupiterSimulation, {
      inputMint: sample.mint,
      inputMintSymbol: 'NVDAx',
      inputMintDecimals: 8,
    });
  }
  return guard;
}

describe('equity workbench evidence', () => {
  it('preserves reviewed pricing requirements for acknowledged buys and sells', () => {
    for (const sell of [true, false]) {
      const guard = live(sell);
      for (const status of [
        'FRESH',
        'UNVERIFIED_AGE',
        'UNAVAILABLE',
      ] as const) {
        Object.assign(guard.telemetry.xstockPeg, { referenceStatus: status });
        expect(routeActions(guard, true, true).requireFreshReference).toBe(
          status === 'FRESH',
        );
      }
    }
  });
  it('binds both actions to the exact live purchase or sale, including atomic precision', () => {
    for (const sell of [true, false]) {
      const guard = live(sell);
      const side = sell ? 'sell' : 'buy';
      const amount = sell ? '1' : '100';
      expect(isCurrentTrade(guard, sample.mint, side, amount)).toBe(true);
      expect(routeActions(guard, true, false)).toMatchObject({
        swap: false,
        memo: true,
        needsAck: true,
      });
      expect(routeActions(guard, true, true)).toMatchObject({
        swap: true,
        memo: true,
      });
      for (const current of [
        isCurrentTrade(
          guard,
          sample.mint,
          side,
          sell ? '1.00000001' : '100.000001',
        ),
        isCurrentTrade(guard, sample.mint, sell ? 'buy' : 'sell', amount),
        isCurrentTrade(guard, 'anotherMint', side, amount),
        matchesTrade(guard, guard.mint, 'wrong-input', '100000000'),
      ]) {
        expect(current).toBe(false);
        expect(routeActions(guard, current, true)).toMatchObject({
          swap: false,
          memo: false,
        });
      }
      guard.recordedAt = sample.recordedAt;
      expect(routeActions(guard, true, true)).toMatchObject({
        swap: false,
        memo: false,
      });
    }
  });
  it('does not let settlement identity, missing evidence or acknowledgment authorize a sale', () => {
    const guard = live(true);
    const held = guard.telemetry.heldToken;
    if (!held) throw new Error('Missing held sample');
    for (const status of ['REJECTED', 'UNLISTED', 'UNAVAILABLE'] as const) {
      held.issuerStatus = status;
      expect(routeActions(guard, true, true)).toMatchObject({
        swap: false,
        memo: false,
      });
    }
    held.issuerStatus = 'VERIFIED';
    held.mint = guard.mint;
    expect(securityEvidence(guard).verified).toBe(false);
    guard.telemetry.heldToken = undefined;
    expect(securityEvidence(guard).verified).toBe(false);
  });
  it('keeps the stricter web swap gate separate from verified memo receipts', () => {
    const guard = live();
    for (const verdict of [
      'BLOCK_RISK',
      'NO_POOL',
      'WAIT_STALE_NAV',
    ] as const) {
      guard.verdict = verdict;
      expect(routeActions(guard, true, true)).toMatchObject({
        swap: false,
        memo: true,
      });
    }
    guard.verdict = 'EXECUTE';
    guard.safeRoute.allowed = false;
    expect(routeActions(guard, true, true).swap).toBe(false);
    guard.safeRoute.allowed = true;
    guard.reasonCodes = ['ISSUER_AUTHORITY_MISMATCH'];
    expect(routeActions(guard, true, true)).toMatchObject({
      swap: false,
      memo: false,
    });
    guard.reasonCodes = [];
    guard.telemetry.issuerVerification = undefined;
    expect(routeActions(guard, true, true)).toMatchObject({
      swap: false,
      memo: false,
    });
  });
  it('shows the Dec 30 capture independently of the older full API replay', () => {
    const proof = renderToStaticMarkup(
      createElement(EquityProofStrip, {
        guard: null,
        disabled: false,
        onRunLive: vi.fn(),
      }),
    );
    for (const word of [
      'RECORDED SAMPLE',
      'DEC 30, 2026',
      'VERIFIED',
      'OVERNIGHT',
      'CAUTION',
      'EQUITY REFERENCE',
      'xStocks · Age unverified · +9 bps',
      'ROUND-TRIP LOSS',
      '21 bps',
      '20/100',
      'Run Live NVDAx',
      '$140.72',
      '100 USDC',
      'Inspect Recorded Sample',
    ])
      expect(proof).toContain(word);
    const html = renderToStaticMarkup(
      createElement(KpiStrip, { guard: sample }),
    );
    expect(html).toContain('Equity spread unavailable');
    expect(html).not.toContain('Computed:');
    expect(html).toContain('Halt status unverified');
    expect(html).toContain('20 bps');
    expect(routeActions(sample, true, true)).toMatchObject({
      swap: false,
      memo: false,
    });
  });
  it('shows the issuer price even when its age or the spread cannot be verified', () => {
    const guard = live();
    guard.evaluatedAt = '2026-12-30T06:35:43.906Z';
    guard.flags = [];
    guard.reasonCodes = ['ISSUER_QUOTE_UNVERIFIED_AGE', 'MARKET_UNAVAILABLE'];
    guard.telemetry.market.available = false;
    const peg = guard.telemetry.xstockPeg;
    Object.assign(peg, {
      referenceSource: 'XSTOCKS_ISSUER',
      referenceStatus: 'UNVERIFIED_AGE',
      referencePriceUsd: '140.72',
      dexPriceSource: 'JUPITER_USDC_EXECUTION',
      dexPriceUsd: '140.85',
      spreadBps: 9,
    });
    const proof = () =>
      renderToStaticMarkup(
        createElement(EquityProofStrip, {
          guard,
          disabled: false,
          onRunLive: null,
        }),
      );
    const kpis = () => renderToStaticMarkup(createElement(KpiStrip, { guard }));
    expect(proof()).toContain('LIVE CHECK');
    expect(proof()).toContain('DEC 30, 2026');
    expect(proof()).not.toContain('$99.79');
    for (const html of [proof(), kpis()]) {
      expect(html).toContain('>$140.72<');
      expect(html).toContain('xStocks · Age unverified · +9 bps');
      expect(html).not.toContain('No reference');
    }
    expect(kpis()).toContain('Jupiter execution $140.85/share');
    peg.dexPriceUsd = null;
    peg.spreadBps = null;
    for (const html of [proof(), kpis()]) {
      expect(html).toContain('>$140.72<');
      expect(html).toContain('Age unverified · Spread unavailable');
      expect(html).not.toContain('+9 bps');
    }
    expect(kpis()).toContain('xStocks $140.72 (UNVERIFIED_AGE');
    peg.referencePriceUsd = null;
    peg.referenceStatus = 'UNAVAILABLE';
    expect(proof()).toContain('No reference for this check');
    expect(proof()).not.toContain('$140.72');
  });
  it('separates USDC authority from both successful and failed sell identities', () => {
    const guard = live(true);
    const settlement = guard.flags.find(
      (f) => f.code === 'REGULATED_RWA_AUTHORITY',
    );
    if (!settlement) throw new Error('Missing authority fixture');
    settlement.sourceUrl = `https://solscan.io/token/${USDC_INPUT_MINT}`;
    const issuerRows = () =>
      buildSniperCheckRows(guard).filter(
        (r) => r.checkTitle === 'Issuer Authenticity',
      );
    expect(issuerRows()).toMatchObject([
      { status: 'PASS', sourceUrl: `https://solscan.io/token/${sample.mint}` },
    ]);
    guard.reasonCodes.push('ISSUER_AUTHORITY_MISMATCH');
    guard.flags.push({
      ...settlement,
      code: 'ISSUER_AUTHORITY_MISMATCH',
      severity: 'CRITICAL',
      sourceUrl: `https://solscan.io/token/${sample.mint}`,
    });
    expect(issuerRows()).toMatchObject([{ status: 'FAIL' }]);
    expect(buildSniperCheckRows(guard)).toContainEqual(
      expect.objectContaining({
        checkTitle: 'Settlement Asset Authority',
        sourceUrl: settlement.sourceUrl,
        status: 'PASS',
      }),
    );
    expect(
      buildSniperCheckRows(live()).find((r) => r.code === settlement.code)
        ?.checkTitle,
    ).toBe('Issuer Authenticity');
  });
  it('uses held controls on sales and disables both buttons on identity failure', () => {
    const guard = live(true);
    const table = renderToStaticMarkup(
      createElement(SniperChecksTable, { guard }),
    );
    expect(table).toContain('permanentDelegate (regulated issuer');
    expect(table).toContain('Token-2022 controls');
    guard.reasonCodes = ['UNVERIFIED_INSTRUMENT_IDENTITY'];
    const action = vi.fn();
    const panel = renderToStaticMarkup(
      createElement(SafeRoutePanel, {
        guard,
        connected: true,
        quoteChanged: false,
        tradeSide: 'sell',
        walletCapability: {
          canSign: true,
          source: 'wallet-standard',
          transactionVersion: 1,
        },
        cautionAck: true,
        signingAction: null,
        signingPhase: null,
        onCautionAckChange: action,
        onSignSwap: action,
        onAnchorMemo: action,
        onRunLiveCheck: action,
        onCheckPending: action,
      }),
    );
    expect(panel).toContain('You sell 1 NVDAx');
    expect(
      panel.split('c-action-stack')[1]?.match(/disabled=""/g),
    ).toHaveLength(2);
  });
  it('requires positive evidence for clean references and sessions', () => {
    const guard = live();
    guard.flags = [];
    guard.reasonCodes = [];
    const peg = guard.telemetry.xstockPeg;
    Object.assign(peg, {
      marketSession: 'REGULAR',
      xstockTradingOpen: true,
      referenceSource: 'DIA_LUMINA',
      referenceSourceUrl: 'https://api.diadata.org/v2/quotation/stocks/NVDA',
      referenceStatus: 'FRESH',
      referencePriceUsd: '124.53',
      spreadBps: 0,
    });
    const codes = () => buildSniperCheckRows(guard).map((row) => row.code);
    expect(codes()).toEqual(
      expect.arrayContaining([
        'EQUITY_SESSION_REGULAR',
        'ISSUER_VERIFIED',
        'EQUITY_REFERENCE_ALIGNED',
      ]),
    );
    for (const spread of [76, -151, null]) {
      peg.spreadBps = spread;
      expect(codes()).not.toContain('EQUITY_REFERENCE_ALIGNED');
    }
    peg.spreadBps = 0;
    for (const status of ['STALE', 'UNVERIFIED_AGE', 'UNAVAILABLE'] as const) {
      peg.referenceStatus = status;
      expect(codes()).not.toContain('EQUITY_REFERENCE_ALIGNED');
    }
    peg.xstockTradingOpen = null;
    expect(codes()).not.toContain('EQUITY_SESSION_REGULAR');
  });
  it('distinguishes absent loss from confirmed missing routes', () => {
    const guard = live();
    guard.telemetry.jupiterSimulation.roundTripLossBps = null;
    const html = () => renderToStaticMarkup(createElement(KpiStrip, { guard }));
    expect(html()).toContain('UNAVAILABLE');
    expect(html()).not.toContain('NO ROUTE');
    expect(
      buildSniperCheckRows(guard).some(
        (row) => row.code === 'EXIT_ROUTE_VERIFIED',
      ),
    ).toBe(false);
    guard.reasonCodes = ['NO_EXIT_ROUTE'];
    expect(html()).toContain('NO ROUTE');
  });
  it('offers four local examples and reports limited discovery', async () => {
    expect(equityExamples.map((a) => a.symbol)).toEqual([
      'NVDAx',
      'TSLAx',
      'AAPLx',
      'SPYx',
    ]);
    for (const item of equityExamples) {
      expect(KNOWN_TOKEN_DECIMALS[item.mint]).toBe(8);
      expect(resolveQueryToMint(item.symbol, equityExamples)).toBe(item.mint);
    }
    vi.stubGlobal('fetch', async () =>
      Response.json(equityExamples, {
        headers: { 'X-Registry-Status': 'partial' },
      }),
    );
    expect(await fetchAssets()).toEqual({
      assets: equityExamples,
      partial: true,
    });
  });
  it.each([
    ['UNSUPPORTED_INSTRUMENT', 'USDC, USDT, SOL'],
    ['POLICY_GATE_BLOCKED', 'blocked'],
    ['GUARD_UPSTREAM_DEGRADED', 'Retry after 2 seconds'],
    ['REPLAY_SWAP_BLOCKED', 'new live check'],
    ['GUARD_EVIDENCE_MISMATCH', 'new live check'],
  ])('preserves structured guidance for %s', async (error, expected) => {
    const policy = {
      reasonCode: 'UNSUPPORTED_SETTLEMENT_ASSET',
      reasonCodes: ['ISSUER_AUTHORITY_MISMATCH'],
      supportedIssuers: ['xstocks-ecosystem'],
      supportedSettlementAssets: ['USDC', 'USDT', 'SOL'],
      degradedReasonCodes: ['ISSUER_VERIFICATION_UNAVAILABLE'],
      requiresCautionAck: false,
    };
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { error, ...policy },
        {
          status: error === 'GUARD_UPSTREAM_DEGRADED' ? 503 : 422,
          headers: { 'Retry-After': '2' },
        },
      ),
    );
    const result = await fetchSolanaGuard({ mint: sample.mint }).catch(
      (e: unknown) => e,
    );
    expect(result).toMatchObject({
      ...policy,
      code: error,
      retryAfterSeconds: 2,
    });
    expect(policyNotice(result)).toContain(expected);
  });

  it('builds and compares unchecked equity price notices across reference states', () => {
    const guard = live();
    const peg = guard.telemetry.xstockPeg;

    peg.referenceStatus = 'FRESH';
    expect(uncheckedEquityPriceNotice(guard)).toBeNull();

    peg.referenceStatus = 'UNAVAILABLE';
    peg.marketSession = 'CLOSED';
    guard.reasonCodes = ['EQUITY_MARKET_CLOSED'];
    const closedNotice = uncheckedEquityPriceNotice(guard);
    expect(closedNotice?.reason).toBe('EQUITY_MARKET_CLOSED');
    expect(closedNotice?.message).toContain(
      `Swap fill is not checked against a fresh equity reference because equity markets are closed. Only transaction structure and the ${WEB_SWAP_SLIPPAGE_BPS} bps slippage limit are checked (70 bps fresh-price cap inactive).`,
    );

    peg.marketSession = 'REGULAR';
    guard.reasonCodes = ['EQUITY_REFERENCE_UNAVAILABLE'];
    expect(uncheckedEquityPriceNotice(guard)?.reason).toBe(
      'EQUITY_REFERENCE_UNAVAILABLE',
    );

    peg.referenceStatus = 'UNVERIFIED_AGE';
    expect(uncheckedEquityPriceNotice(guard)?.reason).toBe(
      'ISSUER_QUOTE_UNVERIFIED_AGE',
    );

    peg.referenceStatus = 'STALE';
    expect(uncheckedEquityPriceNotice(guard)?.reason).toBe(
      'EQUITY_REFERENCE_STALE',
    );

    const serverNotice = extractBuildEquityPriceNotice({
      unsignedTransactionBase64: 'AQAAAAAAAA==',
      transactionVersion: 1,
      lastValidBlockHeight: 1,
      auditHash: 'a'.repeat(64),
      memoText: null,
      protocolFeeBps: 0,
      feeAccountUsed: null,
      inputMint: USDC_INPUT_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: false,
      simulationSummary: {
        inAmountAtomic: '1000000',
        outAmountAtomic: '1000',
        minOutAmountAtomic: '985',
        priceImpactBps: 0,
        router: 'Metis',
        effectiveSlippageBps: 150,
      },
      equityPriceChecked: false,
      equityPriceCheckReason: 'EQUITY_MARKET_CLOSED',
      equityPriceCheckMessage: 'Server closed notice',
      expiresAt: '2027-01-02T14:49:00Z',
      validForSeconds: 60,
      signingGuidance: 'Rebuild before signing.',
    });
    expect(serverNotice).toEqual({
      reason: 'EQUITY_MARKET_CLOSED',
      message: 'Server closed notice',
    });
    expect(
      extractBuildEquityPriceNotice({
        unsignedTransactionBase64: 'AQAAAAAAAA==',
        transactionVersion: 1,
        lastValidBlockHeight: 1,
        auditHash: 'a'.repeat(64),
        memoText: null,
        protocolFeeBps: 0,
        feeAccountUsed: null,
        inputMint: USDC_INPUT_MINT,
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
        equityPriceChecked: true,
        expiresAt: '2027-01-02T14:49:00Z',
        validForSeconds: 60,
        signingGuidance: 'Rebuild before signing.',
      }),
    ).toBeNull();

    const issuerNotice = {
      reason: 'ISSUER_QUOTE_UNVERIFIED_AGE' as const,
      message: 'Issuer age unverified',
    };
    expect(needsEquityPriceReview(serverNotice, serverNotice)).toBe(false);
    expect(needsEquityPriceReview(serverNotice, issuerNotice)).toBe(true);
    expect(
      needsEquityPriceReview(serverNotice, issuerNotice, serverNotice?.reason),
    ).toBe(false);
    expect(needsEquityPriceReview(null, issuerNotice)).toBe(false);
  });

  it('handles fresh-on-build notice clearing and missing-preflight review pauses in evaluateSwapBuildReview', () => {
    const baseBuilt = {
      unsignedTransactionBase64: 'AQAAAAAAAA==',
      transactionVersion: 1 as const,
      lastValidBlockHeight: 1,
      auditHash: 'a'.repeat(64),
      memoText: null,
      protocolFeeBps: 0,
      feeAccountUsed: null,
      inputMint: USDC_INPUT_MINT,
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

    const samplePreflight = {
      outputAtaAddress: null,
      outputAtaExists: true,
      outputAtaInstructionAdded: false,
      outputTokenProgram: 'token-2022' as const,
      walletSolLamports: '10000000',
      estimatedAtaRentLamports: '0',
      estimatedNetworkFeeLamports: '5000',
      minimumRequiredLamports: '5000',
      hasSufficientSol: true,
      inputAtaAddress: null,
      walletInputBalanceAtomic: '10000000',
      requiredInputAmountAtomic: '1000000',
      hasSufficientInputBalance: true,
    };

    // Finding 1: non-fresh guard becomes FRESH during build (with or without preflight)
    const closedGuard = live();
    closedGuard.telemetry.xstockPeg.referenceStatus = 'UNAVAILABLE';
    closedGuard.telemetry.xstockPeg.marketSession = 'CLOSED';
    closedGuard.reasonCodes = ['EQUITY_MARKET_CLOSED'];
    for (const preflight of [samplePreflight, undefined]) {
      const freshResult = evaluateSwapBuildReview({
        guard: closedGuard,
        built: {
          ...baseBuilt,
          equityPriceChecked: true,
          ...(preflight ? { preflight } : {}),
        },
        simInputMint: USDC_INPUT_MINT,
        taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        requireFreshReference: false,
        reviewedAccounts: undefined,
        reviewedEquityReason: undefined,
      });
      expect(freshResult.kind).toBe('proceed');
      if (freshResult.kind === 'proceed') {
        expect(freshResult.state.equityPriceNotice).toBeNull();
        expect(freshResult.state.priceCheckReviewPending).toBe(false);
        expect(freshResult.state.preflight).toEqual(preflight ?? null);
      }
    }

    // Finding 2: optional preflight omitted, unchecked reason shifted mid-build
    const issuerGuard = live();
    issuerGuard.telemetry.xstockPeg.referenceStatus = 'UNVERIFIED_AGE';
    issuerGuard.telemetry.xstockPeg.marketSession = 'EXTENDED';
    issuerGuard.reasonCodes = ['ISSUER_QUOTE_UNVERIFIED_AGE'];
    const shiftedBuilt = {
      ...baseBuilt,
      simulationSummary: {
        ...baseBuilt.simulationSummary,
        effectiveSlippageBps: 150,
      },
      equityPriceChecked: false,
      equityPriceCheckReason: 'EQUITY_MARKET_CLOSED' as const,
      equityPriceCheckMessage: 'Closed during build.',
    };
    const paused = evaluateSwapBuildReview({
      guard: issuerGuard,
      built: shiftedBuilt,
      simInputMint: USDC_INPUT_MINT,
      taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      requireFreshReference: false,
      reviewedAccounts: undefined,
      reviewedEquityReason: undefined,
    });
    expect(paused.kind).toBe('review_pending');
    if (paused.kind === 'review_pending') {
      expect(paused.state.preflight).toBeNull();
      expect(paused.state.priceCheckReviewPending).toBe(true);
      expect(paused.state.reviewedEquityReason).toBe('EQUITY_MARKET_CLOSED');
      expect(paused.state.equityPriceNotice).toEqual({
        reason: 'EQUITY_MARKET_CLOSED',
        message: 'Closed during build.',
      });

      const confirmed = evaluateSwapBuildReview({
        guard: issuerGuard,
        built: shiftedBuilt,
        simInputMint: USDC_INPUT_MINT,
        taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        requireFreshReference: false,
        reviewedAccounts: undefined,
        reviewedEquityReason: paused.state.reviewedEquityReason,
      });
      expect(confirmed.kind).toBe('proceed');
      if (confirmed.kind === 'proceed') {
        expect(confirmed.state.priceCheckReviewPending).toBe(false);
        expect(confirmed.state.preflight).toBeNull();
      }
    }

    // Defense-in-depth: requireFreshReference aborts even without preflight
    expect(
      evaluateSwapBuildReview({
        guard: closedGuard,
        built: shiftedBuilt,
        simInputMint: USDC_INPUT_MINT,
        taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        requireFreshReference: true,
        reviewedAccounts: undefined,
        reviewedEquityReason: undefined,
      }).kind,
    ).toBe('stale_freshness');

    // Legacy/unknown build omits equityPriceChecked -> leaves guard fallback notice (undefined)
    const unknown = evaluateSwapBuildReview({
      guard: closedGuard,
      built: baseBuilt,
      simInputMint: USDC_INPUT_MINT,
      taker: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      requireFreshReference: false,
      reviewedAccounts: undefined,
      reviewedEquityReason: undefined,
    });
    expect(unknown.kind).toBe('proceed');
    if (unknown.kind === 'proceed') {
      expect(unknown.state.equityPriceNotice).toBeUndefined();
    }
  });
});
