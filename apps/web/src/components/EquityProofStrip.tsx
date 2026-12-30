import type { SolanaGuardResponse } from '@carapace/schemas';
import { type ReactElement, useState } from 'react';
import { securityEvidence } from '../lib/equity.js';
import {
  formatOrderSizeLabel,
  formatTradeAmountDisplay,
  truncateMint,
} from '../lib/format.js';
import { equityMetrics } from './KpiStrip.js';

// Display-only excerpt of the Dec 30 check. It cannot be used as guard evidence.
const capture = {
  symbol: 'NVDAx',
  checkedAt: '2026-12-30T06:35:43.906Z',
  verdict: 'CAUTION',
  riskScore: 20,
  issuer: 'VERIFIED',
  session: 'OVERNIGHT',
  sessionDetail: '24/5 session open',
  refValue: '$140.72',
  refDetail: 'xStocks · Age unverified · +9 bps',
  execution: '$140.85',
  liquidity: '21 bps',
  trade: 'Buy · 100 USDC',
};

function liveSummary(guard: SolanaGuardResponse) {
  const { xstockPeg, jupiterSimulation: sim } = guard.telemetry;
  const security = securityEvidence(guard);
  const symbol = security.symbol ?? truncateMint(security.mint);
  const { sessionDetail, refValue, refDetail, liquidity } =
    equityMetrics(guard);
  const trade = security.sell
    ? `Sell · ${formatTradeAmountDisplay(sim.inputAmountAtomic, sim.inputMintDecimals, symbol)}`
    : `Buy · ${formatOrderSizeLabel(sim.inputAmountAtomic)}`;
  return {
    symbol,
    checkedAt: guard.evaluatedAt,
    verdict: guard.verdict,
    riskScore: guard.riskScore,
    issuer: security.status,
    session: xstockPeg.marketSession ?? 'UNKNOWN',
    sessionDetail,
    refValue,
    refDetail,
    liquidity,
    trade,
  };
}

export function EquityProofStrip({
  guard,
  onRunLive,
  disabled,
}: {
  readonly guard: SolanaGuardResponse | null;
  readonly onRunLive: (() => void) | null;
  readonly disabled: boolean;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const live = guard && guard.dataMode !== 'RECORDED_REPLAY';
  const summary = live ? liveSummary(guard) : capture;
  const date = new Date(summary.checkedAt).toLocaleString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  });
  const metrics = [
    [
      'ISSUER AUTHENTICITY',
      summary.issuer,
      summary.issuer === 'VERIFIED'
        ? `Backed xStocks · ${summary.symbol}`
        : 'Check issuer and mint',
    ],
    ['TRADING SESSION', summary.session, summary.sessionDetail],
    ['EQUITY REFERENCE', summary.refValue, summary.refDetail],
    ['ROUND-TRIP LOSS', summary.liquidity, `Jupiter · ${summary.trade}`],
  ] as const;
  return (
    <section className="proof-section" aria-labelledby="proof-heading">
      <div className="container">
        <div className="proof-header">
          <h2 id="proof-heading" className="eyebrow">
            {summary.symbol} · {live ? 'LIVE CHECK' : 'RECORDED SAMPLE'} ·{' '}
            <time dateTime={summary.checkedAt}>{date.toUpperCase()}</time>
            {` · ${summary.verdict} · ${summary.riskScore}/100`}
          </h2>
          <div className="proof-actions">
            {live ? (
              <a href="#guard" className="proof-action-link">
                View Live Check ↓
              </a>
            ) : (
              <button
                type="button"
                disabled={disabled}
                className="proof-action-link"
                aria-expanded={expanded}
                aria-controls="capture-details"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded
                  ? 'Close Recorded Sample ↑'
                  : 'Inspect Recorded Sample ↓'}
              </button>
            )}
            {!live && onRunLive && (
              <button
                type="button"
                disabled={disabled}
                className="proof-action-link"
                onClick={() => {
                  setExpanded(false);
                  onRunLive();
                }}
              >
                Run Live NVDAx ↓
              </button>
            )}
          </div>
        </div>
        <hr className="spectrum-rule" />
        <div className="proof-grid">
          {metrics.map(([label, value, detail]) => (
            <div className="proof-cell" key={label}>
              <span className="eyebrow">{label}</span>
              <span className="proof-value">{value}</span>
              <span className="proof-sub">{detail}</span>
            </div>
          ))}
        </div>
        {!live && (
          <div id="capture-details" hidden={!expanded}>
            <p>
              Jupiter quoted {capture.execution} per share for the 100 USDC
              purchase. The xStocks issuer reference was {capture.refValue} per
              share. The reported spread was +9 bps and the simulated round-trip
              loss was {capture.liquidity}.
            </p>
            <p>
              The issuer supplied no publication timestamp, so the guard could
              not verify the quote’s age. The overnight check returned{' '}
              {capture.verdict} with a risk score of {capture.riskScore}/100.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
