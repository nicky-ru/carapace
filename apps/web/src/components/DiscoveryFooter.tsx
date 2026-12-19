import type { ReactElement } from 'react';
import { SurfacePanel } from './ui/SurfacePanel.js';

export function DiscoveryFooter(): ReactElement {
  return (
    <SurfacePanel as="footer" noBodyPadding>
      <div className="c-footer-inner">
        <div className="c-footer-links">
          <span className="c-field-label">Discovery</span>
          <a
            href="https://github.com/nicky-ru/carapace"
            className="c-footer-link"
          >
            GitHub
          </a>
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
          <span className="mono-tabular">
            MCP: carapace_guard_solana · carapace_build_safe_swap
          </span>
        </div>

        <span>
          Carapace Open Core (MIT) · Reuses @hermit/agent-core (7 Dec 2026+)
        </span>
      </div>
    </SurfacePanel>
  );
}
