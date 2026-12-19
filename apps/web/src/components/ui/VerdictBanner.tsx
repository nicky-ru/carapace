import type { SolanaGuardResponse } from '@carapace/schemas';
import {
  formatOrderSizeLabel,
  formatProvenanceLabel,
  getVerdictUiConfig,
} from '../../lib/format.js';
import { buildSniperCheckRows } from '../../lib/sniper-rows.js';
import { ActionButton } from './ActionButton.js';
import { StatusPill } from './StatusPill.js';

const titles = {
  BLOCK_RISK: 'Trade blocked',
  NO_POOL: 'No trading pool found',
  WAIT_STALE_NAV: 'Wait for a reliable stock price',
  CAUTION: 'Review these risks before trading',
  EXECUTE: 'Trade passed the checks',
};
const messages: Record<string, string> = {
  HIGH_SLIPPAGE: 'Buying and selling back immediately would be costly.',
  TOKEN2022_MUTABLE_TRANSFER_FEE: 'The issuer can change the transfer fee.',
  TOKEN2022_TRANSFER_FEE_PRESENT: 'This token charges a transfer fee.',
  SPOT_EXECUTION_DIVERGENCE: 'The quoted price differs from the market price.',
  WASH_VOLUME_TURNOVER_EXTREME:
    'Trading volume is unusually high for this pool.',
  THIN_LIQUIDITY: 'The pool has little liquidity.',
  EQUITY_REFERENCE_STALE:
    'The reference price is too old for a reliable comparison.',
  NO_ACTIVE_POOL: 'No active market was found for this token.',
  NO_ENTRY_ROUTE: 'No buy route was found.',
  NO_EXIT_ROUTE: 'The simulation could not find a way to sell this token.',
};
interface Props {
  guard: SolanaGuardResponse;
  locked: boolean;
  onRecheck: () => void;
  onReset: () => void;
}
export function VerdictBanner({ guard, locked, onRecheck, onReset }: Props) {
  const { verdict, dataMode, recordedAt, evaluatedAt } = guard;
  const config = getVerdictUiConfig(verdict);
  const provenance = formatProvenanceLabel(dataMode, recordedAt, evaluatedAt);
  const replay = dataMode === 'RECORDED_REPLAY';
  const issues = buildSniperCheckRows(guard)
    .filter((row) => row.status !== 'PASS')
    .sort((a, b) => Number(b.status === 'FAIL') - Number(a.status === 'FAIL'));
  return (
    <div className={`c-panel c-verdict c-verdict--${config.tone}`}>
      <div className="actions">
        <strong>
          {guard.symbol ?? 'Solana mint'} ·{' '}
          {formatOrderSizeLabel(
            guard.telemetry.jupiterSimulation.inputAmountAtomic,
          )}{' '}
          USDC
        </strong>
        <StatusPill tone={provenance.tone}>{provenance.label}</StatusPill>
        <time>{recordedAt ?? evaluatedAt}</time>
      </div>
      <code>{guard.mint}</code>
      <h2>{titles[verdict]}</h2>
      {issues.length === 0 && <p>{config.headline}</p>}
      {issues.slice(0, 3).map((row) => (
        <p key={row.id}>
          {messages[row.code] ?? row.message}{' '}
          <a
            className="c-source-link"
            href={row.sourceUrl}
            target="_blank"
            rel="noreferrer"
          >
            {row.observedValue} ↗
          </a>
        </p>
      ))}
      <div className="actions">
        {(replay || verdict === 'WAIT_STALE_NAV') && (
          <ActionButton disabled={locked} variant="primary" onClick={onRecheck}>
            {replay ? 'Check live data' : 'Check again'}
          </ActionButton>
        )}
        <ActionButton disabled={locked} onClick={onReset}>
          Check another token
        </ActionButton>
      </div>
    </div>
  );
}
