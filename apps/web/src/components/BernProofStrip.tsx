import type { ReactElement } from 'react';

interface BernProofStripProps {
  readonly onReplayBern: () => void;
}

export function BernProofStrip({
  onReplayBern,
}: BernProofStripProps): ReactElement {
  return (
    <section className="proof-section" aria-labelledby="proof-heading">
      <div className="container">
        <div className="proof-header">
          <h2 id="proof-heading" className="eyebrow">
            VERIFIED EXECUTION TRAP · RECORDED REPLAY (DEC 15, 2026)
          </h2>
          <button
            type="button"
            className="proof-action-link"
            onClick={onReplayBern}
          >
            Replay BERN in Live Guard ↓
          </button>
        </div>

        <hr className="spectrum-rule" />

        <div className="proof-grid">
          <div className="proof-cell">
            <span className="eyebrow">PROPOSED TRADE</span>
            <span className="proof-value">$100.00</span>
            <span className="proof-sub">USDC</span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">ESTIMATED RECOVERY</span>
            <span className="proof-value">$89.68</span>
            <span className="proof-sub">Jupiter V2 exit sim</span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">ROUND-TRIP LOSS</span>
            <span className="proof-value">10.32%</span>
            <span className="proof-sub">269 bps mutable Token-2022 fee</span>
          </div>
          <div className="proof-cell">
            <span className="eyebrow">PRE-SIGN VERDICT</span>
            <span className="proof-value proof-value--verdict">BLOCK_RISK</span>
            <span className="proof-sub">$0.00 LLM cost</span>
          </div>
        </div>
      </div>
    </section>
  );
}
