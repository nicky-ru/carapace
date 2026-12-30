import type { CitationLink, SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement, ReactNode } from 'react';
import {
  QUARANTINE_BODY,
  QUARANTINE_TITLE,
  ZERO_LLM_BLOCK_BADGE,
  ZERO_LLM_SHORT_CIRCUIT_BADGE,
} from '../lib/format.js';
import { DocIcon, ShieldIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { StatusPill } from './ui/StatusPill.js';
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

export function SynthesisPanel({
  guard,
  loading,
  explaining,
  onRequestExplain,
}: SynthesisPanelProps): ReactElement {
  const { narrative, telemetry } = guard;
  const showQuarantine =
    !telemetry.market.gtVerified || narrative.metadataQuarantined;
  const canExplain =
    guard.dataMode !== 'RECORDED_REPLAY' &&
    (guard.verdict === 'EXECUTE' || guard.verdict === 'CAUTION');

  const headerBadge =
    guard.verdict === 'BLOCK_RISK'
      ? ZERO_LLM_BLOCK_BADGE
      : narrative.status === 'GENERATED'
        ? `${narrative.llmTelemetry.model ?? 'Gemini'} · Verified Citations`
        : ZERO_LLM_SHORT_CIRCUIT_BADGE;

  const badgeTone =
    guard.verdict === 'BLOCK_RISK'
      ? 'block'
      : narrative.status === 'GENERATED'
        ? 'accent'
        : 'execute';

  return (
    <SurfacePanel
      title="Bounded Citation Synthesis"
      headerRight={<StatusPill tone={badgeTone}>{headerBadge}</StatusPill>}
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
          <ol className="c-citation-list">
            {narrative.citations.map((cit) => (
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
        ) : null}

        {narrative.invalidationTriggers.length > 0 ? (
          <div className="c-kv-row">
            <span className="c-field-label">Invalidation Trigger</span>
            <span className="c-prose">{narrative.invalidationTriggers[0]}</span>
          </div>
        ) : null}

        {narrative.droppedMalformedCards > 0 ? (
          <p className="c-kpi-sub mono-tabular">
            Dropped {narrative.droppedMalformedCards} malformed signal card(s)
            via NEW-API-03.
          </p>
        ) : null}

        {canExplain ? (
          <div>
            <ActionButton
              variant="default"
              disabled={loading || explaining}
              onClick={onRequestExplain}
            >
              <DocIcon size={14} />
              <span>
                {explaining
                  ? 'Synthesizing Citations...'
                  : 'Request Optional Explain'}
              </span>
            </ActionButton>
          </div>
        ) : (
          <div className="c-kv-row">
            <span className="c-field-label">LLM Bypass</span>
            <span className="mono-tabular">
              <ShieldIcon size={13} /> $0.00 inference on {guard.verdict}
            </span>
          </div>
        )}
      </div>
    </SurfacePanel>
  );
}
