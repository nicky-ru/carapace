import type { CitationLink, SolanaGuardResponse } from '@carapace/schemas';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
import {
  QUARANTINE_BODY,
  QUARANTINE_TITLE,
  formatNarrativeCostBadge,
} from '../lib/format.js';
import { ActionButton } from './ui/ActionButton.js';
import { SurfacePanel } from './ui/SurfacePanel.js';

interface SynthesisPanelProps {
  readonly guard: SolanaGuardResponse;
  readonly loading: boolean;
  readonly explaining: boolean;
  readonly onRequestExplain: () => void;
}

function renderSummaryWithCitations(
  summary: string,
  citations: readonly CitationLink[],
): readonly ReactNode[] {
  const parts = summary.split(/(\[\d+\])/g);
  let offset = 0;

  return parts.map((part) => {
    const tokenOffset = offset;
    offset += part.length;
    const match = /^\[(\d+)\]$/.exec(part);
    if (!match) {
      return <span key={`txt-${tokenOffset}`}>{part}</span>;
    }
    const index = Number(match[1]) - 1;
    const citation = citations[index];
    if (!citation) {
      return <span key={`ref-${tokenOffset}`}>{part}</span>;
    }
    return (
      <a
        key={`cit-${tokenOffset}-${citation.sourceUrl}`}
        href={citation.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="c-citation-chip"
        aria-label={`Citation ${part}: ${citation.claim}`}
      >
        {part}
      </a>
    );
  });
}

const INITIAL_CITATIONS = 3;

export function SynthesisPanel({
  guard,
  loading,
  explaining,
  onRequestExplain,
}: SynthesisPanelProps): ReactElement {
  const [citationsExpanded, setCitationsExpanded] = useState(false);

  useEffect(() => {
    void guard.auditHash;
    setCitationsExpanded(false);
  }, [guard.auditHash]);

  const { narrative, telemetry } = guard;
  const showQuarantine =
    !telemetry.coingecko.gtVerified || narrative.metadataQuarantined;
  const canExplain = guard.verdict === 'EXECUTE' || guard.verdict === 'CAUTION';
  const costText = formatNarrativeCostBadge(guard);

  const hasMoreCitations = narrative.citations.length > INITIAL_CITATIONS;
  const visibleCitations =
    hasMoreCitations && !citationsExpanded
      ? narrative.citations.slice(0, INITIAL_CITATIONS)
      : narrative.citations;
  const hiddenCitationCount = narrative.citations.length - INITIAL_CITATIONS;

  return (
    <SurfacePanel
      title="Summary"
      headerRight={
        <span className="c-panel-meta mono-tabular">{costText}</span>
      }
    >
      <div className="c-stack" aria-busy={loading || explaining}>
        {showQuarantine ? (
          <div className="c-quarantine-box" role="note">
            <p className="c-quarantine-title">{QUARANTINE_TITLE}</p>
            <p className="c-quarantine-body">{QUARANTINE_BODY}</p>
          </div>
        ) : null}

        {loading || explaining ? (
          <div className="c-stack">
            <span className="c-skeleton-bar" aria-hidden="true" />
            <span
              className="c-skeleton-bar c-skeleton-bar--sm"
              aria-hidden="true"
            />
          </div>
        ) : narrative.summary ? (
          <p className="c-prose">
            {renderSummaryWithCitations(narrative.summary, narrative.citations)}
          </p>
        ) : (
          <p className="c-prose">
            Deterministic gate completed with status {guard.verdict} (risk score{' '}
            <span className="mono-tabular">{guard.riskScore}/100</span>).
          </p>
        )}

        {narrative.citations.length > 0 ? (
          <div className="c-citations-block">
            <ol className="c-citation-list">
              {visibleCitations.map((cit) => (
                <li key={`${cit.claim}-${cit.sourceUrl}`}>
                  <span>{cit.claim} </span>
                  <a
                    href={cit.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="c-source-link"
                  >
                    Source ↗
                  </a>
                </li>
              ))}
            </ol>
            {hasMoreCitations ? (
              <button
                type="button"
                className="c-text-toggle"
                aria-expanded={citationsExpanded}
                onClick={() => setCitationsExpanded((prev) => !prev)}
              >
                {citationsExpanded
                  ? 'Show fewer'
                  : `Show ${hiddenCitationCount} more ${hiddenCitationCount === 1 ? 'source' : 'sources'}`}
              </button>
            ) : null}
          </div>
        ) : null}

        {narrative.invalidationTriggers.length > 0 ? (
          <div className="c-invalidation-block">
            <span className="c-field-label">Invalidation trigger</span>
            <span className="c-prose">{narrative.invalidationTriggers[0]}</span>
          </div>
        ) : null}

        {narrative.droppedMalformedCards > 0 ? (
          <p className="c-kpi-sub">
            Dropped {narrative.droppedMalformedCards} invalid signal card(s).
          </p>
        ) : null}

        {canExplain ? (
          <div>
            <ActionButton
              variant="default"
              disabled={loading || explaining}
              onClick={onRequestExplain}
            >
              {explaining ? 'Generating summary…' : 'Generate AI summary'}
            </ActionButton>
          </div>
        ) : null}
      </div>
    </SurfacePanel>
  );
}
