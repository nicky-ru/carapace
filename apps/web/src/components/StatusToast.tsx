import type { ReactElement } from 'react';
import { CloseIcon } from './Icons.js';

export interface ToastNotification {
  readonly code: string;
  readonly message: string;
  readonly isError: boolean;
  readonly txSignature?: string | undefined;
  readonly explorerUrl?: string | undefined;
  readonly detail?: string | undefined;
}

function solscanHref(toast: ToastNotification): string | null {
  if (toast.explorerUrl) {
    try {
      const url = new URL(toast.explorerUrl);
      if (url.protocol === 'https:' && url.hostname === 'solscan.io') {
        return url.toString();
      }
    } catch {
      return null;
    }
    return null;
  }
  if (
    toast.txSignature &&
    /^[1-9A-HJ-NP-Za-km-z]{64,128}$/.test(toast.txSignature)
  ) {
    return `https://solscan.io/tx/${toast.txSignature}`;
  }
  return null;
}

interface StatusToastProps {
  readonly toast: ToastNotification | null;
  readonly onDismiss: () => void;
}

export function StatusToast({
  toast,
  onDismiss,
}: StatusToastProps): ReactElement {
  const explorerHref = toast ? solscanHref(toast) : null;
  return (
    <div
      className="c-toast-region"
      // biome-ignore lint/a11y/useSemanticElements: explicit role="status" non-blocking toast required by design contract
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {toast ? (
        <div className={toast.isError ? 'c-toast c-toast--error' : 'c-toast'}>
          <div>
            <div className="c-toast-code mono-tabular">{toast.code}</div>
            <p className="c-toast-msg">{toast.message}</p>
            {toast.detail ? (
              <details className="c-toast-details">
                <summary>Details</summary>
                <p className="c-toast-msg mono-tabular">{toast.detail}</p>
              </details>
            ) : null}
            {toast.txSignature ? (
              <p className="c-toast-msg mono-tabular">{toast.txSignature}</p>
            ) : null}
            {explorerHref ? (
              <p className="c-toast-msg">
                <a
                  href={explorerHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="c-source-link"
                >
                  View transaction on Solscan
                </a>
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="c-toast-dismiss"
            aria-label="Dismiss notification"
            onClick={onDismiss}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
