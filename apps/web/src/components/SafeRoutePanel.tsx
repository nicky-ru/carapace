import type { SolanaGuardResponse } from '@carapace/schemas';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import {
  SAFE_ROUTE_FEE_COPY,
  ZERO_CUSTODY_NOTE,
  canSignSwap,
  getVerdictUiConfig,
  truncateAuditHash,
} from '../lib/format.js';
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
  readonly onSignSwap: () => void;
  readonly onAnchorMemo: () => void;
}

function legacyCopyText(text: string): boolean {
  const previousFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export function SafeRoutePanel({
  connected,
  guard,
  cautionAck,
  onCautionAckChange,
  signingAction,
  onSignSwap,
  onAnchorMemo,
}: SafeRoutePanelProps): ReactElement {
  const config = getVerdictUiConfig(guard.verdict);
  const swapBlocked = !config.swapAllowed;
  const needsAck = config.requiresAck;
  const swapDisabled =
    !canSignSwap(guard, cautionAck) || signingAction !== null;

  const [copied, setCopied] = useState(false);
  const [copyTip, setCopyTip] = useState('');
  const [copyFailed, setCopyFailed] = useState(false);
  const lastTipRef = useRef('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const showCopyFeedback = (ok: boolean): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    let msg = ok ? 'Copied' : 'Copy failed';
    if (msg === lastTipRef.current) {
      msg = `${msg}\u00A0`;
    }
    lastTipRef.current = msg;
    setCopied(ok);
    setCopyFailed(!ok);
    setCopyTip(msg);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
      setCopyTip('');
    }, 2000);
  };

  const handleCopyAuditHash = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(guard.auditHash);
      showCopyFeedback(true);
    } catch {
      const ok = legacyCopyText(guard.auditHash);
      showCopyFeedback(ok);
    }
  };

  const swapButtonLabel =
    signingAction === 'swap_with_memo'
      ? 'Building & Signing Swap...'
      : swapBlocked
        ? `Swap Blocked by Policy (${guard.verdict})`
        : needsAck && !cautionAck
          ? 'Acknowledge Caution to Sign Swap'
          : connected
            ? 'Sign Safe-Route Swap'
            : 'Connect Solana wallet';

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
            disabled={signingAction !== null}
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
