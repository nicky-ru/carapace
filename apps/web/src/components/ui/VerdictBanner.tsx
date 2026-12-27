import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import {
  USDC_INPUT_MINT,
  formatOrderSizeLabel,
  formatProvenanceLabel,
  formatTradeAmountDisplay,
  getVerdictUiConfig,
  truncateMint,
} from '../../lib/format.js';
import { ActionButton } from './ActionButton.js';
import { StatusPill } from './StatusPill.js';

interface VerdictBannerProps {
  readonly guard: SolanaGuardResponse;
  readonly locked: boolean;
  readonly loading?: boolean | undefined;
  readonly onRecheck: () => void;
}

export function VerdictBanner({
  guard,
  locked,
  loading = false,
  onRecheck,
}: VerdictBannerProps): ReactElement {
  const { verdict, dataMode, recordedAt, evaluatedAt } = guard;
  const config = getVerdictUiConfig(verdict);
  const provenance = formatProvenanceLabel(dataMode, recordedAt, evaluatedAt);
  const replay = dataMode === 'RECORDED_REPLAY';
  const sim = guard.telemetry.jupiterSimulation;
  const isSellTrade =
    guard.mint === USDC_INPUT_MINT && sim.inputMint !== USDC_INPUT_MINT;
  const tradeActionLabel = isSellTrade
    ? `Sell ${sim.inputMintSymbol ?? truncateMint(sim.inputMint)} → USDC`
    : `Buy ${guard.symbol ?? 'Solana mint'}`;
  const tradeAmountLabel = isSellTrade
    ? formatTradeAmountDisplay(
        sim.inputAmountAtomic,
        sim.inputMintDecimals,
        sim.inputMintSymbol,
      )
    : formatOrderSizeLabel(sim.inputAmountAtomic);

  return (
    <div className={`c-verdict c-verdict--${config.tone}`} aria-busy={loading}>
      <div className="c-verdict-body">
        <div className="c-verdict-main">
          {loading ? (
            <>
              <span
                className="c-skeleton-bar c-skeleton-bar--sm"
                aria-hidden="true"
              />
              <span
                className="c-skeleton-bar c-skeleton-bar--lg"
                aria-hidden="true"
              />
              <span className="c-skeleton-bar" aria-hidden="true" />
            </>
          ) : (
            <>
              <div className="c-verdict-meta">
                <strong>{tradeActionLabel}</strong>
                <span className="mono-tabular">{tradeAmountLabel}</span>
                {provenance.isException ? (
                  <StatusPill tone={provenance.tone}>
                    {provenance.label}
                  </StatusPill>
                ) : (
                  <span className="c-verdict-live-label">Live</span>
                )}
              </div>

              <code className="c-verdict-mint">{guard.mint}</code>

              <h3 id="result" tabIndex={-1} className="c-verdict-code">
                {verdict}
              </h3>

              <p className="c-verdict-headline">{config.headline}</p>

              {guard.reasonCodes.length > 0 ? (
                <div className="c-reason-row" aria-label="Reason codes">
                  {guard.reasonCodes.map((code) => (
                    <span key={code} className="c-reason-chip">
                      {code}
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="c-verdict-side">
          <span className="c-score-label">Risk score</span>
          <span className="c-score-value">
            {loading ? (
              <span
                className="c-skeleton-bar c-skeleton-bar--score"
                aria-hidden="true"
              />
            ) : (
              `${guard.riskScore}/100`
            )}
          </span>
          {replay || verdict === 'WAIT_STALE_NAV' ? (
            <div className="c-verdict-actions">
              <ActionButton
                disabled={locked || loading}
                variant="default"
                onClick={onRecheck}
              >
                {replay ? 'Run live check' : 'Recheck'}
              </ActionButton>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
