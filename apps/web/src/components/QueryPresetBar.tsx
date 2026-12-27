import type { AssetCatalog } from '@carapace/schemas';
import { type ReactElement, useEffect, useState } from 'react';
import { fetchAssets, fetchUsdcBalance } from '../lib/api-client.js';
import {
  ORDER_SIZE_OPTIONS,
  formatAtomicToDecimalString,
  parseDecimalToAtomicString,
  truncateMint,
} from '../lib/format.js';
import {
  getInitialPresets,
  resolveQueryToMint,
  searchAssets,
} from '../lib/replay-data.js';
import { SearchIcon, WalletIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { Toggletip } from './ui/Toggletip.js';

function WalletUsdcBalance({
  amountInput,
  wallet,
  disabled,
  onRefresh,
  onSelect,
}: {
  amountInput: string;
  wallet: string;
  disabled: boolean;
  onRefresh: () => void;
  onSelect: (amount: string) => void;
}): ReactElement {
  const [balance, setBalance] = useState<
    bigint | 'Frozen' | 'Unavailable' | null
  >(null);
  useEffect(() => {
    if (disabled) return;
    const controller = new AbortController();
    setBalance(null);
    void fetchUsdcBalance(wallet, controller.signal)
      .then(({ amountAtomic, frozen }) => {
        if (!controller.signal.aborted) {
          setBalance(frozen ? 'Frozen' : BigInt(amountAtomic));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setBalance('Unavailable');
      });
    return () => controller.abort();
  }, [wallet, disabled]);

  const available =
    typeof balance === 'bigint'
      ? formatAtomicToDecimalString(balance.toString(), 6)
      : null;
  const requested = parseDecimalToAtomicString(amountInput, 6);
  const insufficient =
    typeof balance === 'bigint' &&
    requested !== null &&
    BigInt(requested) > balance;

  return (
    <div className="guard-balance-block">
      <div className="guard-quick-amounts">
        <span className="guard-balance-label" aria-live="polite">
          Available USDC{' '}
          <span className="mono-tabular">
            {available ?? balance?.toString() ?? 'Checking…'}
          </span>
        </span>
        <button
          type="button"
          className="guard-quick-btn"
          disabled={disabled || !available || balance === 0n}
          onClick={() => {
            if (available) onSelect(available);
          }}
        >
          Max
        </button>
        <button
          type="button"
          className="guard-quick-btn"
          disabled={disabled}
          onClick={onRefresh}
        >
          Refresh
        </button>
      </div>
      {insufficient ? (
        <p className="guard-field-error" role="alert">
          Insufficient USDC for this swap. Add USDC on Solana
          {balance !== 0n ? ' or reduce the amount' : ''}. You can still run the
          check.
        </p>
      ) : null}
    </div>
  );
}

const presets = getInitialPresets();
const fallbackCatalog = presets
  .filter((p) => p.id !== 'no-pool')
  .map(({ mint, symbol }) => ({ mint, symbol, aliases: [] as string[] }));

interface QueryPresetBarProps {
  readonly query: string;
  readonly tradeSide: 'buy' | 'sell';
  readonly amountInput: string;
  readonly amountUnit: string;
  readonly amountError: string | null;
  readonly activeMint: string | null;
  readonly requestMode: 'live' | 'replay';
  readonly walletAddress: string | null;
  readonly locked: boolean;
  readonly loading: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onTradeSideChange: (side: 'buy' | 'sell') => void;
  readonly onAmountChange: (rawAmount: string) => void;
  readonly onAmountBlur: () => void;
  readonly onQuickAmountSelect: (amountDisplay: string) => void;
  readonly onModeChange: (mode: 'live' | 'replay') => void;
  readonly onWalletClick: () => void;
  readonly onExample: (mint: string) => void;
  readonly onCheck: (mint: string) => void;
}

export function QueryPresetBar({
  query,
  tradeSide,
  amountInput,
  amountUnit,
  amountError,
  activeMint,
  requestMode,
  walletAddress,
  locked,
  loading,
  onQueryChange,
  onTradeSideChange,
  onAmountChange,
  onAmountBlur,
  onQuickAmountSelect,
  onModeChange,
  onWalletClick,
  onExample,
  onCheck,
}: QueryPresetBarProps): ReactElement {
  const [assets, setAssets] = useState<AssetCatalog>(fallbackCatalog);
  const [status, setStatus] = useState<'idle' | 'pending' | 'ready' | 'failed'>(
    'idle',
  );
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [invalid, setInvalid] = useState(false);

  const matches = searchAssets(query, assets);
  const mint = resolveQueryToMint(query, assets);
  const visible = open && matches.length > 0;
  const queryError =
    status === 'failed'
      ? 'Token catalog unavailable. Select a preset or paste a Solana mint.'
      : invalid || (query.trim().length > 0 && matches.length === 0 && !mint)
        ? 'Select a known token or paste its full Solana mint address.'
        : null;

  function handleFocus(): void {
    setOpen(true);
    setInvalid(false);
    if (status === 'idle' || status === 'failed') {
      setStatus('pending');
      void fetchAssets()
        .then((items) => {
          setActive(-1);
          setAssets(items);
          setStatus('ready');
        })
        .catch(() => setStatus('failed'));
    }
  }

  function handleQueryEdit(value: string): void {
    setInvalid(false);
    setActive(-1);
    onQueryChange(value);
  }

  return (
    <div className="guard-controls">
      <div className="guard-head">
        <h2 id="guard-heading" className="section-title">
          Pre-sign guard
        </h2>

        <div className="guard-controls-right">
          <fieldset className="mode-toggle" disabled={locked || loading}>
            <legend className="visually-hidden">Trade direction</legend>
            <button
              type="button"
              className="mode-toggle-btn"
              aria-pressed={tradeSide === 'buy'}
              onClick={() => onTradeSideChange('buy')}
            >
              Buy
            </button>
            <button
              type="button"
              className="mode-toggle-btn"
              aria-pressed={tradeSide === 'sell'}
              onClick={() => onTradeSideChange('sell')}
            >
              Sell
            </button>
          </fieldset>

          <fieldset className="mode-toggle" aria-label="Data source mode">
            <button
              type="button"
              className="mode-toggle-btn"
              aria-pressed={requestMode === 'live'}
              disabled={locked || loading}
              onClick={() => onModeChange('live')}
            >
              Live
            </button>
            <button
              type="button"
              className="mode-toggle-btn"
              aria-pressed={requestMode === 'replay'}
              disabled={locked || loading}
              onClick={() => onModeChange('replay')}
            >
              Replay
            </button>
          </fieldset>

          <ActionButton variant="default" onClick={onWalletClick}>
            <WalletIcon size={14} />
            <span className={walletAddress ? 'mono-tabular' : undefined}>
              {walletAddress ? truncateMint(walletAddress) : 'Connect wallet'}
            </span>
          </ActionButton>
        </div>
      </div>

      <form
        className="guard-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setOpen(false);
          if (!mint) {
            setInvalid(true);
            return;
          }
          onCheck(mint);
        }}
      >
        <fieldset className="guard-fieldset" disabled={locked}>
          <div className="lookup">
            <SearchIcon size={16} />
            <input
              id="token"
              name="tokenQuery"
              role="combobox"
              aria-label="Token symbol or Solana mint"
              aria-expanded={visible}
              aria-controls="suggestions"
              aria-autocomplete="list"
              aria-activedescendant={
                visible && matches[active] ? `asset-${active}` : undefined
              }
              aria-invalid={Boolean(queryError)}
              aria-describedby={queryError ? 'token-query-error' : undefined}
              autoComplete="off"
              spellCheck={false}
              placeholder="Token symbol or Solana mint"
              value={query}
              onFocus={handleFocus}
              onBlur={() => {
                setActive(-1);
                setOpen(false);
              }}
              onChange={(e) => {
                handleQueryEdit(e.target.value);
                setOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setOpen(false);
                  setActive(-1);
                }
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setOpen(true);
                  setActive(
                    e.key === 'ArrowDown'
                      ? Math.min(active + 1, matches.length - 1)
                      : Math.max(0, active - 1),
                  );
                }
                const selected = matches[active];
                if (e.key === 'Enter' && visible && selected) {
                  e.preventDefault();
                  handleQueryEdit(selected.mint);
                  setOpen(false);
                }
              }}
            />
            <div
              id="suggestions"
              tabIndex={-1}
              // biome-ignore lint/a11y/useSemanticElements: editable combobox keeps keyboard focus on the input
              role="listbox"
              aria-label="Known Solana mints"
              hidden={!visible}
            >
              {matches.map((item, i) => (
                <button
                  type="button"
                  tabIndex={-1}
                  key={item.mint}
                  id={`asset-${i}`}
                  // biome-ignore lint/a11y/useSemanticElements: rich mint labels in an editable combobox
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    handleQueryEdit(item.mint);
                    setOpen(false);
                  }}
                >
                  <span>
                    <strong>{item.symbol}</strong> {item.aliases.at(-1)}
                  </span>
                  <code>{truncateMint(item.mint)}</code>
                </button>
              ))}
            </div>
          </div>

          <div className="guard-amount-group">
            <input
              id="trade-amount"
              name="tradeAmount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              className="guard-amount-input mono-tabular"
              placeholder={tradeSide === 'buy' ? '100' : '1.0'}
              aria-invalid={Boolean(amountError)}
              aria-describedby={amountError ? 'trade-amount-error' : undefined}
              value={amountInput}
              onChange={(e) => onAmountChange(e.target.value)}
              onBlur={onAmountBlur}
            />
            <label htmlFor="trade-amount" className="guard-amount-unit">
              <span className="visually-hidden">Amount in </span>
              {amountUnit}
            </label>
          </div>

          <ActionButton
            variant="primary"
            type="submit"
            className="guard-submit-btn"
            disabled={loading}
          >
            {loading ? 'Checking…' : 'Check swap'}
          </ActionButton>
        </fieldset>

        {queryError ? (
          <p id="token-query-error" className="guard-field-error" role="alert">
            {queryError}
          </p>
        ) : null}

        {amountError ? (
          <p id="trade-amount-error" className="guard-field-error" role="alert">
            {amountError}
          </p>
        ) : null}

        {tradeSide === 'buy' ? (
          <div className="guard-quick-amounts" aria-label="Quick USDC amounts">
            {ORDER_SIZE_OPTIONS.map((opt) => {
              const displayValue = String(BigInt(opt.value) / 1_000_000n);
              const selected = amountInput.trim() === displayValue;
              return (
                <button
                  key={opt.value}
                  type="button"
                  className="guard-quick-btn mono-tabular"
                  aria-pressed={selected}
                  disabled={locked || loading}
                  onClick={() => onQuickAmountSelect(displayValue)}
                >
                  {opt.label}
                </button>
              );
            })}
            <Toggletip label="Buy funding requirements">
              Pay with USDC on Solana. Keep a small SOL balance for network fees
              and first-time token account rent.
            </Toggletip>
          </div>
        ) : null}

        {tradeSide === 'buy' && walletAddress ? (
          <WalletUsdcBalance
            key={`${walletAddress}-${refresh}`}
            onRefresh={() => setRefresh((n) => n + 1)}
            amountInput={amountInput}
            wallet={walletAddress}
            disabled={locked || loading}
            onSelect={onQuickAmountSelect}
          />
        ) : null}
      </form>

      <div className="preset-strip">
        <span className="preset-heading">Presets</span>
        <div className="preset-list">
          {presets.map((p) => {
            const selected = activeMint === p.mint;
            const title = p.id === 'no-pool' ? 'No pool' : p.symbol;
            return (
              <button
                key={p.id}
                type="button"
                className="preset-btn"
                aria-pressed={selected}
                disabled={locked}
                onClick={() => {
                  setInvalid(false);
                  onExample(p.mint);
                }}
              >
                <span className="preset-symbol">{title}</span>
                {p.shortLabel ? (
                  <span className="preset-tag">{p.shortLabel}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
