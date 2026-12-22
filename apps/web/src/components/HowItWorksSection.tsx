import type { ReactElement } from 'react';

const STEPS = [
  {
    index: '01 — INSPECT',
    body: (
      <>
        Token-2022 TLV extensions (<code>TransferFee</code>,{' '}
        <code>PermanentDelegate</code>, <code>Pausable</code>,{' '}
        <code>ConfidentialTransfer</code>, <code>ScaledUiAmount</code>),
        authority configs, and untrusted metadata quarantine.
      </>
    ),
  },
  {
    index: '02 — VERIFY',
    body: (
      <>
        Trade-size-specific Jupiter V2 entry + exit simulation and
        reference-price evidence, measuring exact atomic recovery before a
        wallet prompt is generated.
      </>
    ),
  },
  {
    index: '03 — INFORM',
    body: (
      <>
        Deterministic <code>EXECUTE</code> / <code>CAUTION</code> /{' '}
        <code>WAIT_STALE_NAV</code> / <code>BLOCK_RISK</code> /{' '}
        <code>NO_POOL</code> verdict via MCP or HTTP API; client keeps 100%
        signing control.
      </>
    ),
  },
] as const;

export function HowItWorksSection(): ReactElement {
  return (
    <section
      id="how-it-works"
      className="steps-section"
      aria-labelledby="how-heading"
    >
      <div className="container">
        <span className="eyebrow">ARCHITECTURE · DETERMINISTIC PIPELINE</span>
        <h2 id="how-heading" className="section-title">
          HOW IT WORKS
        </h2>

        <div className="steps-grid">
          {STEPS.map((step) => (
            <article key={step.index} className="step-col">
              <span className="step-index">{step.index}</span>
              <p className="step-body">{step.body}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
