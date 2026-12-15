import type { ReactElement, ReactNode } from 'react';
import type { VerdictTone } from '../../lib/format.js';

type StatusPillTone = VerdictTone | 'accent' | 'neutral';

interface StatusPillProps {
  readonly tone?: StatusPillTone | undefined;
  readonly showDot?: boolean | undefined;
  readonly dotVariant?: 'default' | 'solana' | 'base' | undefined;
  readonly children: ReactNode;
}

export function StatusPill({
  tone = 'neutral',
  showDot = false,
  dotVariant = 'default',
  children,
}: StatusPillProps): ReactElement {
  const dotClass =
    dotVariant === 'solana'
      ? 'c-pill-dot c-pill-dot--solana'
      : dotVariant === 'base'
        ? 'c-pill-dot c-pill-dot--base'
        : 'c-pill-dot';

  return (
    <span className={`c-pill c-pill--${tone}`}>
      {showDot ? <span className={dotClass} aria-hidden="true" /> : null}
      <span>{children}</span>
    </span>
  );
}
