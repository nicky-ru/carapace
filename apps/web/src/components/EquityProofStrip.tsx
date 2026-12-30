import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import { securityEvidence } from '../lib/equity.js';
import {
  formatAtomicToDecimalString,
  formatOrderSizeLabel,
  formatTradeAmountDisplay,
  formatUsdPrice,
  truncateMint,
} from '../lib/format.js';
import { getDefaultReplaySnapshot } from '../lib/replay-data.js';
import { equityMetrics } from './KpiStrip.js';

export function EquityProofStrip({
  guard,
  onInspect,
  onRunLive,
  disabled,
}: {
  readonly guard: SolanaGuardResponse | null;
  readonly onInspect: () => void;
  readonly onRunLive: (() => void) | null;
  readonly disabled: boolean;
}): ReactElement {
  const result = guard ?? getDefaultReplaySnapshot();
  const recorded = result.dataMode === 'RECORDED_REPLAY';
  const { xstockPeg: peg, jupiterSimulation: sim } = result.telemetry;
  const security = securityEvidence(result);
  const symbol = security.symbol ?? truncateMint(security.mint);
  const { sessionDetail, refValue, refDetail, liquidity } =
    equityMetrics(result);
  const checkedAt = result.recordedAt ?? result.evaluatedAt;
  const date = new Date(checkedAt).toLocaleString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(recorded
      ? {}
      : {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
          timeZoneName: 'short',
        }),
  });
  const amount = security.sell
    ? formatTradeAmountDisplay(
        sim.inputAmountAtomic,
        sim.inputMintDecimals,
        symbol,
      )
    : formatOrderSizeLabel(sim.inputAmountAtomic);
  const showVerdict = recorded && peg.referencePriceUsd === null;
  const recovery =
    recorded && sim.exitOutAmountAtomic !== null
      ? formatUsdPrice(formatAtomicToDecimalString(sim.exitOutAmountAtomic, 6))
      : null;
  return (
    <section className="proof-section" aria-labelledby="proof-heading">
      <div className="container">
        <div className="proof-header">
          <h2 id="proof-heading" className="eyebrow">
            {symbol} · {recorded ? 'RECORDED SAMPLE' : 'LIVE CHECK'} ·{' '}
            <time dateTime={checkedAt}>{date.toUpperCase()}</time>
            {!recorded && ` · ${result.verdict} · ${result.riskScore}/100`}
          </h2>
          <div className="proof-actions">
            <button
              type="button"
              disabled={disabled}
              className="proof-action-link"
              onClick={onInspect}
            >
              {recorded
                ? 'Inspect Recorded Sample ↓'
                : 'Inspect Recorded NVDAx Sample ↓'}
            </button>
            {recorded && onRunLive && (
              <button
                type="button"
                disabled={disabled}
                className="proof-action-link"
                onClick={onRunLive}
              >
                Run Live NVDAx ↓
              </button>
            )}
          </div>
        </div>
        <hr className="spectrum-rule" />
        <div className="proof-grid">
          <div className="proof-cell">
            <span className="eyebrow">ISSUER AUTHENTICITY</span>
            <span className="proof-value">{security.status}</span>
            <span className="proof-sub">
              {security.verified
                ? `Backed xStocks · ${symbol}`
                : 'Check issuer and mint'}
            </span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">TRADING SESSION</span>
            <span className="proof-value">
              {peg.marketSession ?? 'UNKNOWN'}
            </span>
            <span className="proof-sub">{sessionDetail}</span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">
              {showVerdict ? 'RECORDED VERDICT' : 'EQUITY REFERENCE'}
            </span>
            <span
              className={
                showVerdict ? 'proof-value proof-value--verdict' : 'proof-value'
              }
            >
              {showVerdict ? result.verdict : refValue}
            </span>
            <span className="proof-sub">
              {showVerdict && `${result.riskScore}/100 · `}
              {refDetail}
            </span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">
              {recovery ? 'SIMULATED RECOVERY' : 'ROUND-TRIP LOSS'}
            </span>
            <span className="proof-value">{recovery ?? liquidity}</span>
            <span className="proof-sub">
              Jupiter · {security.sell ? 'Sell' : 'Buy'} · {amount}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
