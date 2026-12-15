import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import {
  formatNarrativeCostBadge,
  formatOrderSizeLabel,
  getVerdictUiConfig,
  truncateMint,
} from '../../lib/format.js';
import { StatusPill } from './StatusPill.js';

interface VerdictBannerProps {
  readonly guard: SolanaGuardResponse;
  readonly loading?: boolean | undefined;
}

export function VerdictBanner({
  guard,
  loading = false,
}: VerdictBannerProps): ReactElement {
  const config = getVerdictUiConfig(guard.verdict);
  const costBadge = formatNarrativeCostBadge(guard);
  const orderSize = formatOrderSizeLabel(
    guard.telemetry.jupiterSimulation.inputAmountAtomic,
  );
  const assetName = guard.symbol ? `${guard.symbol} · Solana` : 'Solana Mint';

  return (
    <section
      aria-label="Pre-Sign Security Verdict"
      aria-busy={loading}
      className={`c-panel c-verdict c-verdict--${config.tone}`}
    >
      <div className="c-verdict-grid">
        <div className="c-verdict-main">
          <div className="c-verdict-top">
            <span className="c-verdict-code mono-tabular">{config.label}</span>
            <span className="c-verdict-asset">{assetName}</span>
            <span
              className="c-verdict-mint mono-tabular"
              aria-label={`Mint address ${guard.mint}`}
            >
              {truncateMint(guard.mint)}
            </span>
            <StatusPill
              tone={
                guard.verdict === 'BLOCK_RISK'
                  ? 'block'
                  : guard.narrative.status === 'GENERATED'
                    ? 'accent'
                    : 'execute'
              }
            >
              {costBadge}
            </StatusPill>
          </div>

          {loading ? (
            <div className="c-skeleton-bar" aria-hidden="true" />
          ) : (
            <p className="c-verdict-headline">{config.headline}</p>
          )}

          <div className="c-reason-row">
            {guard.reasonCodes.map((code) => (
              <StatusPill key={code} tone={config.tone}>
                {code}
              </StatusPill>
            ))}
          </div>
        </div>

        <div className="c-verdict-score-box">
          <span className="c-score-label">Risk Score</span>
          {loading ? (
            <span
              className="c-skeleton-bar c-skeleton-bar--sm"
              aria-hidden="true"
            />
          ) : (
            <span className="c-score-value mono-tabular">
              {guard.riskScore} / 100
            </span>
          )}
          <span className="c-score-size mono-tabular">
            Size: {orderSize} USDC
          </span>
        </div>
      </div>
    </section>
  );
}
