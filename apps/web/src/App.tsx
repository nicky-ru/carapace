import type { SolanaGuardResponse } from '@carapace/schemas';
import {
  WalletAdapterNetwork,
  type WalletError,
} from '@solana/wallet-adapter-base';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import {
  ConnectionProvider,
  WalletProvider,
  useWallet,
} from '@solana/wallet-adapter-react';
import {
  WalletModalProvider,
  useWalletModal,
} from '@solana/wallet-adapter-react-ui';
import { SolflareWalletAdapter } from '@solana/wallet-adapter-solflare';
import { VersionedTransaction, clusterApiUrl } from '@solana/web3.js';
import { type ReactElement, useCallback, useMemo, useState } from 'react';
import { DiscoveryFooter } from './components/DiscoveryFooter.js';
import { HeaderBar } from './components/HeaderBar.js';
import { KpiStrip } from './components/KpiStrip.js';
import { QueryPresetBar } from './components/QueryPresetBar.js';
import { SafeRoutePanel } from './components/SafeRoutePanel.js';
import { SniperChecksTable } from './components/SniperChecksTable.js';
import {
  StatusToast,
  type ToastNotification,
} from './components/StatusToast.js';
import { SynthesisPanel } from './components/SynthesisPanel.js';
import { VerdictBanner } from './components/ui/VerdictBanner.js';
import {
  CarapaceApiError,
  broadcastSignedSwap,
  buildSafeRouteSwap,
  fetchPresets,
  fetchSolanaGuard,
} from './lib/api-client.js';
import { describeBroadcastRejection } from './lib/broadcast-copy.js';
import {
  type UiPresetOption,
  getDefaultReplaySnapshot,
  getInitialPresets,
  getReplaySnapshotByMint,
  mergePresetSummaries,
  resolveQueryToMint,
} from './lib/replay-data.js';

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function classifyWalletError(error: unknown): {
  readonly code: string;
  readonly message: string;
} {
  if (error instanceof CarapaceApiError) {
    return { code: error.code, message: error.message };
  }
  const msg = error instanceof Error ? error.message : String(error);
  const lower = msg.toLowerCase();
  if (
    lower.includes('reject') ||
    lower.includes('declin') ||
    lower.includes('cancel') ||
    lower.includes('user denied')
  ) {
    return {
      code: 'WALLET_SIGNATURE_REJECTED',
      message: 'Wallet signature request was declined in your wallet.',
    };
  }
  return {
    code: 'WALLET_EXECUTION_ERROR',
    message: msg || 'Transaction build or signing failed.',
  };
}

function CarapaceTerminal(): ReactElement {
  const { publicKey, signTransaction } = useWallet();
  const { setVisible } = useWalletModal();

  const initialGuard = useMemo(() => getDefaultReplaySnapshot(), []);
  const [presets, setPresets] = useState<readonly UiPresetOption[]>(() =>
    getInitialPresets(),
  );
  const [guard, setGuard] = useState<SolanaGuardResponse>(initialGuard);
  const [mode, setMode] = useState<'live' | 'replay'>('replay');
  const [queryInput, setQueryInput] = useState(initialGuard.mint);
  const [amountAtomic, setAmountAtomic] = useState('100000000');
  const [cautionAck, setCautionAck] = useState(false);
  const [loading, setLoading] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [signingAction, setSigningAction] = useState<
    'swap_with_memo' | 'memo_only' | null
  >(null);
  const [toast, setToast] = useState<ToastNotification | null>(null);

  const runLiveGuard = useCallback(
    async (
      targetMint: string,
      sizeAtomic: string,
      targetMode: 'live' | 'replay',
      explain: boolean,
    ): Promise<void> => {
      if (explain) {
        setExplaining(true);
      } else {
        setLoading(true);
      }
      try {
        const nextGuard = await fetchSolanaGuard({
          mint: targetMint,
          amountAtomic: sizeAtomic,
          mode: targetMode,
          explain,
        });
        setGuard(nextGuard);
        setQueryInput(nextGuard.mint);
        if (!explain) {
          setCautionAck(false);
        } else if (nextGuard.narrative.status !== 'GENERATED') {
          setToast({
            code: 'NARRATIVE_DETERMINISTIC_FALLBACK',
            message:
              'LLM narrator key unavailable on API; deterministic cited summary remains $0.00.',
            isError: false,
          });
        }
      } catch (error) {
        const err = classifyWalletError(error);
        setToast({
          code: err.code,
          message: err.message,
          isError: true,
        });
      } finally {
        setLoading(false);
        setExplaining(false);
      }
    },
    [],
  );

  const handleSelectPreset = useCallback(
    (preset: UiPresetOption): void => {
      setQueryInput(preset.mint);
      setCautionAck(false);
      if (mode === 'replay') {
        const localSnapshot = getReplaySnapshotByMint(preset.mint);
        if (localSnapshot) {
          setGuard(localSnapshot);
          return;
        }
      }
      void runLiveGuard(preset.mint, amountAtomic, mode, false);
    },
    [amountAtomic, mode, runLiveGuard],
  );

  const handleModeChange = useCallback(
    (nextMode: 'live' | 'replay'): void => {
      if (nextMode === mode) return;
      setMode(nextMode);
      setCautionAck(false);

      if (nextMode === 'replay') {
        const localSnapshot = getReplaySnapshotByMint(guard.mint);
        if (localSnapshot) {
          setGuard(localSnapshot);
          setQueryInput(localSnapshot.mint);
          return;
        }
        const fallbackSnapshot = getDefaultReplaySnapshot();
        setGuard(fallbackSnapshot);
        setQueryInput(fallbackSnapshot.mint);
        setToast({
          code: 'REPLAY_FIXTURE_LOADED',
          message:
            'Switched to Recorded Replay fixture (current live mint has no offline snapshot).',
          isError: false,
        });
        return;
      }

      void runLiveGuard(guard.mint, amountAtomic, 'live', false);
      void fetchPresets('live')
        .then((res) => {
          setPresets((prev) => mergePresetSummaries(prev, res.presets));
        })
        .catch(() => {
          // Live guard error toast already surfaces API connectivity issues if offline.
        });
    },
    [amountAtomic, guard.mint, mode, runLiveGuard],
  );

  const handleRunGuard = useCallback((): void => {
    const resolvedMint = resolveQueryToMint(queryInput, presets);
    if (!resolvedMint) {
      setToast({
        code: 'INVALID_MINT_ADDRESS',
        message:
          'Enter a valid Solana base58 mint address or preset symbol (BERN, ORDILINK, NVDAx, JUP).',
        isError: true,
      });
      return;
    }

    if (mode === 'replay') {
      const localSnapshot = getReplaySnapshotByMint(resolvedMint);
      if (localSnapshot) {
        setGuard(localSnapshot);
        setQueryInput(localSnapshot.mint);
        setCautionAck(false);
        return;
      }
    }

    void runLiveGuard(resolvedMint, amountAtomic, mode, false);
  }, [amountAtomic, mode, presets, queryInput, runLiveGuard]);

  const handleRequestExplain = useCallback((): void => {
    const requestMode =
      guard.dataMode === 'RECORDED_REPLAY' ? 'replay' : 'live';
    void runLiveGuard(
      guard.mint,
      guard.telemetry.jupiterSimulation.inputAmountAtomic,
      requestMode,
      true,
    );
  }, [guard, runLiveGuard]);

  const handleSafeRouteAction = useCallback(
    async (action: 'swap_with_memo' | 'memo_only'): Promise<void> => {
      if (!publicKey) {
        setVisible(true);
        setToast({
          code: 'WALLET_REQUIRED',
          message:
            'Connect a Solana wallet to sign this non-custodial transaction.',
          isError: false,
        });
        return;
      }

      setSigningAction(action);
      try {
        const buildMode =
          guard.dataMode === 'RECORDED_REPLAY' ? 'replay' : 'live';
        const built = await buildSafeRouteSwap(
          {
            mint: guard.mint,
            inputMint: guard.telemetry.jupiterSimulation.inputMint,
            amountAtomic:
              action === 'swap_with_memo'
                ? amountAtomic
                : guard.telemetry.jupiterSimulation.inputAmountAtomic,
            takerPublicKey: publicKey.toBase58(),
            slippageBps: 150,
            acknowledgeCaution: action === 'memo_only' ? true : cautionAck,
            includeMemoReceipt: true,
            mode: action,
          },
          buildMode,
        );

        const txBytes = decodeBase64Bytes(built.unsignedTransactionBase64);
        const transaction = VersionedTransaction.deserialize(txBytes);

        if (!signTransaction) {
          setToast({
            code: 'WALLET_SIGN_UNSUPPORTED',
            message:
              'This wallet cannot sign in the browser. Connect Phantom or Solflare and try again.',
            isError: true,
          });
          return;
        }

        const signed = await signTransaction(transaction);
        try {
          const broadcast = await broadcastSignedSwap({
            signedTransactionBase64: encodeBase64Bytes(signed.serialize()),
          });
          setToast({
            code:
              action === 'memo_only'
                ? 'MEMO_RECEIPT_BROADCAST'
                : 'SAFE_ROUTE_BROADCAST',
            message: `Signed in wallet and broadcast via Carapace (${built.protocolFeeBps} bps protocol fee).`,
            isError: false,
            txSignature: broadcast.signature,
            explorerUrl: broadcast.explorerUrl,
          });
        } catch (rpcError) {
          const rpcMessage =
            rpcError instanceof Error
              ? rpcError.message
              : 'RPC broadcast rejected';
          const reason =
            rpcError instanceof CarapaceApiError ? rpcError.reason : undefined;
          const technical =
            rpcError instanceof CarapaceApiError && rpcError.detail
              ? rpcError.detail
              : rpcMessage;
          const copy = describeBroadcastRejection({
            reason,
            technical,
            symbol: guard.symbol,
            mint: guard.mint,
          });
          setToast({
            code: copy.code,
            message: copy.message,
            isError: true,
            ...(copy.detail ? { detail: copy.detail } : {}),
          });
        }
      } catch (error) {
        const err = classifyWalletError(error);
        setToast({
          code: err.code,
          message: err.message,
          isError: true,
        });
      } finally {
        setSigningAction(null);
      }
    },
    [amountAtomic, cautionAck, guard, publicKey, setVisible, signTransaction],
  );

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to content
      </a>

      <HeaderBar
        dataMode={guard.dataMode}
        recordedAt={guard.recordedAt}
        evaluatedAt={guard.evaluatedAt}
      />

      <main className="c-main">
        <h1 id="main-content" tabIndex={-1} className="visually-hidden">
          Carapace Solana Pre-Sign Security Firewall &amp; Safe-Route Terminal
        </h1>

        <QueryPresetBar
          queryInput={queryInput}
          onQueryInputChange={setQueryInput}
          amountAtomic={amountAtomic}
          onAmountAtomicChange={setAmountAtomic}
          presets={presets}
          activeMint={guard.mint}
          mode={mode}
          onModeChange={handleModeChange}
          onSelectPreset={handleSelectPreset}
          onRunGuard={handleRunGuard}
          loading={loading}
          guard={guard}
        />

        <VerdictBanner guard={guard} loading={loading} />

        <KpiStrip guard={guard} loading={loading} />

        <div className="c-exec-grid">
          <SniperChecksTable guard={guard} loading={loading} />

          <div className="c-exec-side">
            <SynthesisPanel
              guard={guard}
              loading={loading}
              explaining={explaining}
              onRequestExplain={handleRequestExplain}
            />

            <SafeRoutePanel
              guard={guard}
              cautionAck={cautionAck}
              onCautionAckChange={setCautionAck}
              signingAction={signingAction}
              onSignSwap={() => {
                void handleSafeRouteAction('swap_with_memo');
              }}
              onAnchorMemo={() => {
                void handleSafeRouteAction('memo_only');
              }}
            />
          </div>
        </div>

        <DiscoveryFooter />
      </main>

      <StatusToast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export function App(): ReactElement {
  const endpoint = useMemo(
    () => clusterApiUrl(WalletAdapterNetwork.Mainnet),
    [],
  );
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    [],
  );
  const [adapterNotice, setAdapterNotice] = useState<string | null>(null);

  const handleWalletError = useCallback((error: WalletError): void => {
    if (error.message) {
      setAdapterNotice(error.message);
    }
  }, []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect onError={handleWalletError}>
        <WalletModalProvider>
          <CarapaceTerminal />
          {adapterNotice ? (
            <StatusToast
              toast={{
                code: 'WALLET_ADAPTER_NOTICE',
                message: adapterNotice,
                isError: true,
              }}
              onDismiss={() => setAdapterNotice(null)}
            />
          ) : null}
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
