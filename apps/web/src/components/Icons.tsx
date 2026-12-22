import type { ReactElement, ReactNode } from 'react';

interface IconProps {
  readonly size?: number | undefined;
}

interface StrokeIconProps extends IconProps {
  readonly children: ReactNode;
}

function StrokeIcon({ size = 15, children }: StrokeIconProps): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function SearchIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </StrokeIcon>
  );
}

export function ShieldIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <path d="M12 3l7 3.5v5.5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6.5L12 3z" />
      <path d="M9.5 12l1.8 1.8 3.4-3.6" />
    </StrokeIcon>
  );
}

export function DocIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <path d="M14 3H6v18h12V7z" />
      <path d="M14 3v4h4" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </StrokeIcon>
  );
}

export function WalletIcon({ size = 15 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <rect x="3" y="6" width="18" height="13" />
      <path d="M16 12.5h5" />
      <path d="M6 6V3.5h11V6" />
    </StrokeIcon>
  );
}

export function CopyIcon({ size = 13 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <rect x="9" y="9" width="11" height="11" />
      <path d="M5 15H3V3h12v2" />
    </StrokeIcon>
  );
}

export function CheckIcon({ size = 13 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <path d="M5 13l4 4L19 7" />
    </StrokeIcon>
  );
}

export function CloseIcon({ size = 14 }: IconProps): ReactElement {
  return (
    <StrokeIcon size={size}>
      <path d="M6 6l12 12" />
      <path d="M18 6l-12 12" />
    </StrokeIcon>
  );
}

export function GateFallbackMark(): ReactElement {
  return (
    <svg
      width="160"
      height="120"
      viewBox="0 0 160 120"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      aria-hidden="true"
    >
      <path d="M18 104V24l12-10h36l12 10v80" />
      <path d="M32 104V32h32v72" />
      <polygon points="104,40 124,52 124,74 104,86 84,74 84,52" />
      <path d="M104 40v46M84 52l40 22M124 52L84 74" strokeOpacity={0.45} />
      <rect x="134" y="56" width="18" height="14" />
      <path d="M124 63h10M64 63h20" strokeDasharray="3 3" strokeOpacity={0.6} />
    </svg>
  );
}
