import type { ReactElement } from 'react';
import { securityEvidence } from '../lib/equity.js';
import {
  formatAtomicToDecimalString,
  formatOrderSizeLabel,
  formatUsdPrice,
} from '../lib/format.js';
import { getDefaultReplaySnapshot } from '../lib/replay-data.js';

export function EquityProofStrip({
  onInspect,
  disabled,
}: {
  readonly onInspect: () => void;
  readonly disabled: boolean;
}): ReactElement {
  const sample = getDefaultReplaySnapshot();
  const { xstockPeg: peg, jupiterSimulation: sim } = sample.telemetry;
  const date = new Date(
    sample.recordedAt ?? sample.evaluatedAt,
  ).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const recovery =
    sim.exitOutAmountAtomic === null
      ? 'UNAVAILABLE'
      : formatUsdPrice(formatAtomicToDecimalString(sim.exitOutAmountAtomic, 6));
  const reference = sample.flags.find(
    (f) => f.code === 'EQUITY_REFERENCE_UNAVAILABLE',
  );
  return (
    <section className="proof-section" aria-labelledby="proof-heading">
      <div className="container">
        <div className="proof-header">
          <h2 id="proof-heading" className="eyebrow">
            {sample.symbol} · RECORDED SAMPLE · {date.toUpperCase()}
          </h2>
          <button
            type="button"
            disabled={disabled}
            className="proof-action-link"
            onClick={onInspect}
          >
            Inspect Recorded Sample ↓
          </button>
        </div>
        <hr className="spectrum-rule" />
        <div className="proof-grid">
          <div className="proof-cell">
            <span className="eyebrow">ISSUER AUTHENTICITY</span>
            <span className="proof-value">
              {securityEvidence(sample).status}
            </span>
            <span className="proof-sub">Backed xStocks · {sample.symbol}</span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">TRADING SESSION</span>
            <span className="proof-value">
              {peg.marketSession ?? 'UNKNOWN'}
            </span>
            <span className="proof-sub">
              {reference?.observedValue.includes('halt status unverified')
                ? 'Halt status unverified'
                : 'Session at capture'}
            </span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">EQUITY REFERENCE</span>
            <span className="proof-value">{peg.referenceStatus}</span>
            <span className="proof-sub">
              Verdict ·{' '}
              <strong className="proof-value--verdict">{sample.verdict}</strong>{' '}
              · {sample.riskScore}/100
            </span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">SIMULATED RECOVERY</span>
            <span className="proof-value">{recovery}</span>
            <span className="proof-sub">
              Jupiter · {formatOrderSizeLabel(sim.inputAmountAtomic)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
