import type {
  SafeRoutePreflight,
  SolanaGuardResponse,
} from '@carapace/schemas';
import type { ReactElement } from 'react';
import { describeFirstTimeTokenSetup } from '../lib/broadcast-copy.js';
import {
  type EquityPriceCheckNotice,
  routeActions,
  uncheckedEquityPriceNotice,
} from '../lib/equity.js';
import {
  SAFE_ROUTE_FEE_COPY,
  USDC_INPUT_MINT,
  ZERO_CUSTODY_NOTE,
  formatAtomicToDecimalString,
  formatTradeAmountDisplay,
  truncateAuditHash,
} from '../lib/format.js';
import { useCopyFeedback } from '../lib/use-copy-feedback.js';
import type { WalletTransactionCapability } from '../lib/wallet-standard.js';
import { CheckIcon, CopyIcon, DocIcon, ShieldIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { StatusPill } from './ui/StatusPill.js';
import { SurfacePanel } from './ui/SurfacePanel.js';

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
  readonly explaining?: boolean;
  readonly connected: boolean;
  readonly walletCapability: WalletTransactionCapability;
  readonly tradeSide: 'buy' | 'sell';
  readonly guard: SolanaGuardResponse;
  readonly cautionAck: boolean;
  readonly onCautionAckChange: (checked: boolean) => void;
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly signingPhase: SigningPhase;
  readonly reviewPending?: boolean;
  readonly equityPriceNotice?: EquityPriceCheckNotice | null | undefined;
  readonly priceCheckReviewPending?: boolean;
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
      return 'Building & Simulating...';
    case 'signing':
      return 'Sign in Wallet...';
    case 'confirming':
      return 'Confirming on Solana...';
    case 'checking':
      return 'Checking Signature...';
    default:
      return 'Building & Signing Swap...';
  }
}

function resolveSwapButtonLabel(params: {
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly signingPhase: SigningPhase;
  readonly replay: boolean;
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
  if (params.replay) return 'Live Check Required to Sign';
  if (params.swapBlocked) return `Swap Blocked by Policy (${params.verdict})`;
  if (params.needsAck && !params.cautionAck) {
    return 'Acknowledge Caution to Sign Swap';
  }
  if (!params.connected) return 'Connect Solana Wallet';
  return params.tradeSide === 'sell'
    ? 'Sign Safe-Route Sell'
    : 'Sign Safe-Route Swap';
}

function setupNote(
  guard: SolanaGuardResponse,
  tradeSide: SafeRoutePanelProps['tradeSide'],
  swapPreflight: SafeRoutePanelProps['swapPreflight'],
  swapBlocked: boolean,
) {
  const showFirstBuyNote =
    guard.dataMode !== 'RECORDED_REPLAY' &&
    !swapBlocked &&
    (tradeSide === 'buy'
      ? swapPreflight?.outputAtaExists !== true
      : swapPreflight?.outputAtaExists === false);
  return showFirstBuyNote
    ? describeFirstTimeTokenSetup({
        preflight: swapPreflight ?? undefined,
        symbol: guard.symbol,
        mint: guard.mint,
      })
    : null;
}
function resolvePrimarySwapLabel(params: {
  readonly reviewPending: boolean | undefined;
  readonly priceCheckReviewPending: boolean | undefined;
  readonly rebuildAction: UncertainPendingTx['action'] | null | undefined;
  readonly signingAction: 'swap_with_memo' | 'memo_only' | null;
  readonly swapDisabled: boolean;
  readonly connected: boolean;
  readonly fallbackLabel: string;
}): string {
  if (params.reviewPending) return 'Accept account rent and sign';
  if (params.priceCheckReviewPending) {
    return 'Continue without equity price check';
  }
  if (
    params.rebuildAction === 'swap_with_memo' &&
    !params.signingAction &&
    !params.swapDisabled &&
    params.connected
  ) {
    return 'Rebuild swap';
  }
  return params.fallbackLabel;
}

function resolveActiveEquityNotice(params: {
  readonly replay: boolean;
  readonly swapBlocked: boolean;
  readonly quoteChanged: boolean;
  readonly verified: boolean;
  readonly equityPriceNotice: EquityPriceCheckNotice | null | undefined;
  readonly guard: SolanaGuardResponse;
}): EquityPriceCheckNotice | null {
  if (
    params.replay ||
    params.swapBlocked ||
    params.quoteChanged ||
    !params.verified
  ) {
    return null;
  }
  if (params.equityPriceNotice !== undefined) {
    return params.equityPriceNotice;
  }
  return uncheckedEquityPriceNotice(params.guard);
}

export function SafeRoutePanel({
  quoteChanged,
  explaining = false,
  connected,
  walletCapability,
  tradeSide,
  guard,
  cautionAck,
  onCautionAckChange,
  signingAction,
  signingPhase,
  reviewPending,
  equityPriceNotice,
  priceCheckReviewPending,
  swapPreflight,
  uncertainTx,
  rebuildAction,
  onRunLiveCheck,
  onSignSwap,
  onAnchorMemo,
  onCheckPending,
}: SafeRoutePanelProps): ReactElement {
  const replay = guard.dataMode === 'RECORDED_REPLAY';
  const actions = routeActions(guard, !quoteChanged && !explaining, cautionAck);
  const sim = guard.telemetry.jupiterSimulation;
  const { security, swapBlocked, needsAck } = actions;
  const swapDisabled = !!uncertainTx || !actions.swap || signingAction !== null;
  const firstBuyNote = setupNote(guard, tradeSide, swapPreflight, swapBlocked);
  const activeEquityPriceNotice = resolveActiveEquityNotice({
    replay,
    swapBlocked,
    quoteChanged,
    verified: security.verified,
    equityPriceNotice,
    guard,
  });
  const { copied, copyFailed, copyTip, copy } = useCopyFeedback();

  const handleCopyAuditHash = async (): Promise<void> => {
    await copy(guard.auditHash);
  };

  const swapButtonLabel = resolvePrimarySwapLabel({
    reviewPending,
    priceCheckReviewPending,
    rebuildAction,
    signingAction,
    swapDisabled,
    connected,
    fallbackLabel: resolveSwapButtonLabel({
      signingAction,
      signingPhase,
      replay,
      swapBlocked,
      verdict: guard.verdict,
      needsAck,
      cautionAck,
      connected,
      tradeSide,
    }),
  });

  const memoButtonLabel =
    signingAction === 'memo_only'
      ? getSwapPhaseLabel(signingPhase)
      : 'Anchor Memo v2 Audit Receipt';

  const txVersionLabel =
    walletCapability.transactionVersion === 1
      ? 'v1 · Wallet Standard'
      : 'v0 · Fallback';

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

        {connected ? (
          <div className="c-kv-row">
            <span className="c-field-label">Tx Version</span>
            <StatusPill
              tone={
                walletCapability.transactionVersion === 1
                  ? 'execute'
                  : 'neutral'
              }
            >
              {txVersionLabel}
            </StatusPill>
          </div>
        ) : null}

        <p className="c-fee-notice">{SAFE_ROUTE_FEE_COPY}</p>
        {quoteChanged && !replay && (
          <p className="c-fee-notice">
            Run the guard again to check the updated trade before signing.
          </p>
        )}
        {!security.verified && (
          <p className="c-fee-notice">
            Issuer identity is unverified. Swaps and memo receipts are disabled.
          </p>
        )}
        {!quoteChanged && (
          <p className="mono-tabular">
            {tradeSide === 'buy' ? 'You pay' : 'You sell'}{' '}
            {formatTradeAmountDisplay(
              sim.inputAmountAtomic,
              sim.inputMintDecimals,
              tradeSide === 'buy' ? 'USDC' : security.symbol,
            )}
          </p>
        )}
        {guard.safeRoute.protocolFeeBps > 0 ? (
          <p className="c-fee-notice mono-tabular">
            {guard.safeRoute.protocolFeeNotice}
          </p>
        ) : null}

        <p className="c-custody-note">{ZERO_CUSTODY_NOTE}</p>

        {uncertainTx ? (
          <output className="c-pending-box">
            <p className="c-first-buy-title">Pending Signature Verification</p>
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
              <span>
                {signingPhase === 'checking'
                  ? 'Checking Signature...'
                  : 'Check Pending Signature'}
              </span>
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

        {replay ? (
          <div className="c-quarantine-box" role="note">
            <p className="c-quarantine-title">Recorded Replay Snapshot</p>
            <p className="c-quarantine-body">
              Signing is disabled on recorded snapshots. Run a live check to
              inspect current chain state and build an unsigned transaction.
            </p>
          </div>
        ) : null}

        {activeEquityPriceNotice ? (
          <div
            id="unchecked-equity-fill-notice"
            className="c-quarantine-box"
            role="note"
          >
            <p className="c-quarantine-title">
              Equity Price Check Skipped · {activeEquityPriceNotice.reason}
            </p>
            <p className="c-quarantine-body">
              {activeEquityPriceNotice.message}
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
              aria-describedby={
                activeEquityPriceNotice
                  ? 'unchecked-equity-fill-notice'
                  : undefined
              }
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
              <span>Run Live Check →</span>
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
            disabled={!!uncertainTx || !actions.memo || signingAction !== null}
            onClick={onAnchorMemo}
          >
            <DocIcon size={14} />
            <span>
              {rebuildAction === 'memo_only' && !signingAction
                ? 'Rebuild memo'
                : memoButtonLabel}
            </span>
          </ActionButton>
        </div>
      </div>
    </SurfacePanel>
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
        Additional token accounts · ~
        {formatAtomicToDecimalString(total.toString(), 9)} SOL total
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
          <summary>
            {mint === USDC_INPUT_MINT
              ? 'USDC'
              : `${mint.slice(0, 5)}…${mint.slice(-5)}`}{' '}
            · ~{formatAtomicToDecimalString(rentLamports, 9)} SOL
          </summary>
          Mint {mint}
          <br />
          Account {address}
        </details>
      ))}
    </div>
  );
}
