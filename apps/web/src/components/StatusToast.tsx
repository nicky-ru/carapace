import type { ReactElement } from 'react';
import { CloseIcon } from './Icons.js';

export interface ToastNotification {
  readonly code: string;
  readonly message: string;
  readonly isError: boolean;
  readonly txSignature?: string | undefined;
}

interface StatusToastProps {
  readonly toast: ToastNotification | null;
  readonly onDismiss: () => void;
}

export function StatusToast({
  toast,
  onDismiss,
}: StatusToastProps): ReactElement {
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
            {toast.txSignature ? (
              <p className="c-toast-msg mono-tabular">
                <a
                  href={`https://solscan.io/tx/${toast.txSignature}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="c-source-link"
                >
                  View Tx on Solscan ↗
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
