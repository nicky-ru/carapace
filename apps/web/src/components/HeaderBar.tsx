import type { ReactElement } from 'react';
import { GitHubIcon } from './Icons.js';

export function HeaderBar(): ReactElement {
  return (
    <header className="c-header">
      <div className="container c-header-inner">
        <a className="c-brand" href="#top">
          <img
            src="/brand/carapace-32.png"
            alt=""
            width={20}
            height={20}
            className="c-brand-mark"
          />
          <span className="c-wordmark">Carapace</span>
        </a>

        <nav className="c-nav" aria-label="Primary">
          <a className="c-nav-link" href="#guard">
            Guard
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
            <GitHubIcon size={14} />
            <span>GitHub</span>
          </a>
        </nav>
      </div>
    </header>
  );
}
