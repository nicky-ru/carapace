import type { ReactElement, ReactNode } from 'react';
import type { VerdictTone } from '../../lib/format.js';

type StatusPillTone = VerdictTone | 'accent' | 'neutral';

interface StatusPillProps {
  readonly tone?: StatusPillTone | undefined;
  readonly showDot?: boolean | undefined;
  readonly children: ReactNode;
}

export function StatusPill({
  tone = 'neutral',
  showDot = false,
  children,
}: StatusPillProps): ReactElement {
  return (
    <span className={`c-pill c-pill--${tone}`}>
      {showDot ? <span className="c-pill-dot" aria-hidden="true" /> : null}
      <span>{children}</span>
    </span>
  );
}
