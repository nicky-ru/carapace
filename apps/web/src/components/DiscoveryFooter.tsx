import type { ReactElement } from 'react';
import { GitHubIcon } from './Icons.js';

export function DiscoveryFooter(): ReactElement {
  return (
    <footer className="c-footer">
      <div className="container c-footer-row">
        <div className="c-footer-meta">
          <span className="c-footer-brand">Carapace</span>
          <span className="c-footer-license">MIT Open Core</span>
        </div>

        <div className="c-footer-actions">
          <a
            href="https://github.com/nicky-ru/carapace"
            target="_blank"
            rel="noopener noreferrer"
            className="c-btn"
          >
            <GitHubIcon size={14} />
            <span>GitHub</span>
          </a>
          <a
            href="https://x.com/sea_of_zhou"
            target="_blank"
            rel="noopener noreferrer"
            className="c-btn"
          >
            Pilot inquiry: @sea_of_zhou ↗
          </a>
        </div>
      </div>
    </footer>
  );
}
