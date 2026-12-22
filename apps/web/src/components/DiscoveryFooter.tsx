import type { ReactElement } from 'react';

export function DiscoveryFooter(): ReactElement {
  return (
    <footer className="c-footer">
      <div className="container c-footer-grid">
        <div className="c-footer-pilot">
          <h2 className="c-footer-title">
            PILOT CARAPACE ALONGSIDE YOUR EXISTING RISK CHECKS
          </h2>
          <div className="c-footer-actions">
            <a
              href="https://x.com/sea_of_zhou"
              target="_blank"
              rel="noopener noreferrer"
              className="c-btn c-btn-primary"
            >
              DM @sea_of_zhou ↗
            </a>
            <a
              href="https://github.com/nicky-ru/carapace"
              target="_blank"
              rel="noopener noreferrer"
              className="c-btn"
            >
              View GitHub Repo ↗
            </a>
          </div>
        </div>

        <div className="c-footer-meta">
          <p className="c-footer-copy">
            Carapace · MIT Open Core · Non-Custodial Pre-Trade Infrastructure
          </p>
          <div className="c-footer-links">
            <a href="/llms.txt" className="c-footer-link">
              /llms.txt
            </a>
            <a href="/openapi.json" className="c-footer-link">
              /openapi.json
            </a>
            <a href="/SKILL.md" className="c-footer-link">
              /SKILL.md
            </a>
            <a
              href="/.well-known/agent-registration.json"
              className="c-footer-link"
            >
              /.well-known/agent-registration.json
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
