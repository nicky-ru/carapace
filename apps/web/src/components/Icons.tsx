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

export function GitHubIcon({ size = 14 }: IconProps): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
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
