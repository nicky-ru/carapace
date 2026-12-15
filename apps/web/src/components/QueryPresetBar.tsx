import type { SolanaGuardResponse } from '@carapace/schemas';
import type { FormEvent, ReactElement } from 'react';
import { ORDER_SIZE_OPTIONS } from '../lib/format.js';
import type { UiPresetOption } from '../lib/replay-data.js';
import { SearchIcon } from './Icons.js';
import { ActionButton } from './ui/ActionButton.js';
import { StatusPill } from './ui/StatusPill.js';
import { SurfacePanel } from './ui/SurfacePanel.js';

interface QueryPresetBarProps {
  readonly queryInput: string;
  readonly onQueryInputChange: (value: string) => void;
  readonly amountAtomic: string;
  readonly onAmountAtomicChange: (value: string) => void;
  readonly presets: readonly UiPresetOption[];
  readonly activeMint: string;
  readonly mode: 'live' | 'replay';
  readonly onModeChange: (nextMode: 'live' | 'replay') => void;
  readonly onSelectPreset: (preset: UiPresetOption) => void;
  readonly onRunGuard: () => void;
  readonly loading: boolean;
  readonly guard: SolanaGuardResponse;
}

export function QueryPresetBar({
  queryInput,
  onQueryInputChange,
  amountAtomic,
  onAmountAtomicChange,
  presets,
  activeMint,
  mode,
  onModeChange,
  onSelectPreset,
  onRunGuard,
  loading,
  guard,
}: QueryPresetBarProps): ReactElement {
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onRunGuard();
  };

  return (
    <SurfacePanel noBodyPadding>
      <form className="c-query-form" onSubmit={handleSubmit}>
        <label htmlFor="guard-mint-input" className="visually-hidden">
          Solana mint address or preset symbol
        </label>
        <div className="c-input-wrap">
          <span className="c-input-icon">
            <SearchIcon size={15} />
          </span>
          <input
            id="guard-mint-input"
            type="text"
            className="c-input mono-tabular"
            placeholder="Paste Solana mint address or symbol (BERN, ORDILINK, NVDAx, JUP)..."
            value={queryInput}
            onChange={(event) => onQueryInputChange(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>

        <label htmlFor="guard-order-size" className="c-size-field">
          <span className="c-field-label">Size</span>
          <select
            id="guard-order-size"
            className="c-select mono-tabular"
            value={amountAtomic}
            onChange={(event) => onAmountAtomicChange(event.target.value)}
          >
            {ORDER_SIZE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <ActionButton type="submit" variant="primary" disabled={loading}>
          {loading ? 'Inspecting RPC + API...' : 'Run Pre-Sign Guard'}
        </ActionButton>
      </form>

      <div className="c-preset-row">
        <fieldset className="c-fieldset c-preset-list">
          <legend className="visually-hidden">Guard presets</legend>
          <span className="c-field-label">Presets</span>
          {presets.map((preset) => (
            <ActionButton
              key={preset.id}
              variant={preset.mint === activeMint ? 'active' : 'default'}
              onClick={() => onSelectPreset(preset)}
            >
              {preset.shortLabel}
            </ActionButton>
          ))}
        </fieldset>

        <div className="c-mode-cluster">
          {guard.dataMode === 'RECORDED_REPLAY' ? (
            <StatusPill tone="caution" showDot>
              {`REPLAY FIXTURE · ${guard.recordedAt ?? guard.evaluatedAt}`}
            </StatusPill>
          ) : null}

          <fieldset className="c-fieldset c-segmented">
            <legend className="visually-hidden">Telemetry data mode</legend>
            <ActionButton
              variant={mode === 'live' ? 'active' : 'subtle'}
              aria-pressed={mode === 'live'}
              onClick={() => onModeChange('live')}
            >
              Live
            </ActionButton>
            <ActionButton
              variant={mode === 'replay' ? 'active' : 'subtle'}
              aria-pressed={mode === 'replay'}
              onClick={() => onModeChange('replay')}
            >
              Recorded Replay
            </ActionButton>
          </fieldset>
        </div>
      </div>
    </SurfacePanel>
  );
}
