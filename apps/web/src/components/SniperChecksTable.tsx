import type { SolanaGuardResponse } from '@carapace/schemas';
import { type ReactElement, useEffect, useState } from 'react';
import { buildSniperCheckRows } from '../lib/sniper-rows.js';
import { StatusPill } from './ui/StatusPill.js';
import { SurfacePanel } from './ui/SurfacePanel.js';

interface SniperChecksTableProps {
  readonly guard: SolanaGuardResponse;
  readonly loading?: boolean | undefined;
}

export function SniperChecksTable({
  guard,
  loading = false,
}: SniperChecksTableProps): ReactElement {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    void guard.auditHash;
    setExpanded(false);
  }, [guard.auditHash]);

  const rows = buildSniperCheckRows(guard)
    .slice()
    .sort(
      (a, b) =>
        Number(b.status === 'FAIL') - Number(a.status === 'FAIL') ||
        Number(b.status === 'WARN') - Number(a.status === 'WARN'),
    );
  const issueCount = rows.filter((row) => row.status !== 'PASS').length;
  const initialLimit = Math.max(5, issueCount);
  const canToggle = rows.length > initialLimit;
  const visibleRows =
    canToggle && !expanded ? rows.slice(0, initialLimit) : rows;
  const hiddenCount = rows.length - initialLimit;
  const headingId = 'sniper-checks-heading';

  return (
    <SurfacePanel title="Pre-sign checks" headingId={headingId} noBodyPadding>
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
            Deterministic pre-sign checks for {guard.symbol ?? guard.mint}
          </caption>
          <thead>
            <tr>
              <th scope="col">Check</th>
              <th scope="col">Observed</th>
              <th scope="col">Status</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={row.id} className="spec-row">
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
                      <span className="c-metric-value mono-tabular">
                        {row.observedValue}
                      </span>
                    )}
                  </div>
                </td>
                <td>
                  {row.status === 'PASS' ? (
                    <span className="c-status-pass">Pass</span>
                  ) : (
                    <StatusPill tone={row.tone}>
                      {row.status === 'FAIL' ? 'Fail' : 'Warn'}
                    </StatusPill>
                  )}
                </td>
                <td>
                  <a
                    href={row.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="c-source-link c-row-link"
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

      {canToggle ? (
        <button
          type="button"
          className="c-show-more-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded
            ? 'Show fewer checks'
            : `Show ${hiddenCount} more ${hiddenCount === 1 ? 'check' : 'checks'}`}
        </button>
      ) : null}

      {guard.telemetry.token2022Extensions.length > 0 ? (
        <div className="c-extensions-strip">
          <span className="c-extensions-label">Token-2022 extensions</span>
          <div className="c-extensions-list mono-tabular">
            {guard.telemetry.token2022Extensions.map((ext) => (
              <span key={`${ext.type}-${ext.risk}`}>
                {ext.type} ({ext.risk})
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </SurfacePanel>
  );
}
