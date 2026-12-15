import type { ReactElement } from 'react';
import type { VerdictTone } from '../../lib/format.js';

interface TabularMeterProps {
  readonly percent: number;
  readonly tone: VerdictTone;
}

export function TabularMeter({
  percent,
  tone,
}: TabularMeterProps): ReactElement {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className="meter-track" aria-hidden="true">
      <div
        className={`meter-fill meter-fill--${tone}`}
        style={{ inlineSize: `${clamped}%` }}
      />
    </div>
  );
}
