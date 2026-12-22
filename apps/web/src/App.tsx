import type {
  SafeRoutePreflight,
  SolanaGuardResponse,
} from '@carapace/schemas';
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
import { BernProofStrip } from './components/BernProofStrip.js';
import { DiscoveryFooter } from './components/DiscoveryFooter.js';
import { HeaderBar } from './components/HeaderBar.js';
import { HeroSection } from './components/HeroSection.js';
import { HowItWorksSection } from './components/HowItWorksSection.js';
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
import {
  classifyWalletActionError,
  describeBroadcastRejection,
  describeFirstTimeTokenSetup,
  describeInsufficientInputBalancePreflight,
  describeInsufficientSolPreflight,
} from './lib/broadcast-copy.js';
import { USDC_INPUT_MINT, canSignSwap } from './lib/format.js';
import {
  DEFAULT_REPLAY_MINT,
  getDefaultReplaySnapshot,
  getReplaySnapshotByMint,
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

function toErrorToast(
  error: unknown,
  context: {
    readonly symbol?: string | null | undefined;
    readonly mint?: string | null | undefined;
  },
): ToastNotification {
  const err = classifyWalletActionError(error, context);
  return {
    code: err.code,
    message: err.message,
    isError: true,
    ...(err.detail ? { detail: err.detail } : {}),
  };
}

async function signAndBroadcastSwap(params: {
  readonly action: 'swap_with_memo' | 'memo_only';
  readonly guard: SolanaGuardResponse;
  readonly built: Awaited<ReturnType<typeof buildSafeRouteSwap>>;
  readonly signTransaction: (
    tx: VersionedTransaction,
  ) => Promise<VersionedTransaction>;
  readonly setToast: (toast: ToastNotification) => void;
}): Promise<void> {
  const txBytes = decodeBase64Bytes(params.built.unsignedTransactionBase64);
  const transaction = VersionedTransaction.deserialize(txBytes);

  const isFirstTimeTokenBuy =
    params.action === 'swap_with_memo' &&
    params.built.preflight?.outputAtaExists === false;
  if (isFirstTimeTokenBuy && params.built.preflight) {
    const setupNotice = describeFirstTimeTokenSetup({
      preflight: params.built.preflight,
      symbol: params.guard.symbol,
      mint: params.guard.mint,
    });
    params.setToast({
      code: 'FIRST_TIME_TOKEN_SETUP',
      message: setupNotice.message,
      isError: false,
    });
  }

  const signed = await params.signTransaction(transaction);
  try {
    const broadcast = await broadcastSignedSwap({
      signedTransactionBase64: encodeBase64Bytes(signed.serialize()),
    });
    const successMsg = isFirstTimeTokenBuy
      ? `Signed in wallet and broadcast via Carapace (${params.built.protocolFeeBps} bps Carapace fee). First-time token slot initialized in your wallet.`
      : `Signed in wallet and broadcast via Carapace (${params.built.protocolFeeBps} bps protocol fee).`;
    params.setToast({
      code:
        params.action === 'memo_only'
          ? 'MEMO_RECEIPT_BROADCAST'
          : 'SAFE_ROUTE_BROADCAST',
      message: successMsg,
      isError: false,
      txSignature: broadcast.signature,
      explorerUrl: broadcast.explorerUrl,
    });
  } catch (rpcError) {
    const rpcMessage =
      rpcError instanceof Error ? rpcError.message : 'RPC broadcast rejected';
    const reason =
      rpcError instanceof CarapaceApiError ? rpcError.reason : undefined;
    const technical =
      rpcError instanceof CarapaceApiError && rpcError.detail
        ? rpcError.detail
        : rpcMessage;
    const copy = describeBroadcastRejection({
      reason,
      technical,
      symbol: params.guard.symbol,
      mint: params.guard.mint,
    });
    params.setToast({
      code: copy.code,
      message: copy.message,
      isError: true,
      ...(copy.detail ? { detail: copy.detail } : {}),
    });
  }
}

interface TrackedSwapPreflight {
  readonly mint: string;
  readonly taker: string;
  readonly preflight: SafeRoutePreflight;
}

function CarapaceTerminal(): ReactElement {
  const { publicKey, disconnect, signTransaction } = useWallet();
  const { setVisible } = useWalletModal();

  const initialGuard = useMemo(() => getDefaultReplaySnapshot(), []);
  const revision = useRef(0);
  const [guard, setGuard] = useState<SolanaGuardResponse | null>(initialGuard);
  const [requestMode, setRequestMode] = useState<'live' | 'replay'>('replay');
  const [fallback, setFallback] = useState(false);
  const [queryInput, setQueryInput] = useState(DEFAULT_REPLAY_MINT);
  const [amountAtomic, setAmountAtomic] = useState(
    initialGuard.telemetry.jupiterSimulation.inputAmountAtomic,
  );
  const [cautionAck, setCautionAck] = useState(false);
  const [loading, setLoading] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [signingAction, setSigningAction] = useState<
    'swap_with_memo' | 'memo_only' | null
  >(null);
  const [swapPreflight, setSwapPreflight] =
    useState<TrackedSwapPreflight | null>(null);
  const [toast, setToast] = useState<ToastNotification | null>(null);

  function focusResult(): void {
    requestAnimationFrame(() => document.getElementById('result')?.focus());
  }

  function applyReplaySnapshot(snapshot: SolanaGuardResponse): void {
    revision.current++;
    setLoading(false);
    setExplaining(false);
    setFallback(false);
    setCautionAck(false);
    setSwapPreflight(null);
    setQueryInput(snapshot.mint);
    setAmountAtomic(snapshot.telemetry.jupiterSimulation.inputAmountAtomic);
    setGuard(snapshot);
  }

  function handleEdit(query: string, amount: string): void {
    setQueryInput(query);
    setAmountAtomic(amount);
    setCautionAck(false);
    setSwapPreflight(null);
    setToast(null);
  }

  function loadPreset(mint: string, scrollToGuard = false): void {
    const snapshot = getReplaySnapshotByMint(mint);
    if (requestMode === 'replay' && snapshot) {
      setToast(null);
      applyReplaySnapshot(snapshot);
      if (scrollToGuard) {
        document.getElementById('guard')?.scrollIntoView();
      }
      focusResult();
      return;
    }
    void runCheck(mint, false, requestMode);
  }

  function handleReplayBern(): void {
    setRequestMode('replay');
    setToast(null);
    applyReplaySnapshot(getDefaultReplaySnapshot());
    document.getElementById('guard')?.scrollIntoView();
    focusResult();
  }

  async function runCheck(
    mint: string,
    explain = false,
    modeOverride?: 'live' | 'replay',
  ): Promise<void> {
    const effectiveMode =
      modeOverride ??
      (explain && guard?.dataMode === 'RECORDED_REPLAY'
        ? 'replay'
        : requestMode);

    if (effectiveMode === 'replay' && !explain) {
      const snapshot = getReplaySnapshotByMint(mint);
      if (snapshot) {
        applyReplaySnapshot(snapshot);
        focusResult();
        return;
      }
    }

    const fetchMode =
      effectiveMode === 'replay' && !explain ? 'live' : effectiveMode;
    if (effectiveMode !== requestMode && !explain) {
      setRequestMode(fetchMode);
    }

    if (explain) {
      setExplaining(true);
      setCautionAck(false);
    } else {
      revision.current++;
      setCautionAck(false);
      setSwapPreflight(null);
      setFallback(false);
      setToast(null);
      setQueryInput(mint);
      setLoading(true);
    }
    const id = ++revision.current;
    try {
      const next = await fetchSolanaGuard({
        mint,
        inputMint: USDC_INPUT_MINT,
        amountAtomic,
        mode: fetchMode,
        explain,
      });
      if (id !== revision.current) return;
      if (next.mint !== mint) {
        throw new Error('Unexpected token returned. Please check again.');
      }
      const recorded = next.dataMode === 'RECORDED_REPLAY';
      if (
        !recorded &&
        next.telemetry.jupiterSimulation.inputAmountAtomic !== amountAtomic
      ) {
        throw new Error('Trade amount changed. Please check again.');
      }
      setGuard(next);
      setAmountAtomic(next.telemetry.jupiterSimulation.inputAmountAtomic);
      if (fetchMode === 'live') {
        setFallback(recorded);
      }
      if (!explain || guard?.verdict !== next.verdict) {
        focusResult();
      }
    } catch (error) {
      if (id !== revision.current) return;
      setToast(toErrorToast(error, { symbol: guard?.symbol, mint }));
    } finally {
      if (id === revision.current) {
        setLoading(false);
        setExplaining(false);
      }
    }
  }

  function handleModeChange(nextMode: 'live' | 'replay'): void {
    setRequestMode(nextMode);
    const targetMint = guard?.mint ?? DEFAULT_REPLAY_MINT;
    if (nextMode === 'replay') {
      applyReplaySnapshot(
        getReplaySnapshotByMint(targetMint) ?? getDefaultReplaySnapshot(),
      );
      return;
    }
    void runCheck(targetMint, false, 'live');
  }

  function handleWalletClick(): void {
    if (publicKey) {
      setSwapPreflight(null);
      void disconnect();
      return;
    }
    setVisible(true);
  }

  const handleSafeRouteAction = useCallback(
    async (action: 'swap_with_memo' | 'memo_only'): Promise<void> => {
      if (
        !guard ||
        guard.dataMode === 'RECORDED_REPLAY' ||
        explaining ||
        signingAction
      ) {
        return;
      }
      if (action === 'swap_with_memo' && !canSignSwap(guard, cautionAck)) {
        return;
      }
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

      const taker = publicKey.toBase58();
      setSigningAction(action);
      try {
        const built = await buildSafeRouteSwap(
          {
            mint: guard.mint,
            inputMint: guard.telemetry.jupiterSimulation.inputMint,
            amountAtomic: guard.telemetry.jupiterSimulation.inputAmountAtomic,
            takerPublicKey: taker,
            slippageBps: 150,
            acknowledgeCaution: action === 'memo_only' ? true : cautionAck,
            includeMemoReceipt: true,
            mode: action,
          },
          'live',
        );

        if (action === 'swap_with_memo' && built.preflight) {
          setSwapPreflight({
            mint: guard.mint,
            taker,
            preflight: built.preflight,
          });
          if (built.preflight.hasSufficientSol === false) {
            const copy = describeInsufficientSolPreflight({
              preflight: built.preflight,
              symbol: guard.symbol,
              mint: guard.mint,
            });
            setToast({
              code: copy.code,
              message: copy.message,
              isError: true,
              ...(copy.detail ? { detail: copy.detail } : {}),
            });
            return;
          }
          if (built.preflight.hasSufficientInputBalance === false) {
            const copy = describeInsufficientInputBalancePreflight({
              preflight: built.preflight,
              inputMint: built.inputMint,
              inputMintSymbol: built.inputMintSymbol,
              inputMintDecimals: built.inputMintDecimals,
            });
            setToast({
              code: copy.code,
              message: copy.message,
              isError: true,
              ...(copy.detail ? { detail: copy.detail } : {}),
            });
            return;
          }
        }

        if (!signTransaction) {
          setToast({
            code: 'WALLET_SIGN_UNSUPPORTED',
            message:
              'This wallet cannot sign in the browser. Connect Phantom or Solflare and try again.',
            isError: true,
          });
          return;
        }

        await signAndBroadcastSwap({
          action,
          guard,
          built,
          signTransaction,
          setToast,
        });
      } catch (error) {
        setToast(
          toErrorToast(error, { symbol: guard.symbol, mint: guard.mint }),
        );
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

  const locked = signingAction !== null;
  const isLiveMode =
    guard !== null &&
    (guard.dataMode === 'LIVE_ANALYST' || guard.dataMode === 'LIVE_DEMO');
  const activeSwapPreflight =
    guard !== null &&
    publicKey !== null &&
    swapPreflight !== null &&
    swapPreflight.mint === guard.mint &&
    swapPreflight.taker === publicKey.toBase58()
      ? swapPreflight.preflight
      : null;

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to content
      </a>
      <HeaderBar isLive={isLiveMode} />

      <main id="main-content" className="blueprint-frame">
        <HeroSection />
        <BernProofStrip onReplayBern={handleReplayBern} />
        <HowItWorksSection />
        <AgentSetup />

        <section
          id="guard"
          className="guard-section"
          aria-labelledby="guard-heading"
        >
          <div className="container">
            <QueryPresetBar
              query={queryInput}
              amount={amountAtomic}
              activeMint={guard?.mint ?? null}
              requestMode={requestMode}
              walletAddress={publicKey ? publicKey.toBase58() : null}
              locked={locked || explaining}
              loading={loading}
              onEdit={handleEdit}
              onModeChange={handleModeChange}
              onWalletClick={handleWalletClick}
              onExample={(mint) => loadPreset(mint)}
              onCheck={(mint) => void runCheck(mint)}
            />

            {loading ? (
              <output className="guard-loading-bar">
                Inspecting Solana RPC, DEX liquidity, and Jupiter exit routes…
              </output>
            ) : null}

            {guard ? (
              <div
                key={`${guard.auditHash}-${guard.dataMode}`}
                className="guard-result"
              >
                {fallback ? (
                  <p className="guard-fallback-note">
                    Live data unavailable. Showing the recorded replay snapshot
                    at its original trade size.
                  </p>
                ) : null}

                <VerdictBanner
                  guard={guard}
                  locked={locked || explaining}
                  onRecheck={() => {
                    setRequestMode('live');
                    void runCheck(guard.mint, false, 'live');
                  }}
                  onReset={() => {
                    handleEdit('', amountAtomic);
                    document.getElementById('token')?.focus();
                  }}
                />

                <KpiStrip guard={guard} loading={loading} />
                <Attribution />

                <div className="c-exec-grid">
                  <SniperChecksTable guard={guard} loading={loading} />
                  <div className="c-exec-side">
                    <SynthesisPanel
                      guard={guard}
                      loading={locked}
                      explaining={explaining}
                      onRequestExplain={() => void runCheck(guard.mint, true)}
                    />
                    <SafeRoutePanel
                      connected={Boolean(publicKey)}
                      guard={guard}
                      cautionAck={cautionAck}
                      onCautionAckChange={setCautionAck}
                      signingAction={signingAction}
                      swapPreflight={activeSwapPreflight}
                      onRunLiveCheck={() => {
                        setRequestMode('live');
                        void runCheck(guard.mint, false, 'live');
                      }}
                      onSignSwap={() =>
                        void handleSafeRouteAction('swap_with_memo')
                      }
                      onAnchorMemo={() =>
                        void handleSafeRouteAction('memo_only')
                      }
                    />
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      </main>

      <DiscoveryFooter />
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
