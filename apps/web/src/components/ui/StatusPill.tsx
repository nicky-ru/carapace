import type { ReactElement, ReactNode } from 'react';
import type { VerdictTone } from '../../lib/format.js';

type StatusPillTone = VerdictTone | 'accent' | 'neutral';

interface StatusPillProps {
  readonly tone?: StatusPillTone | undefined;
  readonly children: ReactNode;
}

export function StatusPill({
  tone = 'neutral',
  children,
}: StatusPillProps): ReactElement {
  return (
    <span className={`c-pill c-pill--${tone}`}>
      <span>{children}</span>
    </span>
  );
}
