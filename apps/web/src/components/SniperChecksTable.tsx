import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import { buildSniperCheckRows } from '../lib/sniper-rows.js';
import { StatusPill } from './ui/StatusPill.js';
import { SurfacePanel } from './ui/SurfacePanel.js';
import { TabularMeter } from './ui/TabularMeter.js';

interface SniperChecksTableProps {
  readonly guard: SolanaGuardResponse;
  readonly loading?: boolean | undefined;
}

export function SniperChecksTable({
  guard,
  loading = false,
}: SniperChecksTableProps): ReactElement {
  const rows = buildSniperCheckRows(guard)
    .slice()
    .sort(
      (a, b) =>
        Number(b.status === 'FAIL') - Number(a.status === 'FAIL') ||
        Number(b.status === 'WARN') - Number(a.status === 'WARN'),
    );
  const headingId = 'sniper-checks-heading';

  return (
    <SurfacePanel
      title="Deterministic Pre-Sign Checks"
      headingId={headingId}
      headerRight={
        <StatusPill tone="neutral">{`${rows.length} checks`}</StatusPill>
      }
      noBodyPadding
    >
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable table region per accessibility guidelines
        tabIndex={0}
        // biome-ignore lint/a11y/useSemanticElements: explicit region role wrapping responsive table
        role="region"
        aria-labelledby={headingId}
        aria-busy={loading}
        className="table-wrapper"
      >
        <table className="spec-table">
          <caption className="visually-hidden">
            Deterministic pre-sign sniper checks for{' '}
            {guard.symbol ?? guard.mint}
          </caption>
          <thead>
            <tr>
              <th scope="col">Check &amp; Reason Code</th>
              <th scope="col">Observed Metric</th>
              <th scope="col">Status</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  <div className="c-check-title">{row.checkTitle}</div>
                  <div className="c-check-code mono-tabular">{row.code}</div>
                  <p className="c-check-msg">{row.message}</p>
                </th>
                <td>
                  <div className="c-metric-cell">
                    {loading ? (
                      <span className="c-skeleton-bar" aria-hidden="true" />
                    ) : (
                      <>
                        <span className="c-metric-value mono-tabular">
                          {row.observedValue}
                        </span>
                        <TabularMeter
                          percent={row.meterPercent}
                          tone={row.tone}
                        />
                      </>
                    )}
                  </div>
                </td>
                <td>
                  <StatusPill tone={row.tone}>{row.status}</StatusPill>
                </td>
                <td>
                  <a
                    href={row.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="c-source-link"
                    aria-label={`${row.code} evidence source ${row.sourceLabel}`}
                  >
                    {row.sourceLabel}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {guard.telemetry.token2022Extensions.length > 0 ? (
        <div className="c-extensions-strip mono-tabular">
          <strong>Token-2022 Extensions:</strong>{' '}
          {guard.telemetry.token2022Extensions
            .map((ext) => `${ext.type} (${ext.risk})`)
            .join(' · ')}
        </div>
      ) : null}
    </SurfacePanel>
  );
}
