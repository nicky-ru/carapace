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
import { clusterApiUrl } from '@solana/web3.js';
import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AgentSetup } from './components/AgentSetup.js';
import { DiscoveryFooter } from './components/DiscoveryFooter.js';
import { HeaderBar } from './components/HeaderBar.js';
import { HeroSection } from './components/HeroSection.js';
import { Attribution, KpiStrip } from './components/KpiStrip.js';
import { QueryPresetBar } from './components/QueryPresetBar.js';
import {
  SafeRoutePanel,
  type SigningPhase,
  type UncertainPendingTx,
} from './components/SafeRoutePanel.js';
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
  fetchSwapStatus,
} from './lib/api-client.js';
import {
  classifyWalletActionError,
  describeBroadcastRejection,
  describeFirstTimeTokenSetup,
  describeInsufficientInputBalancePreflight,
  describeInsufficientSolPreflight,
  describePreSignSimulationFailure,
  describeSwapExecutionFailure,
  needsRentReview,
} from './lib/broadcast-copy.js';
import {
  KNOWN_TOKEN_DECIMALS,
  USDC_INPUT_MINT,
  canSignSwap,
  formatAtomicToDecimalString,
  parseDecimalToAtomicString,
} from './lib/format.js';
import {
  DEFAULT_REPLAY_MINT,
  getDefaultReplaySnapshot,
  getInitialPresets,
  getReplaySnapshotByMint,
} from './lib/replay-data.js';
import {
  type SwapConfirmationOutcome,
  outcomeFromTerminalStatus,
  submitAndConfirmSwap,
} from './lib/swap-confirmation.js';
import {
  type IntegrationTab,
  type UrlStateDefaults,
  parseUrlState,
  syncUrlState,
} from './lib/url-state.js';
import {
  type StandardWalletAdapterLike,
  resolveWalletTransactionCapability,
  signCompiledTransactionBytes,
  subscribeWalletFeatureChanges,
} from './lib/wallet-standard.js';

const PRESET_LIST = getInitialPresets();

function seedDecimalsMap(): Readonly<Record<string, number>> {
  const map: Record<string, number> = { ...KNOWN_TOKEN_DECIMALS };
  for (const preset of PRESET_LIST) {
    const snap = getReplaySnapshotByMint(preset.mint);
    if (snap && snap.telemetry.decimals >= 0) {
      map[snap.mint] = snap.telemetry.decimals;
    }
  }
  return map;
}

function getKnownSymbol(
  mint: string,
  guard: SolanaGuardResponse | null,
): string | null {
  if (guard) {
    if (guard.mint === mint && guard.symbol) return guard.symbol;
    if (
      guard.telemetry.jupiterSimulation.inputMint === mint &&
      guard.telemetry.jupiterSimulation.inputMintSymbol
    ) {
      return guard.telemetry.jupiterSimulation.inputMintSymbol;
    }
  }
  const preset = PRESET_LIST.find((p) => p.mint === mint);
  if (preset?.symbol) return preset.symbol;
  return getReplaySnapshotByMint(mint)?.symbol ?? null;
}

function validateAmountField(
  raw: string,
  side: 'buy' | 'sell',
  mint: string,
  decimalsMap: Readonly<Record<string, number>>,
): string | null {
  if (side === 'buy') {
    return parseDecimalToAtomicString(raw, 6)
      ? null
      : 'Enter a positive USDC amount (up to 6 decimals).';
  }
  if (mint === USDC_INPUT_MINT) {
    return 'Select a non-USDC token to sell into USDC.';
  }
  const decimals = decimalsMap[mint];
  if (decimals !== undefined) {
    return parseDecimalToAtomicString(raw, decimals)
      ? null
      : `Enter a positive token amount (up to ${decimals} decimals).`;
  }
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d*)?$/.test(trimmed)) {
    return 'Enter a positive token amount.';
  }
  return /[1-9]/.test(trimmed) ? null : 'Enter a positive token amount.';
}

function toFundingErrorToast(
  error: CarapaceApiError,
  context: {
    readonly symbol?: string | null | undefined;
    readonly mint?: string | null | undefined;
  },
): ToastNotification | null {
  const preflight = error.preflight;
  if (!preflight) {
    return null;
  }
  if (error.code === 'INSUFFICIENT_SOL') {
    const copy = describeInsufficientSolPreflight({
      preflight,
      symbol: context.symbol,
      mint: context.mint,
    });
    return {
      code: error.code,
      message: copy.message,
      isError: true,
      ...(copy.detail ? { detail: copy.detail } : {}),
    };
  }
  if (error.code === 'INSUFFICIENT_INPUT_BALANCE' && error.inputMint) {
    const copy = describeInsufficientInputBalancePreflight({
      preflight,
      inputMint: error.inputMint,
      inputMintSymbol: error.inputMintSymbol,
      inputMintDecimals: error.inputMintDecimals,
    });
    return {
      code: error.code,
      message: copy.message,
      isError: true,
      ...(copy.detail ? { detail: copy.detail } : {}),
    };
  }
  if (error.code === 'INSUFFICIENT_USDC_BALANCE' && error.inputMint) {
    return {
      code: error.code,
      message: error.message,
      isError: true,
      detail: `Wallet balance: ${preflight.walletInputBalanceAtomic ?? '0'} base units; required: ${preflight.requiredInputAmountAtomic} base units for ${error.inputMint}.`,
    };
  }
  if (error.code === 'INPUT_ACCOUNT_FROZEN' && preflight.inputAtaAddress) {
    return {
      code: error.code,
      message: error.message,
      isError: true,
      detail: `Frozen input token account: ${preflight.inputAtaAddress}`,
    };
  }
  return null;
}

function toErrorToast(
  error: unknown,
  context: {
    readonly symbol?: string | null | undefined;
    readonly mint?: string | null | undefined;
  },
): ToastNotification {
  if (error instanceof CarapaceApiError) {
    const fundingToast = toFundingErrorToast(error, context);
    if (fundingToast) {
      return fundingToast;
    }
    if (error.code === 'PRE_SIGN_SIMULATION_FAILED') {
      const copy = describePreSignSimulationFailure({
        message: error.message,
        reason: error.reason,
        detail: error.detail,
        retryable: error.retryable,
        symbol: context.symbol,
        mint: context.mint,
        transactionVersion: error.transactionVersion,
      });
      return {
        code: copy.code,
        message: copy.message,
        isError: true,
        ...(copy.detail ? { detail: copy.detail } : {}),
      };
    }
  }
  const err = classifyWalletActionError(error, context);
  return {
    code: err.code,
    message: err.message,
    isError: true,
    ...(err.detail ? { detail: err.detail } : {}),
  };
}

function buildOutcomeToast(params: {
  readonly outcome: SwapConfirmationOutcome;
  readonly action: 'swap_with_memo' | 'memo_only';
  readonly protocolFeeBps: number | null;
  readonly isFirstTimeTokenBuy: boolean;
  readonly symbol: string | null;
  readonly mint: string;
}): ToastNotification {
  const { outcome } = params;
  if (outcome.status === 'confirmed') {
    const versionTag =
      outcome.transactionVersion !== null
        ? ` (v${outcome.transactionVersion})`
        : '';
    const feeSuffix =
      params.protocolFeeBps !== null
        ? `, ${params.protocolFeeBps} bps protocol fee`
        : '';
    const setupSuffix = params.isFirstTimeTokenBuy
      ? ' First-time token slot initialized in your wallet.'
      : '';
    return {
      code:
        params.action === 'memo_only'
          ? 'MEMO_RECEIPT_CONFIRMED'
          : 'SAFE_ROUTE_CONFIRMED',
      message: `Swap ${outcome.confirmationStatus} on Solana${versionTag}${feeSuffix}.${setupSuffix}`,
      isError: false,
      txSignature: outcome.signature,
      explorerUrl: outcome.explorerUrl,
    };
  }
  if (outcome.status === 'expired')
    return {
      code: 'TRANSACTION_EXPIRED',
      message:
        'Transaction expired without landing. No funds were spent. Rebuild to request a fresh signature.',
      isError: true,
    };
  if (outcome.status === 'failed') {
    const copy = describeSwapExecutionFailure({
      reason: outcome.reason,
      err: outcome.err,
      symbol: params.symbol,
      mint: params.mint,
    });
    return {
      code: copy.code,
      message: `${copy.message} Network fees may still apply.`,
      isError: true,
      txSignature: outcome.signature,
      explorerUrl: outcome.explorerUrl,
      ...(copy.detail ? { detail: copy.detail } : {}),
    };
  }
  if (outcome.status === 'rejected') {
    const copy = describeBroadcastRejection({
      reason: outcome.reason,
      technical: outcome.technical,
      symbol: params.symbol,
      mint: params.mint,
    });
    return {
      code: copy.code,
      message: copy.message,
      isError: true,
      ...(copy.detail ? { detail: copy.detail } : {}),
    };
  }
  return {
    code: 'BROADCAST_CONFIRMATION_PENDING',
    message: outcome.message,
    isError: false,
    txSignature: outcome.signature,
    explorerUrl: outcome.explorerUrl,
  };
}

function describePreflightIssue(params: {
  readonly built: Awaited<ReturnType<typeof buildSafeRouteSwap>>;
  readonly symbol: string | null;
  readonly mint: string;
}): ToastNotification | null {
  const preflight = params.built.preflight;
  if (!preflight) return null;
  if (preflight.hasSufficientSol === false) {
    const copy = describeInsufficientSolPreflight({
      preflight,
      symbol: params.symbol,
      mint: params.mint,
    });
    return {
      code: copy.code,
      message: copy.message,
      isError: true,
      ...(copy.detail ? { detail: copy.detail } : {}),
    };
  }
  if (preflight.hasSufficientInputBalance === false) {
    const copy = describeInsufficientInputBalancePreflight({
      preflight,
      inputMint: params.built.inputMint,
      inputMintSymbol: params.built.inputMintSymbol,
      inputMintDecimals: params.built.inputMintDecimals,
    });
    return {
      code: copy.code,
      message: copy.message,
      isError: true,
      ...(copy.detail ? { detail: copy.detail } : {}),
    };
  }
  return null;
}

function resolveEffectiveGuardMode(params: {
  readonly isSellFresh: boolean;
  readonly explain: boolean;
  readonly modeOverride: 'live' | 'replay' | undefined;
  readonly guardDataMode: SolanaGuardResponse['dataMode'] | null;
  readonly requestMode: 'live' | 'replay';
}): 'live' | 'replay' {
  if (params.isSellFresh) return 'live';
  if (params.modeOverride) return params.modeOverride;
  if (params.explain && params.guardDataMode === 'RECORDED_REPLAY') {
    return 'replay';
  }
  return params.requestMode;
}

function assertGuardResponseMatches(
  next: SolanaGuardResponse,
  expectedMint: string,
  expectedAmountAtomic: string,
): boolean {
  if (next.mint !== expectedMint) {
    throw new Error('Unexpected token returned. Please check again.');
  }
  const recorded = next.dataMode === 'RECORDED_REPLAY';
  if (
    !recorded &&
    next.telemetry.jupiterSimulation.inputAmountAtomic !== expectedAmountAtomic
  ) {
    throw new Error('Trade amount changed. Please check again.');
  }
  return recorded;
}

function findMatchingPendingTx(
  uncertainTx: UncertainPendingTx | null,
  guard: SolanaGuardResponse,
  action: 'swap_with_memo' | 'memo_only',
): UncertainPendingTx | null {
  if (!uncertainTx) return null;
  const sim = guard.telemetry.jupiterSimulation;
  return uncertainTx.mint === guard.mint &&
    uncertainTx.inputMint === sim.inputMint &&
    uncertainTx.amountAtomic === sim.inputAmountAtomic &&
    uncertainTx.action === action
    ? uncertainTx
    : null;
}

interface TrackedSwapPreflight {
  readonly guard: SolanaGuardResponse;
  readonly reviewPending: boolean;
  readonly mint: string;
  readonly inputMint: string;
  readonly taker: string;
  readonly preflight: SafeRoutePreflight;
}

function applyFundingPreflight(
  action: 'swap_with_memo' | 'memo_only',
  error: CarapaceApiError,
  target: {
    readonly guard: SolanaGuardResponse;
    readonly mint: string;
    readonly inputMint: string;
    readonly taker: string;
  },
  setSwapPreflight: (value: TrackedSwapPreflight) => void,
): void {
  if (action !== 'swap_with_memo' || !error.preflight) {
    return;
  }
  setSwapPreflight({
    ...target,
    reviewPending: false,
    preflight: error.preflight,
  });
}

function readInitialAppState(defaultGuard: SolanaGuardResponse): {
  readonly defaults: UrlStateDefaults;
  readonly guard: SolanaGuardResponse;
  readonly mint: string;
  readonly mode: 'live' | 'replay';
  readonly side: 'buy' | 'sell';
  readonly amount: string;
  readonly tab: IntegrationTab;
  readonly needsInitialLiveCheck: boolean;
} {
  const defaultAmount = formatAtomicToDecimalString(
    defaultGuard.telemetry.jupiterSimulation.inputAmountAtomic,
    6,
  );
  const defaults: UrlStateDefaults = {
    mint: DEFAULT_REPLAY_MINT,
    mode: 'replay',
    side: 'buy',
    amount: defaultAmount,
    tab: 'mcp',
  };
  const parsed =
    typeof window !== 'undefined' ? parseUrlState(window.location.search) : {};
  const mint = parsed.mint ?? defaults.mint;
  const side = parsed.side ?? defaults.side;
  const mode = side === 'sell' ? 'live' : (parsed.mode ?? defaults.mode);
  const amount = parsed.amount ?? (side === 'sell' ? '1' : defaults.amount);
  const tab = parsed.tab ?? defaults.tab;
  const replaySnapshot = getReplaySnapshotByMint(mint);
  const guard =
    mode === 'replay' && side === 'buy' && replaySnapshot
      ? replaySnapshot
      : defaultGuard;
  const needsInitialLiveCheck =
    mode === 'live' || side === 'sell' || !replaySnapshot;

  return {
    defaults,
    guard,
    mint,
    mode,
    side,
    amount,
    tab,
    needsInitialLiveCheck,
  };
}

function CarapaceTerminal(): ReactElement {
  const { publicKey, connect, disconnect, signTransaction, wallet } =
    useWallet();
  const { setVisible } = useWalletModal();

  const initialState = useMemo(
    () => readInitialAppState(getDefaultReplaySnapshot()),
    [],
  );
  const revision = useRef(0);
  const didInitialFetchRef = useRef(false);
  const [guard, setGuard] = useState<SolanaGuardResponse | null>(
    initialState.guard,
  );
  const [selectedMint, setSelectedMint] = useState(initialState.mint);
  const [requestMode, setRequestMode] = useState<'live' | 'replay'>(
    initialState.mode,
  );
  const [tradeSide, setTradeSide] = useState<'buy' | 'sell'>(initialState.side);
  const [integrationTab, setIntegrationTab] = useState<IntegrationTab>(
    initialState.tab,
  );
  const [fallback, setFallback] = useState(false);
  const [queryInput, setQueryInput] = useState(initialState.mint);
  const [amountInput, setAmountInput] = useState(initialState.amount);
  const [amountTouched, setAmountTouched] = useState(false);
  const [amountSubmitError, setAmountSubmitError] = useState<string | null>(
    null,
  );
  const [decimalsByMint, setDecimalsByMint] =
    useState<Readonly<Record<string, number>>>(seedDecimalsMap);
  const [lastBoughtByMint, setLastBoughtByMint] = useState<
    Readonly<Record<string, string>>
  >({});
  const [cautionAck, setCautionAck] = useState(false);
  const [loading, setLoading] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [signingAction, setSigningAction] = useState<
    'swap_with_memo' | 'memo_only' | null
  >(null);
  const [signingPhase, setSigningPhase] = useState<SigningPhase>(null);
  const [swapPreflight, setSwapPreflight] =
    useState<TrackedSwapPreflight | null>(null);
  const [expiredTx, setExpiredTx] = useState<UncertainPendingTx | null>(null);
  const [uncertainTx, setUncertainTx] = useState<UncertainPendingTx | null>(
    null,
  );
  const [toast, setToast] = useState<ToastNotification | null>(null);
  const [walletFeatureRev, setWalletFeatureRev] = useState(0);

  const adapterLike = wallet?.adapter as StandardWalletAdapterLike | undefined;

  useEffect(() => {
    return subscribeWalletFeatureChanges(adapterLike, () => {
      setWalletFeatureRev((prev) => prev + 1);
    });
  }, [adapterLike]);

  const walletCapability = useMemo(() => {
    void walletFeatureRev;
    return resolveWalletTransactionCapability(
      adapterLike,
      publicKey?.toBase58(),
    );
  }, [adapterLike, publicKey, walletFeatureRev]);

  const activeTokenMint = selectedMint;
  const amountUnit =
    tradeSide === 'buy'
      ? 'USDC'
      : (getKnownSymbol(activeTokenMint, guard) ?? 'TOKEN');
  const computedAmountError = amountTouched
    ? validateAmountField(
        amountInput,
        tradeSide,
        activeTokenMint,
        decimalsByMint,
      )
    : null;
  const amountError = amountSubmitError ?? computedAmountError;

  function focusResult(): void {
    requestAnimationFrame(() => document.getElementById('result')?.focus());
  }

  function recordDecimalsFromGuard(response: SolanaGuardResponse): void {
    const sim = response.telemetry.jupiterSimulation;
    setDecimalsByMint((prev) => {
      const next: Record<string, number> = { ...prev };
      let changed = false;
      if (
        response.telemetry.decimals >= 0 &&
        next[response.mint] !== response.telemetry.decimals
      ) {
        next[response.mint] = response.telemetry.decimals;
        changed = true;
      }
      if (
        sim.inputMintDecimals !== null &&
        sim.inputMintDecimals >= 0 &&
        next[sim.inputMint] !== sim.inputMintDecimals
      ) {
        next[sim.inputMint] = sim.inputMintDecimals;
        changed = true;
      }
      return changed ? next : prev;
    });
  }

  function applyReplaySnapshot(snapshot: SolanaGuardResponse): void {
    revision.current++;
    setLoading(false);
    setExplaining(false);
    setFallback(false);
    setCautionAck(false);
    setSwapPreflight(null);
    setAmountTouched(false);
    setAmountSubmitError(null);
    setSelectedMint(snapshot.mint);
    setQueryInput(snapshot.mint);
    setAmountInput(
      formatAtomicToDecimalString(
        snapshot.telemetry.jupiterSimulation.inputAmountAtomic,
        6,
      ),
    );
    setTradeSide('buy');
    recordDecimalsFromGuard(snapshot);
    setGuard(snapshot);
  }

  function handleQueryChange(query: string): void {
    setQueryInput(query);
    setCautionAck(false);
    setSwapPreflight(null);
    setAmountSubmitError(null);
    setToast(null);
  }

  function handleAmountChange(rawAmount: string): void {
    setAmountInput(rawAmount);
    setAmountSubmitError(null);
    setCautionAck(false);
    setSwapPreflight(null);
    setToast(null);
  }

  function handleTradeSideChange(nextSide: 'buy' | 'sell'): void {
    if (nextSide === tradeSide) return;
    setTradeSide(nextSide);
    setAmountTouched(false);
    setAmountSubmitError(null);
    setCautionAck(false);
    setSwapPreflight(null);
    setToast(null);
    if (nextSide === 'sell') {
      setRequestMode('live');
      const boughtAtomic = lastBoughtByMint[activeTokenMint];
      const decimals = decimalsByMint[activeTokenMint];
      if (boughtAtomic && decimals !== undefined) {
        setAmountInput(formatAtomicToDecimalString(boughtAtomic, decimals));
      } else {
        setAmountInput('1');
      }
      return;
    }
    setAmountInput('100');
  }

  function loadPreset(mint: string): void {
    const snapshot = getReplaySnapshotByMint(mint);
    if (tradeSide === 'buy' && requestMode === 'replay' && snapshot) {
      setToast(null);
      applyReplaySnapshot(snapshot);
      focusResult();
      return;
    }
    void runCheck(mint, false, requestMode);
  }

  async function resolveSellDecimals(mint: string): Promise<number | null> {
    const cached = decimalsByMint[mint];
    if (cached !== undefined) {
      return cached;
    }
    const probe = await fetchSolanaGuard({
      mint,
      inputMint: USDC_INPUT_MINT,
      amountAtomic: '1000000',
      mode: 'live',
      explain: false,
    });
    recordDecimalsFromGuard(probe);
    return probe.telemetry.decimals >= 0 ? probe.telemetry.decimals : null;
  }

  async function resolveGuardQuery(params: {
    readonly mint: string;
    readonly explain: boolean;
    readonly isSellFresh: boolean;
    readonly activeAmountRaw: string;
  }): Promise<
    | {
        readonly ok: true;
        readonly requestMint: string;
        readonly requestInputMint: string;
        readonly requestAmountAtomic: string;
      }
    | { readonly ok: false; readonly error: string }
  > {
    if (params.explain && guard) {
      return {
        ok: true,
        requestMint: guard.mint,
        requestInputMint: guard.telemetry.jupiterSimulation.inputMint,
        requestAmountAtomic:
          guard.telemetry.jupiterSimulation.inputAmountAtomic,
      };
    }
    if (params.isSellFresh) {
      const decimals = await resolveSellDecimals(params.mint);
      if (decimals === null) {
        return {
          ok: false,
          error:
            'Could not determine decimals for this mint. Check the mint address and retry.',
        };
      }
      const parsedAtomic = parseDecimalToAtomicString(
        params.activeAmountRaw,
        decimals,
      );
      if (!parsedAtomic) {
        return {
          ok: false,
          error: `Enter a positive token amount (up to ${decimals} decimals).`,
        };
      }
      return {
        ok: true,
        requestMint: USDC_INPUT_MINT,
        requestInputMint: params.mint,
        requestAmountAtomic: parsedAtomic,
      };
    }
    const parsedAtomic = parseDecimalToAtomicString(params.activeAmountRaw, 6);
    if (!parsedAtomic) {
      return {
        ok: false,
        error: 'Enter a positive USDC amount (up to 6 decimals).',
      };
    }
    return {
      ok: true,
      requestMint: params.mint,
      requestInputMint: USDC_INPUT_MINT,
      requestAmountAtomic: parsedAtomic,
    };
  }

  function beginGuardCheck(
    mint: string,
    explain: boolean,
    isSellFresh: boolean,
  ): boolean {
    if (explain && guard) {
      setExplaining(true);
      setCautionAck(false);
      return true;
    }
    setAmountTouched(true);
    setAmountSubmitError(null);
    if (isSellFresh && mint === USDC_INPUT_MINT) {
      setAmountSubmitError('Select a non-USDC token to sell into USDC.');
      return false;
    }
    revision.current++;
    setCautionAck(false);
    setSwapPreflight(null);
    setFallback(false);
    setToast(null);
    setSelectedMint(mint);
    setQueryInput(mint);
    setLoading(true);
    return true;
  }

  async function fetchAndApplyGuard(params: {
    readonly id: number;
    readonly mint: string;
    readonly explain: boolean;
    readonly isSellFresh: boolean;
    readonly activeAmountRaw: string;
    readonly fetchMode: 'live' | 'replay';
  }): Promise<void> {
    const query = await resolveGuardQuery({
      mint: params.mint,
      explain: params.explain,
      isSellFresh: params.isSellFresh,
      activeAmountRaw: params.activeAmountRaw,
    });
    if (params.id !== revision.current) return;
    if (!query.ok) {
      setAmountSubmitError(query.error);
      return;
    }
    const next = await fetchSolanaGuard({
      mint: query.requestMint,
      inputMint: query.requestInputMint,
      amountAtomic: query.requestAmountAtomic,
      mode: params.fetchMode,
      explain: params.explain,
    });
    if (params.id !== revision.current) return;
    const recorded = assertGuardResponseMatches(
      next,
      query.requestMint,
      query.requestAmountAtomic,
    );
    recordDecimalsFromGuard(next);
    setGuard(next);
    if (params.fetchMode === 'live') setFallback(recorded);
    if (!params.explain || guard?.verdict !== next.verdict) focusResult();
  }

  async function runCheck(
    mint: string,
    explain = false,
    modeOverride?: 'live' | 'replay',
    amountOverride?: string,
  ): Promise<void> {
    const activeAmountRaw = amountOverride ?? amountInput;
    const isSellFresh = !explain && tradeSide === 'sell';
    const effectiveMode = resolveEffectiveGuardMode({
      isSellFresh,
      explain,
      modeOverride,
      guardDataMode: guard?.dataMode ?? null,
      requestMode,
    });

    if (!isSellFresh && effectiveMode === 'replay' && !explain) {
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

    if (!beginGuardCheck(mint, explain, isSellFresh)) {
      return;
    }

    const id = ++revision.current;
    try {
      await fetchAndApplyGuard({
        id,
        mint,
        explain,
        isSellFresh,
        activeAmountRaw,
        fetchMode,
      });
    } catch (error) {
      if (id === revision.current) {
        setToast(
          toErrorToast(error, {
            symbol: getKnownSymbol(mint, guard),
            mint,
          }),
        );
      }
    } finally {
      if (id === revision.current) {
        setLoading(false);
        setExplaining(false);
      }
    }
  }

  function handleModeChange(nextMode: 'live' | 'replay'): void {
    setRequestMode(nextMode);
    if (nextMode === 'replay') {
      setTradeSide('buy');
      applyReplaySnapshot(
        getReplaySnapshotByMint(activeTokenMint) ?? getDefaultReplaySnapshot(),
      );
      return;
    }
    void runCheck(activeTokenMint, false, 'live');
  }

  const requestWalletConnection = useCallback(() => {
    setToast(null);
    if (!wallet) {
      setVisible(true);
      return;
    }
    // WalletProvider reports connection failures through onError.
    void connect().catch(() => {});
  }, [wallet, connect, setVisible]);

  function handleWalletClick(): void {
    if (publicKey) {
      setSwapPreflight(null);
      void disconnect();
      return;
    }
    requestWalletConnection();
  }

  const applyConfirmationOutcome = useCallback(
    (params: {
      readonly outcome: SwapConfirmationOutcome;
      readonly lastValidBlockHeight: number;
      readonly action: 'swap_with_memo' | 'memo_only';
      readonly protocolFeeBps: number | null;
      readonly isFirstTimeTokenBuy: boolean;
      readonly symbol: string | null;
      readonly mint: string;
      readonly side: 'buy' | 'sell';
      readonly outAmountAtomic: string | null;
      readonly inputMint: string;
      readonly amountAtomic: string;
    }): void => {
      const transaction = {
        signature: params.outcome.signature,
        explorerUrl: params.outcome.explorerUrl,
        mint: params.mint,
        inputMint: params.inputMint,
        amountAtomic: params.amountAtomic,
        action: params.action,
        lastValidBlockHeight: params.lastValidBlockHeight,
      };
      setUncertainTx(
        params.outcome.status === 'uncertain' ? transaction : null,
      );
      setExpiredTx(params.outcome.status === 'expired' ? transaction : null);
      if (
        params.outcome.status === 'confirmed' &&
        params.action === 'swap_with_memo' &&
        params.side === 'buy' &&
        params.outAmountAtomic &&
        params.outAmountAtomic !== '0'
      ) {
        setLastBoughtByMint((prev) => ({
          ...prev,
          [params.mint]: params.outAmountAtomic as string,
        }));
      }
      setToast(
        buildOutcomeToast({
          outcome: params.outcome,
          action: params.action,
          protocolFeeBps: params.protocolFeeBps,
          isFirstTimeTokenBuy: params.isFirstTimeTokenBuy,
          symbol: params.symbol,
          mint: params.mint,
        }),
      );
    },
    [],
  );

  const resolvePendingTxStatus = useCallback(
    async (
      pending: UncertainPendingTx,
      symbol: string | null,
    ): Promise<void> => {
      setSigningPhase('checking');
      const status = await fetchSwapStatus(
        pending.signature,
        pending.lastValidBlockHeight,
      );
      if (status.signature !== pending.signature)
        throw new Error('Signature verification unavailable');
      const terminal = outcomeFromTerminalStatus(status);
      if (terminal) {
        applyConfirmationOutcome({
          outcome: terminal,
          lastValidBlockHeight: pending.lastValidBlockHeight,
          action: pending.action,
          protocolFeeBps: null,
          isFirstTimeTokenBuy: false,
          symbol,
          mint: pending.mint,
          side:
            pending.mint === USDC_INPUT_MINT &&
            pending.inputMint !== USDC_INPUT_MINT
              ? 'sell'
              : 'buy',
          outAmountAtomic: null,
          inputMint: pending.inputMint,
          amountAtomic: pending.amountAtomic,
        });
        return;
      }
      setToast({
        code: 'BROADCAST_CONFIRMATION_PENDING',
        message:
          status.state === 'not_found'
            ? 'Submission unverified. Check again before retrying.'
            : 'Transaction is still pending confirmation on Solana. Wait a moment and check again before retrying.',
        isError: false,
        txSignature: status.signature,
        explorerUrl: status.explorerUrl,
      });
    },
    [applyConfirmationOutcome],
  );

  const handleCheckPending = useCallback(async (): Promise<void> => {
    if (!uncertainTx || signingAction) return;
    setSigningAction(uncertainTx.action);
    try {
      await resolvePendingTxStatus(uncertainTx, guard?.symbol ?? null);
    } catch (error) {
      setToast(
        toErrorToast(error, { symbol: guard?.symbol, mint: uncertainTx.mint }),
      );
    } finally {
      setSigningPhase(null);
      setSigningAction(null);
    }
  }, [guard, resolvePendingTxStatus, signingAction, uncertainTx]);

  const maybeNotifyFirstTimeSetup = useCallback(
    (
      action: 'swap_with_memo' | 'memo_only',
      built: Awaited<ReturnType<typeof buildSafeRouteSwap>>,
      targetGuard: SolanaGuardResponse,
    ): boolean => {
      const isFirstTimeTokenBuy =
        action === 'swap_with_memo' &&
        built.preflight?.outputAtaExists === false;
      if (isFirstTimeTokenBuy && built.preflight) {
        const setupNotice = describeFirstTimeTokenSetup({
          preflight: built.preflight,
          symbol: targetGuard.symbol,
          mint: targetGuard.mint,
        });
        setToast({
          code: 'FIRST_TIME_TOKEN_SETUP',
          message: setupNotice.message,
          isError: false,
        });
      }
      return isFirstTimeTokenBuy;
    },
    [],
  );

  const quote = guard?.telemetry.jupiterSimulation;
  const quotedSide = quote?.inputMint === USDC_INPUT_MINT ? 'buy' : 'sell';
  const quoteChanged =
    tradeSide !== quotedSide ||
    (quotedSide === 'buy' &&
      parseDecimalToAtomicString(amountInput, 6) !== quote?.inputAmountAtomic);
  const locked = signingAction !== null;
  const activeSwapPreflight =
    guard !== null &&
    publicKey !== null &&
    swapPreflight !== null &&
    !quoteChanged &&
    swapPreflight.guard === guard &&
    swapPreflight.mint === guard.mint &&
    swapPreflight.inputMint === guard.telemetry.jupiterSimulation.inputMint &&
    swapPreflight.taker === publicKey.toBase58()
      ? swapPreflight.preflight
      : null;

  const reviewedAccounts = swapPreflight?.reviewPending
    ? activeSwapPreflight?.intermediateAtasCreated
    : undefined;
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
        requestWalletConnection();
        return;
      }

      const taker = publicKey.toBase58();
      const simInputMint = guard.telemetry.jupiterSimulation.inputMint;
      const simAmountAtomic =
        guard.telemetry.jupiterSimulation.inputAmountAtomic;
      const currentSide: 'buy' | 'sell' =
        guard.mint === USDC_INPUT_MINT && simInputMint !== USDC_INPUT_MINT
          ? 'sell'
          : 'buy';

      setSigningAction(action);
      try {
        if (uncertainTx) {
          await resolvePendingTxStatus(uncertainTx, guard.symbol);
          return;
        }

        const freshCapability = resolveWalletTransactionCapability(
          adapterLike,
          taker,
        );
        setSigningPhase('building');
        const built = await buildSafeRouteSwap(
          {
            mint: guard.mint,
            inputMint: simInputMint,
            amountAtomic: simAmountAtomic,
            takerPublicKey: taker,
            slippageBps: 150,
            acknowledgeCaution: action === 'memo_only' ? true : cautionAck,
            includeMemoReceipt: true,
            mode: action,
            transactionVersion: freshCapability.transactionVersion,
          },
          'live',
        );

        if (action === 'swap_with_memo' && built.preflight) {
          const reviewPending = needsRentReview(
            built.preflight.intermediateAtasCreated,
            reviewedAccounts,
          );
          setSwapPreflight({
            guard,
            reviewPending,
            mint: guard.mint,
            inputMint: simInputMint,
            taker,
            preflight: built.preflight,
          });
          const preflightIssue = describePreflightIssue({
            built,
            symbol: guard.symbol,
            mint: guard.mint,
          });
          if (preflightIssue) {
            setToast(preflightIssue);
            return;
          }
          if (reviewPending) return;
        }

        if (!freshCapability.canSign) {
          setToast({
            code: 'WALLET_SIGN_UNSUPPORTED',
            message:
              'This wallet cannot sign in the browser. Connect Phantom or Solflare and try again.',
            isError: true,
          });
          return;
        }

        const isFirstTimeTokenBuy = maybeNotifyFirstTimeSetup(
          action,
          built,
          guard,
        );
        setSigningPhase('signing');
        const signed = await signCompiledTransactionBytes({
          adapter: adapterLike,
          publicKeyBase58: taker,
          transactionVersion: built.transactionVersion,
          unsignedTransactionBase64: built.unsignedTransactionBase64,
          legacySignTransaction: signTransaction,
        });

        setSigningPhase('confirming');
        const outcome = await submitAndConfirmSwap({
          signedTransactionBase64: signed.signedBase64,
          expectedSignature: signed.signature,
          lastValidBlockHeight: built.lastValidBlockHeight,
          broadcastFn: broadcastSignedSwap,
          statusFn: fetchSwapStatus,
        });
        applyConfirmationOutcome({
          outcome,
          lastValidBlockHeight: built.lastValidBlockHeight,
          action,
          protocolFeeBps: built.protocolFeeBps,
          isFirstTimeTokenBuy,
          symbol: guard.symbol,
          mint: guard.mint,
          side: currentSide,
          outAmountAtomic: built.simulationSummary.outAmountAtomic,
          inputMint: simInputMint,
          amountAtomic: simAmountAtomic,
        });
      } catch (error) {
        if (error instanceof CarapaceApiError) {
          applyFundingPreflight(
            action,
            error,
            { guard, mint: guard.mint, inputMint: simInputMint, taker },
            setSwapPreflight,
          );
        }
        setToast(
          toErrorToast(error, { symbol: guard.symbol, mint: guard.mint }),
        );
      } finally {
        setSigningPhase(null);
        setSigningAction(null);
      }
    },
    [
      adapterLike,
      applyConfirmationOutcome,
      cautionAck,
      guard,
      explaining,
      reviewedAccounts,
      maybeNotifyFirstTimeSetup,
      signingAction,
      publicKey,
      resolvePendingTxStatus,
      requestWalletConnection,
      signTransaction,
      uncertainTx,
    ],
  );

  const runCheckRef = useRef(runCheck);
  runCheckRef.current = runCheck;

  useEffect(() => {
    syncUrlState(
      {
        mint: selectedMint,
        mode: requestMode,
        side: tradeSide,
        amount: amountInput,
        tab: integrationTab,
      },
      initialState.defaults,
    );
  }, [
    amountInput,
    initialState.defaults,
    integrationTab,
    requestMode,
    selectedMint,
    tradeSide,
  ]);

  useEffect(() => {
    if (didInitialFetchRef.current || !initialState.needsInitialLiveCheck) {
      return;
    }
    didInitialFetchRef.current = true;
    void runCheckRef.current(
      initialState.mint,
      false,
      initialState.mode,
      initialState.amount,
    );
  }, [initialState]);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to content
      </a>
      <HeaderBar />

      <main id="main-content">
        <HeroSection />

        <section
          id="guard"
          className="guard-section"
          aria-labelledby="guard-heading"
        >
          <div className="container">
            <QueryPresetBar
              query={queryInput}
              tradeSide={tradeSide}
              amountInput={amountInput}
              amountUnit={amountUnit}
              amountError={amountError}
              activeMint={activeTokenMint}
              requestMode={requestMode}
              walletAddress={publicKey ? publicKey.toBase58() : null}
              locked={locked || explaining}
              loading={loading}
              onQueryChange={handleQueryChange}
              onTradeSideChange={handleTradeSideChange}
              onAmountChange={handleAmountChange}
              onAmountBlur={() => setAmountTouched(true)}
              onQuickAmountSelect={(displayValue) => {
                setAmountInput(displayValue);
                setAmountTouched(false);
                setAmountSubmitError(null);
                setCautionAck(false);
                setSwapPreflight(null);
                setToast(null);
              }}
              onModeChange={handleModeChange}
              onWalletClick={handleWalletClick}
              onExample={(mint) => loadPreset(mint)}
              onCheck={(mint) => void runCheck(mint)}
            />

            {loading ? (
              <output className="visually-hidden">
                Checking Solana RPC, pool liquidity, and Jupiter exit routes.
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
                  loading={loading}
                  onRecheck={() => {
                    setRequestMode('live');
                    void runCheck(activeTokenMint, false, 'live');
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
                      onRequestExplain={() =>
                        void runCheck(activeTokenMint, true)
                      }
                    />
                    <SafeRoutePanel
                      connected={Boolean(publicKey)}
                      walletCapability={walletCapability}
                      tradeSide={quotedSide}
                      quoteChanged={quoteChanged}
                      guard={guard}
                      cautionAck={cautionAck}
                      onCautionAckChange={setCautionAck}
                      signingAction={signingAction}
                      signingPhase={signingPhase}
                      reviewPending={Boolean(
                        !signingAction &&
                          activeSwapPreflight &&
                          swapPreflight?.reviewPending,
                      )}
                      swapPreflight={activeSwapPreflight}
                      uncertainTx={uncertainTx}
                      rebuildAction={
                        expiredTx &&
                        findMatchingPendingTx(
                          expiredTx,
                          guard,
                          expiredTx.action,
                        )?.action
                      }
                      onRunLiveCheck={() => {
                        setRequestMode('live');
                        void runCheck(activeTokenMint, false, 'live');
                      }}
                      onSignSwap={() =>
                        void handleSafeRouteAction('swap_with_memo')
                      }
                      onAnchorMemo={() =>
                        void handleSafeRouteAction('memo_only')
                      }
                      onCheckPending={() => void handleCheckPending()}
                    />
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        <AgentSetup
          activeTab={integrationTab}
          onTabChange={setIntegrationTab}
        />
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
      <WalletProvider autoConnect wallets={wallets} onError={handleWalletError}>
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
