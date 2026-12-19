import type { AssetCatalog } from '@carapace/schemas';
import { useState } from 'react';
import { fetchAssets } from '../lib/api-client.js';
import { ORDER_SIZE_OPTIONS, truncateMint } from '../lib/format.js';
import {
  getInitialPresets,
  resolveQueryToMint,
  searchAssets,
} from '../lib/replay-data.js';
import { SearchIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';

const presets = getInitialPresets();
const fallback = presets
  .filter((p) => p.id !== 'no-pool')
  .map(({ mint, symbol }) => ({ mint, symbol, aliases: [] as string[] }));
interface Props {
  query: string;
  amount: string;
  locked: boolean;
  loading: boolean;
  onEdit: (query: string, amount: string) => void;
  onExample: (mint: string) => void;
  onCheck: (mint: string) => void;
}
export function QueryPresetBar({
  query,
  amount,
  locked,
  loading,
  onEdit,
  onExample,
  onCheck,
}: Props) {
  const [assets, setAssets] = useState<AssetCatalog>(fallback);
  const [status, setStatus] = useState<'idle' | 'pending' | 'ready' | 'failed'>(
    'idle',
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [invalid, setInvalid] = useState(false);
  const matches = searchAssets(query, assets);
  const mint = resolveQueryToMint(query, assets);
  const known = assets.find((a) => a.mint === mint);
  const visible = open && matches.length > 0;
  function focus() {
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
  function edit(value: string) {
    setInvalid(false);
    setActive(-1);
    onEdit(value, amount);
  }
  return (
    <section className="c-panel checker" aria-label="Check a trade">
      <h2>Check a trade</h2>
      <p>See what your agent would find before buying. No wallet needed.</p>
      <form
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
        <fieldset disabled={locked}>
          <div className="lookup">
            <SearchIcon size={20} />
            <input
              id="token"
              role="combobox"
              aria-label="Token, xStock or Solana mint"
              aria-expanded={visible}
              aria-controls="suggestions"
              aria-autocomplete="list"
              aria-activedescendant={
                visible && matches[active] ? `asset-${active}` : undefined
              }
              autoComplete="off"
              spellCheck={false}
              placeholder="Token, xStock or Solana mint"
              value={query}
              onFocus={focus}
              onBlur={() => {
                setActive(-1);
                setOpen(false);
              }}
              onChange={(e) => {
                edit(e.target.value);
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
                  edit(selected.mint);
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
                    edit(item.mint);
                    setOpen(false);
                  }}
                >
                  <strong>{item.symbol}</strong> {item.aliases.at(-1)}{' '}
                  <code>{truncateMint(item.mint)}</code>
                </button>
              ))}
            </div>
          </div>
          <select
            aria-label="Trade size"
            value={amount}
            onChange={(e) => onEdit(query, e.target.value)}
          >
            {ORDER_SIZE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <ActionButton variant="primary" type="submit" disabled={loading}>
            {loading ? 'Checking…' : 'Check trade →'}
          </ActionButton>
        </fieldset>
      </form>
      <div aria-live="polite" className="hint">
        {status === 'failed' &&
          'Catalog unavailable. Search examples or paste a mint. '}
        {mint
          ? known
            ? `${known.symbol} · Known Solana mint · ${known.mint}`
            : 'Supplied Solana address · Verify the mint before trading.'
          : invalid || (query && matches.length === 0 && status !== 'pending')
            ? 'Select a known token or paste its full Solana mint address.'
            : ''}
      </div>
      <div className="examples">
        <span className="eyebrow">Try a recorded example</span>
        <div>
          {presets.map((p) => (
            <ActionButton
              key={p.id}
              disabled={locked}
              onClick={() => {
                setInvalid(false);
                onExample(p.mint);
              }}
            >
              <strong>{p.id === 'no-pool' ? 'No pool' : p.symbol}</strong>
              {p.shortLabel}
            </ActionButton>
          ))}
        </div>
      </div>
    </section>
  );
}
