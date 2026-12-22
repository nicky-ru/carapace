import type {
  SafeRoutePreflight,
  SolanaGuardResponse,
} from '@carapace/schemas';
import type { ReactElement } from 'react';
import { describeFirstTimeTokenSetup } from '../lib/broadcast-copy.js';
import {
  SAFE_ROUTE_FEE_COPY,
  ZERO_CUSTODY_NOTE,
  canSignSwap,
  getVerdictUiConfig,
  truncateAuditHash,
} from '../lib/format.js';
import { useCopyFeedback } from '../lib/use-copy-feedback.js';
import { CheckIcon, CopyIcon, DocIcon, ShieldIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { StatusPill } from './ui/StatusPill.js';
import { SurfacePanel } from './ui/SurfacePanel.js';

interface SafeRoutePanelProps {
  readonly connected: boolean;
  readonly guard: SolanaGuardResponse;
  readonly cautionAck: boolean;
  readonly onCautionAckChange: (checked: boolean) => void;
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly swapPreflight?: SafeRoutePreflight | null | undefined;
  readonly onRunLiveCheck: () => void;
  readonly onSignSwap: () => void;
  readonly onAnchorMemo: () => void;
}

export function SafeRoutePanel({
  connected,
  guard,
  cautionAck,
  onCautionAckChange,
  signingAction,
  swapPreflight,
  onRunLiveCheck,
  onSignSwap,
  onAnchorMemo,
}: SafeRoutePanelProps): ReactElement {
  const config = getVerdictUiConfig(guard.verdict);
  const replay = guard.dataMode === 'RECORDED_REPLAY';
  const swapBlocked = !config.swapAllowed;
  const needsAck = !replay && config.requiresAck;
  const swapDisabled =
    replay || !canSignSwap(guard, cautionAck) || signingAction !== null;
  const showFirstBuyNote =
    !replay && !swapBlocked && swapPreflight?.outputAtaExists !== true;
  const firstBuyNote = showFirstBuyNote
    ? describeFirstTimeTokenSetup({
        preflight: swapPreflight ?? undefined,
        symbol: guard.symbol,
        mint: guard.mint,
      })
    : null;

  const { copied, copyFailed, copyTip, copy } = useCopyFeedback();

  const handleCopyAuditHash = async (): Promise<void> => {
    await copy(guard.auditHash);
  };

  const swapButtonLabel =
    signingAction === 'swap_with_memo'
      ? 'Building & Signing Swap...'
      : replay
        ? 'Live Check Required to Sign'
        : swapBlocked
          ? `Swap Blocked by Policy (${guard.verdict})`
          : needsAck && !cautionAck
            ? 'Acknowledge Caution to Sign Swap'
            : connected
              ? 'Sign Safe-Route Swap'
              : 'Connect Solana Wallet';

  const memoButtonLabel =
    signingAction === 'memo_only'
      ? 'Building Memo v2 Receipt...'
      : 'Anchor Memo v2 Audit Receipt';

  return (
    <SurfacePanel
      title="Non-Custodial Safe-Route"
      headerRight={<StatusPill tone="neutral">ZERO CUSTODY</StatusPill>}
    >
      <div className="c-stack">
        <div className="c-kv-row">
          <span className="c-field-label">Audit SHA-256</span>
          <div className="c-copy-wrap">
            <code id="audit-hash-value" className="mono-tabular">
              {truncateAuditHash(guard.auditHash)}
            </code>
            <button
              type="button"
              className="c-copy-btn"
              aria-label="Copy full audit SHA-256 hash"
              onClick={() => {
                void handleCopyAuditHash();
              }}
            >
              {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              <span>Copy</span>
            </button>
            <span
              className="c-copy-tip"
              // biome-ignore lint/a11y/useSemanticElements: explicit role="status" live feedback bubble required by design contract
              role="status"
              data-visible={copyTip.length > 0 ? 'true' : 'false'}
              data-failed={copyFailed ? 'true' : 'false'}
            >
              {copyTip}
            </span>
          </div>
        </div>

        <p className="c-fee-notice">{SAFE_ROUTE_FEE_COPY}</p>
        {guard.safeRoute.protocolFeeBps > 0 ? (
          <p className="c-fee-notice mono-tabular">
            {guard.safeRoute.protocolFeeNotice}
          </p>
        ) : null}

        <p className="c-custody-note">{ZERO_CUSTODY_NOTE}</p>

        {firstBuyNote ? (
          <div className="c-first-buy-note" role="note">
            <p className="c-first-buy-title">{firstBuyNote.title}</p>
            <p className="c-first-buy-body">{firstBuyNote.message}</p>
          </div>
        ) : null}

        {replay ? (
          <div className="c-quarantine-box" role="note">
            <p className="c-quarantine-title">Recorded Replay Snapshot</p>
            <p className="c-quarantine-body">
              Signing is disabled on recorded snapshots. Run a live check to
              inspect current chain state and build an unsigned transaction.
            </p>
          </div>
        ) : null}

        {needsAck ? (
          <label htmlFor="caution-ack-checkbox" className="c-checkbox-label">
            <input
              id="caution-ack-checkbox"
              type="checkbox"
              className="c-checkbox-input"
              checked={cautionAck}
              onChange={(event) => onCautionAckChange(event.target.checked)}
            />
            <span>
              I have reviewed the warnings for this trade and accept the risks.
            </span>
          </label>
        ) : null}

        <div className="c-action-stack">
          {replay ? (
            <ActionButton
              variant="primary"
              className="c-action-full"
              disabled={signingAction !== null}
              onClick={onRunLiveCheck}
            >
              <span>Run Live Check to Enable Signing →</span>
            </ActionButton>
          ) : null}

          <ActionButton
            variant={swapDisabled ? 'subtle' : 'primary'}
            className="c-action-full"
            disabled={swapDisabled}
            onClick={onSignSwap}
          >
            <ShieldIcon size={14} />
            <span>{swapButtonLabel}</span>
          </ActionButton>

          <ActionButton
            variant="default"
            className="c-action-full"
            disabled={replay || signingAction !== null}
            onClick={onAnchorMemo}
          >
            <DocIcon size={14} />
            <span>{memoButtonLabel}</span>
          </ActionButton>
        </div>
      </div>
    </SurfacePanel>
  );
}
