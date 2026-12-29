import type { ReactElement } from 'react';

interface HeaderBarProps {
  readonly isLive: boolean;
}

export function HeaderBar({ isLive }: HeaderBarProps): ReactElement {
  const modeLabel = isLive ? 'LIVE' : 'REPLAY';
  const modeClass = isLive
    ? 'c-mode-indicator c-mode-indicator--live'
    : 'c-mode-indicator c-mode-indicator--replay';

  return (
    <header className="c-header">
      <div className="container c-header-inner">
        <div className="c-brand-group">
          <a className="c-brand" href="#top">
            <picture className="c-wordmark">
              <source
                media="(max-width: 355px)"
                srcSet="/brand/carapace-mark-light.svg"
              />
              <img
                src="/brand/carapace-lockup-light.svg"
                alt="Carapace"
                width={120}
                height={24}
              />
            </picture>
          </a>
          <span className="c-brand-tag">PRE-SIGN SECURITY</span>
        </div>

        <nav className="c-nav" aria-label="Primary">
          <a className="c-nav-link" href="#how-it-works">
            How It Works
          </a>
          <a className="c-nav-link" href="#guard">
            Live Guard
          </a>
          <a className="c-nav-link" href="#integrate">
            MCP &amp; API
          </a>
          <a
            className="c-nav-link"
            href="https://github.com/nicky-ru/carapace"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub ↗
          </a>
        </nav>

        <div className="c-header-right">
          <span
            className={modeClass}
            aria-label={`Workbench mode: ${modeLabel}`}
          >
            <span className="c-mode-dot" aria-hidden="true" />
            <span>{modeLabel}</span>
          </span>
          <a className="c-btn c-btn-primary c-header-cta" href="#guard">
            Try Live Guard
          </a>
        </div>
      </div>
    </header>
  );
}
