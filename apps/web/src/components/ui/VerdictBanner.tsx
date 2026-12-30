import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import { securityEvidence } from '../../lib/equity.js';
import {
  USDC_INPUT_MINT,
  formatNarrativeCostBadge,
  formatOrderSizeLabel,
  formatProvenanceLabel,
  formatTradeAmountDisplay,
  getVerdictUiConfig,
  truncateMint,
} from '../../lib/format.js';
import { buildSniperCheckRows } from '../../lib/sniper-rows.js';
import { ActionButton } from './ActionButton.js';
import { StatusPill } from './StatusPill.js';

const REASON_MESSAGES: Readonly<Record<string, string>> = {
  HIGH_SLIPPAGE: 'Buying and selling back immediately incurs extreme loss.',
  TOKEN2022_MUTABLE_TRANSFER_FEE: 'The issuer can modify the transfer fee.',
  TOKEN2022_TRANSFER_FEE_PRESENT: 'This token charges a transfer fee.',
  SPOT_EXECUTION_DIVERGENCE: 'Quoted execution price diverges from spot.',
  WASH_VOLUME_TURNOVER_EXTREME:
    '24h volume is abnormally elevated relative to pool liquidity.',
  THIN_LIQUIDITY: 'Primary pool liquidity depth is thin.',
  EQUITY_REFERENCE_STALE:
    'Reference price is too stale for a reliable peg comparison.',
  NO_ACTIVE_POOL: 'No active DEX pool found for this mint.',
  NO_ENTRY_ROUTE: 'No route for the requested trade.',
  NO_EXIT_ROUTE: 'No return route for this trade size.',
};

interface VerdictBannerProps {
  readonly guard: SolanaGuardResponse;
  readonly locked: boolean;
  readonly onRecheck: () => void;
  readonly onReset: () => void;
}

export function VerdictBanner({
  guard,
  locked,
  onRecheck,
  onReset,
}: VerdictBannerProps): ReactElement {
  const { verdict, dataMode, recordedAt, evaluatedAt } = guard;
  const config = getVerdictUiConfig(verdict);
  const provenance = formatProvenanceLabel(dataMode, recordedAt, evaluatedAt);
  const replay = dataMode === 'RECORDED_REPLAY';
  const issues = buildSniperCheckRows(guard).filter(
    (row) => row.status !== 'PASS',
  );
  const security = securityEvidence(guard);
  const costBadge = formatNarrativeCostBadge(guard);
  const sim = guard.telemetry.jupiterSimulation;
  const isSellTrade =
    guard.mint === USDC_INPUT_MINT && sim.inputMint !== USDC_INPUT_MINT;
  const tradeSummary = isSellTrade
    ? `Sell ${sim.inputMintSymbol ?? truncateMint(sim.inputMint)} → USDC · ${formatTradeAmountDisplay(sim.inputAmountAtomic, sim.inputMintDecimals, sim.inputMintSymbol)}`
    : `Buy ${guard.symbol ?? 'Solana mint'} · ${formatOrderSizeLabel(sim.inputAmountAtomic)}`;

  return (
    <div className={`c-verdict c-verdict--${config.tone}`}>
      <hr className="spectrum-rule" />
      <div className="c-verdict-body">
        <div className="c-verdict-main">
          <div className="c-verdict-meta">
            <strong>{tradeSummary}</strong>
            <StatusPill tone={provenance.tone}>{provenance.label}</StatusPill>
            <time dateTime={recordedAt ?? evaluatedAt}>
              {recordedAt ?? evaluatedAt}
            </time>
          </div>

          <div className="c-verdict-mint" title={security.mint}>
            Security mint · {truncateMint(security.mint)} ({security.mint})
          </div>

          <div className="c-verdict-heading-row">
            <h3 id="result" tabIndex={-1} className="c-verdict-code">
              {verdict}
            </h3>
            <StatusPill tone="accent">{costBadge}</StatusPill>
          </div>

          <p className="c-verdict-headline">
            {replay
              ? 'Recorded decision for this trade size. Run a live check for current evidence.'
              : config.headline}
          </p>

          {issues.length > 0 ? (
            <ul className="c-verdict-findings">
              {issues.slice(0, 3).map((row) => (
                <li key={row.id}>
                  {REASON_MESSAGES[row.code] ?? row.message}{' '}
                  <a
                    className="c-source-link"
                    href={row.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {row.observedValue} ↗
                  </a>
                </li>
              ))}
            </ul>
          ) : null}

          {guard.reasonCodes.length > 0 ? (
            <div className="c-reason-row" aria-label="Reason codes">
              {guard.reasonCodes.map((code) => (
                <span key={code} className="c-reason-chip">
                  {code}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="c-verdict-side">
          <span className="eyebrow">RISK SCORE</span>
          <span className="c-score-value">{guard.riskScore}/100</span>
          <div className="c-verdict-actions">
            {replay || verdict === 'WAIT_STALE_NAV' ? (
              <ActionButton
                disabled={locked}
                variant="primary"
                onClick={onRecheck}
              >
                {replay ? 'Check Live Data' : 'Check Again'}
              </ActionButton>
            ) : null}
            {!replay && (
              <ActionButton disabled={locked} onClick={onReset}>
                Clear Input
              </ActionButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
