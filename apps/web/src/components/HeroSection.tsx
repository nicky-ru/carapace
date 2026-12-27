import { type ReactElement, useState } from 'react';
import { GateFallbackMark } from './Icons.js';

export function HeroSection(): ReactElement {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <section id="top" className="hero-section" aria-labelledby="hero-heading">
      <div className="container">
        <div className="hero-grid">
          <div className="hero-copy">
            <h1 id="hero-heading" className="hero-title">
              Pre-trade security firewall for Solana swaps
            </h1>
            <p className="hero-lead">
              Inspect Token-2022 extensions, simulate exact-size Jupiter exits,
              and quarantine untrusted metadata via MCP or HTTP.
            </p>
            <div className="hero-actions">
              <a className="c-btn" href="#integrate">
                Add MCP server
              </a>
            </div>
            <p className="hero-trust">
              Non-custodial. No private keys or server-side signing.
            </p>
          </div>

          <div className="hero-art-frame">
            {imageFailed ? (
              <div className="hero-media-fallback">
                <GateFallbackMark />
                <span>Pre-sign inspection gate</span>
              </div>
            ) : (
              <img
                src="/media/carapace-gate.webp"
                width={1200}
                height={878}
                alt="Carapace matte-black pre-trade firewall gate inspecting a crystal token payload"
                className="hero-media-img"
                fetchPriority="high"
                onError={() => setImageFailed(true)}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
