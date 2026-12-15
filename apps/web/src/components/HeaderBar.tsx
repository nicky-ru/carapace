import type { DataMode } from '@carapace/schemas';
import { useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import type { ReactElement } from 'react';
import { formatProvenanceLabel, truncateMint } from '../lib/format.js';
import { ShellEmblemIcon, WalletIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { StatusPill } from './ui/StatusPill.js';

interface HeaderBarProps {
  readonly dataMode: DataMode;
  readonly recordedAt: string | null;
  readonly evaluatedAt: string;
}

export function HeaderBar({
  dataMode,
  recordedAt,
  evaluatedAt,
}: HeaderBarProps): ReactElement {
  const { publicKey, connecting, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const provenance = formatProvenanceLabel(dataMode, recordedAt, evaluatedAt);

  return (
    <header className="c-header">
      <div className="c-header-inner">
        <div className="c-header-left">
          <div className="c-brand">
            <ShellEmblemIcon size={18} />
            <span className="c-wordmark">CARAPACE</span>
            <span className="c-version-tag mono-tabular">[v0.1]</span>
          </div>

          <nav aria-label="Modules" className="c-module-nav">
            <button type="button" className="c-module-tab" aria-current="page">
              <span
                className="c-pill-dot c-pill-dot--solana"
                aria-hidden="true"
              />
              <span>Solana Guard</span>
            </button>
            <button
              type="button"
              className="c-module-tab c-module-tab--reserved"
              disabled
              aria-disabled="true"
            >
              <span
                className="c-pill-dot c-pill-dot--base"
                aria-hidden="true"
              />
              <span>Base B20 · v1</span>
            </button>
            <button
              type="button"
              className="c-module-tab c-module-tab--reserved"
              disabled
              aria-disabled="true"
            >
              <span>8004 Registry · v1</span>
            </button>
          </nav>
        </div>

        <div className="c-header-right">
          <StatusPill tone={provenance.tone} showDot>
            {provenance.label}
          </StatusPill>

          {publicKey ? (
            <div className="c-wallet-group">
              <ActionButton
                variant="active"
                onClick={() => setVisible(true)}
                aria-label={`Wallet connected ${publicKey.toBase58()}, change wallet`}
              >
                <WalletIcon size={14} />
                <span className="mono-tabular">
                  {truncateMint(publicKey.toBase58())}
                </span>
              </ActionButton>
              <ActionButton
                variant="subtle"
                onClick={() => {
                  void disconnect();
                }}
                aria-label="Disconnect Solana wallet"
              >
                Disconnect
              </ActionButton>
            </div>
          ) : (
            <ActionButton
              variant="default"
              disabled={connecting}
              onClick={() => setVisible(true)}
            >
              <WalletIcon size={14} />
              <span>
                {connecting ? 'Connecting...' : 'Connect Solana Wallet'}
              </span>
            </ActionButton>
          )}
        </div>
      </div>
    </header>
  );
}
