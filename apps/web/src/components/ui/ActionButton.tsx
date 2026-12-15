import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react';

type ActionButtonVariant = 'default' | 'primary' | 'active' | 'subtle';

interface ActionButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  readonly variant?: ActionButtonVariant | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

const VARIANT_CLASS_MAP: Readonly<Record<ActionButtonVariant, string>> = {
  default: 'c-btn',
  primary: 'c-btn c-btn-primary',
  active: 'c-btn c-btn-active',
  subtle: 'c-btn c-btn-subtle',
};

export function ActionButton({
  variant = 'default',
  type = 'button',
  className,
  children,
  ...rest
}: ActionButtonProps): ReactElement {
  const baseClass = VARIANT_CLASS_MAP[variant];
  const fullClass = className ? `${baseClass} ${className}` : baseClass;

  return (
    <button type={type} className={fullClass} {...rest}>
      {children}
    </button>
  );
}
