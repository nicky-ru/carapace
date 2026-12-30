import type { ReactElement } from 'react';

const STEPS = [
  {
    index: '01 — IDENTIFY',
    body: 'Check the Solana mint against Backed xStocks deployments. Inspect issuer authorities, transfer restrictions and Token-2022 share scaling.',
  },
  {
    index: '02 — COMPARE',
    body: 'Check the trading session and issuer restrictions. Compare the per-share price with DIA or xStocks when a reference is available. Simulate entry and exit with Jupiter.',
  },
  {
    index: '03 — DECIDE',
    body: 'Review the verdict and its evidence over MCP or HTTP. For eligible trades, Safe-Route builds an unsigned transaction. You approve it in your wallet.',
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
