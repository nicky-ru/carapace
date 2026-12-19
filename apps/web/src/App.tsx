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
import {
  type ReactElement,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AgentSetup } from './components/AgentSetup.js';
import { DiscoveryFooter } from './components/DiscoveryFooter.js';
import { HeaderBar, Hero } from './components/HeaderBar.js';
import { Attribution, KpiStrip } from './components/KpiStrip.js';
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
  fetchSolanaGuard,
} from './lib/api-client.js';
import { describeBroadcastRejection } from './lib/broadcast-copy.js';
import { canSignSwap, formatNarrativeCostBadge } from './lib/format.js';
import { getReplaySnapshotByMint } from './lib/replay-data.js';
import { buildSniperCheckRows } from './lib/sniper-rows.js';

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

  const revision = useRef(0);
  const [guard, setGuard] = useState<SolanaGuardResponse | null>(null);
  const [fallback, setFallback] = useState(false);
  const [queryInput, setQueryInput] = useState('');
  const [amountAtomic, setAmountAtomic] = useState('100000000');
  const [cautionAck, setCautionAck] = useState(false);
  const [loading, setLoading] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [signingAction, setSigningAction] = useState<
    'swap_with_memo' | 'memo_only' | null
  >(null);
  const [toast, setToast] = useState<ToastNotification | null>(null);

  function edit(query: string, amount: string) {
    revision.current++;
    setGuard(null);
    setCautionAck(false);
    setLoading(false);
    setExplaining(false);
    setFallback(false);
    setToast(null);
    setQueryInput(query);
    setAmountAtomic(amount);
  }
  function reveal() {
    requestAnimationFrame(() => document.getElementById('result')?.focus());
  }
  function example(mint: string) {
    const snapshot = getReplaySnapshotByMint(mint);
    if (!snapshot) return;
    edit(mint, snapshot.telemetry.jupiterSimulation.inputAmountAtomic);
    setGuard(snapshot);
    reveal();
  }
  async function check(mint: string, explain = false) {
    const mode =
      explain && guard?.dataMode === 'RECORDED_REPLAY' ? 'replay' : 'live';
    if (explain) {
      setExplaining(true);
      setCautionAck(false);
    } else {
      edit(mint, amountAtomic);
      setLoading(true);
    }
    const id = ++revision.current;
    try {
      const next = await fetchSolanaGuard({
        mint,
        amountAtomic,
        mode,
        explain,
      });
      if (id !== revision.current) return;
      if (next.mint !== mint)
        throw new Error('Unexpected token returned. Please check again.');
      const recorded = next.dataMode === 'RECORDED_REPLAY';
      if (
        !recorded &&
        next.telemetry.jupiterSimulation.inputAmountAtomic !== amountAtomic
      )
        throw new Error('Trade amount changed. Please check again.');
      setGuard(next);
      setAmountAtomic(next.telemetry.jupiterSimulation.inputAmountAtomic);
      if (mode === 'live') setFallback(recorded);
      if (!explain || guard?.verdict !== next.verdict) reveal();
    } catch (error) {
      if (id !== revision.current) return;
      setToast({ ...classifyWalletError(error), isError: true });
    } finally {
      if (id === revision.current) {
        setLoading(false);
        setExplaining(false);
      }
    }
  }

  const handleSafeRouteAction = useCallback(
    async (action: 'swap_with_memo' | 'memo_only'): Promise<void> => {
      if (
        !guard ||
        guard.dataMode === 'RECORDED_REPLAY' ||
        explaining ||
        signingAction
      )
        return;
      if (action === 'swap_with_memo' && !canSignSwap(guard, cautionAck))
        return;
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
        const built = await buildSafeRouteSwap(
          {
            mint: guard.mint,
            inputMint: guard.telemetry.jupiterSimulation.inputMint,
            amountAtomic: guard.telemetry.jupiterSimulation.inputAmountAtomic,
            takerPublicKey: publicKey.toBase58(),
            slippageBps: 150,
            acknowledgeCaution: action === 'memo_only' ? true : cautionAck,
            includeMemoReceipt: true,
            mode: action,
          },
          'live',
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
    [
      cautionAck,
      guard,
      explaining,
      signingAction,
      publicKey,
      setVisible,
      signTransaction,
    ],
  );

  const rows = guard ? buildSniperCheckRows(guard) : [];
  const locked = signingAction !== null;
  const replay = guard?.dataMode === 'RECORDED_REPLAY';
  const eligible = guard?.verdict === 'EXECUTE' || guard?.verdict === 'CAUTION';
  const route =
    guard && !replay ? (
      <SafeRoutePanel
        connected={Boolean(publicKey)}
        guard={guard}
        cautionAck={cautionAck}
        onCautionAckChange={setCautionAck}
        signingAction={signingAction}
        onSignSwap={() => void handleSafeRouteAction('swap_with_memo')}
        onAnchorMemo={() => void handleSafeRouteAction('memo_only')}
      />
    ) : null;
  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to content
      </a>
      <HeaderBar />
      <main className="c-main" id="main-content">
        <Hero />
        <QueryPresetBar
          query={queryInput}
          amount={amountAtomic}
          locked={locked || explaining}
          loading={loading}
          onEdit={edit}
          onExample={example}
          onCheck={(mint) => void check(mint)}
        />
        {loading && (
          <output>Checking permissions, liquidity and exit routes…</output>
        )}
        {guard && (
          <section id="result" key={guard.auditHash} tabIndex={-1}>
            {fallback && (
              <p>
                Live data unavailable. Showing the recorded example at its
                original trade size.
              </p>
            )}
            <VerdictBanner
              guard={guard}
              locked={locked || explaining}
              onRecheck={() => void check(guard.mint)}
              onReset={() => {
                edit('', amountAtomic);
                document.getElementById('token')?.focus();
              }}
            />
            {!replay && eligible && (
              <details className="review">
                <summary>
                  {guard.verdict === 'CAUTION' ? 'Review risks' : 'Review swap'}
                </summary>
                {route}
              </details>
            )}
            <details>
              <summary>
                Security checks{' '}
                <span>
                  {rows.filter((r) => r.status === 'FAIL').length} failed ·{' '}
                  {rows.filter((r) => r.status === 'WARN').length} warnings
                </span>
              </summary>
              <SniperChecksTable guard={guard} />
            </details>
            <details>
              <summary>Market &amp; liquidity</summary>
              <KpiStrip guard={guard} />
            </details>
            <details>
              <summary>Evidence &amp; citations</summary>
              <SynthesisPanel
                guard={guard}
                loading={locked}
                explaining={explaining}
                onRequestExplain={() => void check(guard.mint, true)}
              />
            </details>
            <details>
              <summary>
                Technical details{' '}
                <span>
                  {guard.verdict} · {guard.riskScore}/100
                </span>
              </summary>
              <div className="technical">
                <code>{guard.reasonCodes.join(' · ')}</code>
                <p>{formatNarrativeCostBadge(guard)}</p>
                {replay ? (
                  <code>Audit SHA-256 · {guard.auditHash}</code>
                ) : (
                  !eligible && route
                )}
              </div>
            </details>
          </section>
        )}
        <Attribution />
        <AgentSetup />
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
      <WalletProvider wallets={wallets} onError={handleWalletError}>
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
