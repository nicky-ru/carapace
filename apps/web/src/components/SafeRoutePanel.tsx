import type {
  SafeRoutePreflight,
  SolanaGuardResponse,
} from '@carapace/schemas';
import type { ReactElement } from 'react';
import { describeFirstTimeTokenSetup } from '../lib/broadcast-copy.js';
import {
  SAFE_ROUTE_FEE_COPY,
  SAFE_ROUTE_FEE_TOOLTIP,
  USDC_INPUT_MINT,
  canSignSwap,
  formatAtomicToDecimalString,
  getVerdictUiConfig,
  truncateAuditHash,
} from '../lib/format.js';
import { useCopyFeedback } from '../lib/use-copy-feedback.js';
import type { WalletTransactionCapability } from '../lib/wallet-standard.js';
import { CheckIcon, CopyIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { SurfacePanel } from './ui/SurfacePanel.js';
import { Toggletip } from './ui/Toggletip.js';

export type SigningPhase =
  | 'building'
  | 'signing'
  | 'confirming'
  | 'checking'
  | null;

export interface UncertainPendingTx {
  readonly lastValidBlockHeight: number;
  readonly signature: string;
  readonly explorerUrl: string;
  readonly mint: string;
  readonly inputMint: string;
  readonly amountAtomic: string;
  readonly action: 'swap_with_memo' | 'memo_only';
}

interface SafeRoutePanelProps {
  readonly quoteChanged: boolean;
  readonly connected: boolean;
  readonly walletCapability: WalletTransactionCapability;
  readonly tradeSide: 'buy' | 'sell';
  readonly guard: SolanaGuardResponse;
  readonly cautionAck: boolean;
  readonly onCautionAckChange: (checked: boolean) => void;
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly signingPhase: SigningPhase;
  readonly reviewPending?: boolean;
  readonly swapPreflight?: SafeRoutePreflight | null | undefined;
  readonly rebuildAction?: UncertainPendingTx['action'] | null | undefined;
  readonly uncertainTx?: UncertainPendingTx | null | undefined;
  readonly onRunLiveCheck: () => void;
  readonly onSignSwap: () => void;
  readonly onAnchorMemo: () => void;
  readonly onCheckPending: () => void;
}

function getSwapPhaseLabel(phase: SigningPhase): string {
  switch (phase) {
    case 'building':
      return 'Building and simulating…';
    case 'signing':
      return 'Sign in wallet…';
    case 'confirming':
      return 'Confirming on Solana…';
    case 'checking':
      return 'Checking signature…';
    default:
      return 'Building swap…';
  }
}

function resolveSwapButtonLabel(params: {
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly signingPhase: SigningPhase;
  readonly swapBlocked: boolean;
  readonly verdict: string;
  readonly needsAck: boolean;
  readonly cautionAck: boolean;
  readonly connected: boolean;
  readonly tradeSide: 'buy' | 'sell';
}): string {
  if (params.signingAction === 'swap_with_memo') {
    return getSwapPhaseLabel(params.signingPhase);
  }
  if (params.swapBlocked) return `Swap blocked (${params.verdict})`;
  if (params.needsAck && !params.cautionAck) {
    return 'Acknowledge caution to sign';
  }
  if (!params.connected) return 'Connect Solana wallet';
  return params.tradeSide === 'sell'
    ? 'Sign safe-route sell'
    : 'Sign safe-route swap';
}

export function SafeRoutePanel({
  quoteChanged,
  connected,
  walletCapability,
  tradeSide,
  guard,
  cautionAck,
  onCautionAckChange,
  signingAction,
  signingPhase,
  reviewPending,
  swapPreflight,
  uncertainTx,
  rebuildAction,
  onRunLiveCheck,
  onSignSwap,
  onAnchorMemo,
  onCheckPending,
}: SafeRoutePanelProps): ReactElement {
  const config = getVerdictUiConfig(guard.verdict);
  const replay = guard.dataMode === 'RECORDED_REPLAY';
  const swapBlocked = !config.swapAllowed;
  const needsAck = !replay && config.requiresAck;
  const swapDisabled =
    !!uncertainTx ||
    replay ||
    quoteChanged ||
    !canSignSwap(guard, cautionAck) ||
    signingAction !== null;
  const showFirstBuyNote =
    !replay &&
    !swapBlocked &&
    (tradeSide === 'buy'
      ? swapPreflight?.outputAtaExists !== true
      : swapPreflight?.outputAtaExists === false);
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

  const swapButtonLabel = resolveSwapButtonLabel({
    signingAction,
    signingPhase,
    swapBlocked,
    verdict: guard.verdict,
    needsAck,
    cautionAck,
    connected,
    tradeSide,
  });

  const memoButtonLabel =
    signingAction === 'memo_only'
      ? getSwapPhaseLabel(signingPhase)
      : 'Anchor Memo v2 receipt';

  const txVersionLabel =
    walletCapability.transactionVersion === 1 ? 'v1 (Wallet Standard)' : 'v0';

  return (
    <SurfacePanel title="Swap & audit receipt">
      <div className="c-stack">
        <div className="c-kv-row">
          <span className="c-field-label-group">
            <span className="c-field-label">Audit SHA-256</span>
            <Toggletip label="About audit SHA-256">
              Deterministic hash of the inspection payload. Included in Memo v2
              receipts for verification.
            </Toggletip>
          </span>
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

        {replay ? (
          <div className="c-empty-route">
            <p className="c-prose">
              Run a live check to inspect current on-chain state and build an
              unsigned swap or Memo v2 audit receipt.
            </p>
            <ActionButton
              variant="default"
              className="c-action-full"
              disabled={signingAction !== null}
              onClick={onRunLiveCheck}
            >
              Run live check
            </ActionButton>
          </div>
        ) : (
          <SafeRouteLiveControls
            connected={connected}
            txVersionLabel={txVersionLabel}
            quoteChanged={quoteChanged}
            tradeSide={tradeSide}
            guard={guard}
            uncertainTx={uncertainTx}
            swapPreflight={swapPreflight}
            firstBuyNote={firstBuyNote}
            needsAck={needsAck}
            cautionAck={cautionAck}
            onCautionAckChange={onCautionAckChange}
            swapDisabled={swapDisabled}
            reviewPending={Boolean(reviewPending)}
            rebuildAction={rebuildAction}
            signingAction={signingAction}
            signingPhase={signingPhase}
            swapButtonLabel={swapButtonLabel}
            memoButtonLabel={memoButtonLabel}
            onSignSwap={onSignSwap}
            onAnchorMemo={onAnchorMemo}
            onCheckPending={onCheckPending}
          />
        )}
      </div>
    </SurfacePanel>
  );
}

interface SafeRouteLiveControlsProps {
  readonly connected: boolean;
  readonly txVersionLabel: string;
  readonly quoteChanged: boolean;
  readonly tradeSide: 'buy' | 'sell';
  readonly guard: SolanaGuardResponse;
  readonly uncertainTx?: UncertainPendingTx | null | undefined;
  readonly swapPreflight?: SafeRoutePreflight | null | undefined;
  readonly firstBuyNote: {
    readonly title: string;
    readonly message: string;
  } | null;
  readonly needsAck: boolean;
  readonly cautionAck: boolean;
  readonly onCautionAckChange: (checked: boolean) => void;
  readonly swapDisabled: boolean;
  readonly reviewPending: boolean;
  readonly rebuildAction?: UncertainPendingTx['action'] | null | undefined;
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly signingPhase: SigningPhase;
  readonly swapButtonLabel: string;
  readonly memoButtonLabel: string;
  readonly onSignSwap: () => void;
  readonly onAnchorMemo: () => void;
  readonly onCheckPending: () => void;
}

function SafeRouteLiveControls({
  connected,
  txVersionLabel,
  quoteChanged,
  tradeSide,
  guard,
  uncertainTx,
  swapPreflight,
  firstBuyNote,
  needsAck,
  cautionAck,
  onCautionAckChange,
  swapDisabled,
  reviewPending,
  rebuildAction,
  signingAction,
  signingPhase,
  swapButtonLabel,
  memoButtonLabel,
  onSignSwap,
  onAnchorMemo,
  onCheckPending,
}: SafeRouteLiveControlsProps): ReactElement {
  const showRebuildSwap =
    rebuildAction === 'swap_with_memo' &&
    !signingAction &&
    !swapDisabled &&
    connected;

  return (
    <>
      {connected ? (
        <div className="c-kv-row">
          <span className="c-field-label">Tx version</span>
          <span className="c-kv-value mono-tabular">{txVersionLabel}</span>
        </div>
      ) : null}

      <div className="c-fee-row">
        <span className="c-fee-notice">{SAFE_ROUTE_FEE_COPY}</span>
        <Toggletip label="About Safe-Route fees">
          {SAFE_ROUTE_FEE_TOOLTIP}
        </Toggletip>
      </div>

      {quoteChanged ? (
        <p className="c-fee-notice">
          Run the check again to validate the updated trade before signing.
        </p>
      ) : null}

      {!quoteChanged && tradeSide === 'buy' ? (
        <p className="c-pay-line mono-tabular">
          You pay{' '}
          {formatAtomicToDecimalString(
            guard.telemetry.jupiterSimulation.inputAmountAtomic,
            6,
          )}{' '}
          USDC
        </p>
      ) : null}

      {guard.safeRoute.protocolFeeBps > 0 ? (
        <p className="c-fee-notice mono-tabular">
          {guard.safeRoute.protocolFeeNotice}
        </p>
      ) : null}

      {uncertainTx ? (
        <output className="c-pending-box">
          <p className="c-first-buy-title">Pending signature verification</p>
          <p className="c-first-buy-body">
            Previous broadcast outcome is uncertain. Check signature{' '}
            <code className="mono-tabular">
              {uncertainTx.signature.slice(0, 12)}...
            </code>{' '}
            before retrying.
          </p>
          <ActionButton
            variant="default"
            className="c-action-full"
            disabled={signingAction !== null}
            onClick={onCheckPending}
          >
            {signingPhase === 'checking'
              ? 'Checking signature…'
              : 'Check pending signature'}
          </ActionButton>
        </output>
      ) : null}

      <IntermediateRent accounts={swapPreflight?.intermediateAtasCreated} />
      {firstBuyNote ? (
        <div className="c-first-buy-note" role="note">
          <p className="c-first-buy-title">{firstBuyNote.title}</p>
          <p className="c-first-buy-body">{firstBuyNote.message}</p>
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
        <ActionButton
          variant={swapDisabled ? 'subtle' : 'primary'}
          className="c-action-full"
          disabled={swapDisabled}
          onClick={onSignSwap}
        >
          {reviewPending
            ? 'Accept account rent and sign'
            : showRebuildSwap
              ? 'Rebuild swap'
              : swapButtonLabel}
        </ActionButton>

        <ActionButton
          variant="default"
          className="c-action-full"
          disabled={!!uncertainTx || signingAction !== null}
          onClick={onAnchorMemo}
        >
          {rebuildAction === 'memo_only' && !signingAction
            ? 'Rebuild memo'
            : memoButtonLabel}
        </ActionButton>
      </div>
    </>
  );
}

export function IntermediateRent({
  accounts,
}: { readonly accounts: SafeRoutePreflight['intermediateAtasCreated'] }) {
  if (!accounts?.length) return null;
  const total = accounts.reduce(
    (sum, account) => sum + BigInt(account.rentLamports),
    0n,
  );
  return (
    <div className="c-first-buy-note" aria-live="polite">
      <p className="c-first-buy-title">
        Additional token accounts (~
        {formatAtomicToDecimalString(total.toString(), 9)} SOL total)
      </p>
      <p className="c-first-buy-body">
        This route opens accounts that stay in your wallet after the swap. You
        can recover the reserve by closing each empty account.
      </p>
      {accounts.map(({ address, mint, rentLamports }) => (
        <details
          key={address}
          className="c-first-buy-body"
          style={{ overflowWrap: 'anywhere' }}
        >
          <summary className="c-rent-summary">
            <span>
              {mint === USDC_INPUT_MINT
                ? 'USDC'
                : `${mint.slice(0, 5)}…${mint.slice(-5)}`}
            </span>
            <span className="mono-tabular">
              ~{formatAtomicToDecimalString(rentLamports, 9)} SOL
            </span>
          </summary>
          Mint {mint}
          <br />
          Account {address}
        </details>
      ))}
    </div>
  );
}
