import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

let hintFallbackInstalled = false;

function ensureHintPopoverFallback(): void {
  if (hintFallbackInstalled || typeof document === 'undefined') return;
  hintFallbackInstalled = true;

  const probe = document.createElement('div');
  probe.setAttribute('popover', 'hint');
  if (probe.popover === 'hint') return;

  // Browsers without popover="hint" treat unknown values as "manual";
  // upgrade toggletips to "auto" in beforetoggle so click-outside and Escape close them.
  document.addEventListener(
    'beforetoggle',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const newState = (event as ToggleEvent).newState;
      if (newState !== 'open') return;
      if (target.getAttribute('popover') !== 'hint') return;
      if (!target.id) return;
      const invoker = document.querySelector(
        `[popovertarget="${CSS.escape(target.id)}"]`,
      );
      if (invoker) {
        target.setAttribute('popover', 'auto');
      }
    },
    true,
  );
}

interface ToggletipProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

export function Toggletip({
  label,
  children,
  className,
}: ToggletipProps): ReactElement {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    ensureHintPopoverFallback();
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;

    popover.setAttribute('popover', 'hint');
    trigger.setAttribute('interestfor', popoverId);
    trigger.setAttribute('popovertarget', popoverId);
    trigger.setAttribute('popovertargetaction', 'show');

    const handleToggle = (event: Event): void => {
      setOpen((event as ToggleEvent).newState === 'open');
    };
    popover.addEventListener('toggle', handleToggle);
    return () => {
      popover.removeEventListener('toggle', handleToggle);
    };
  }, [popoverId]);

  const wrapperClass = className ? `c-toggletip ${className}` : 'c-toggletip';

  return (
    <span className={wrapperClass}>
      <button
        ref={triggerRef}
        type="button"
        className="c-toggletip-trigger"
        aria-label={label}
        aria-expanded={open}
      >
        ?
      </button>
      <div
        id={popoverId}
        ref={popoverRef}
        role="tooltip"
        className="c-toggletip-content"
      >
        {children}
      </div>
    </span>
  );
}
