import type { ReactElement } from 'react';

interface KpiCellProps {
  readonly label: string;
  readonly value: string;
  readonly subtext: string;
  readonly sourceLabel: string;
  readonly sourceTitle?: string;
  readonly sourceUrl: string;
  readonly loading?: boolean | undefined;
}

export function KpiCell({
  label,
  value,
  subtext,
  sourceLabel,
  sourceTitle,
  sourceUrl,
  loading = false,
}: KpiCellProps): ReactElement {
  return (
    <article className="c-kpi">
      <div className="c-kpi-head">
        <span className="c-kpi-label">{label}</span>
        <a
          className="c-source-link"
          title={sourceTitle}
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${label} source: ${sourceLabel}`}
        >
          {sourceLabel}
        </a>
      </div>

      <div className="c-kpi-value mono-tabular">
        {loading ? (
          <span className="c-skeleton-bar" aria-hidden="true" />
        ) : (
          value
        )}
      </div>

      <p className="c-kpi-sub mono-tabular">
        {loading ? (
          <span
            className="c-skeleton-bar c-skeleton-bar--sm"
            aria-hidden="true"
          />
        ) : (
          subtext
        )}
      </p>
    </article>
  );
}
