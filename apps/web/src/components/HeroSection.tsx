import { type ReactElement, useState } from 'react';
import { GateFallbackMark } from './Icons.js';

export function HeroSection(): ReactElement {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <section id="top" className="hero-section" aria-labelledby="hero-heading">
      <div className="container">
        <div className="hero-grid">
          <div className="hero-copy">
            <span className="eyebrow">
              NON-CUSTODIAL PRE-TRADE SECURITY · SOLANA
            </span>
            <h1 id="hero-heading" className="hero-title">
              YOUR AGENT CAN BUY IT.
              <br />
              CAN IT SELL IT?
            </h1>
            <p className="hero-lead">
              Carapace checks whether an autonomous Solana agent should proceed
              with a swap before it risks real money. Token-2022 extensions,
              exact-size Jupiter exit simulation, and prompt-injection
              quarantine—via MCP or HTTP.
            </p>
            <div className="hero-actions">
              <a className="c-btn c-btn-primary" href="#guard">
                Inspect a Token →
              </a>
              <a className="c-btn" href="#integrate">
                Add MCP Server
              </a>
            </div>
            <p className="hero-trust">
              No custody · No private keys · No server-side signing · MIT Open
              Core
            </p>
          </div>

          <div className="hero-art-frame">
            <div className="hero-art-content">
              <div className="hero-media-wrap">
                {imageFailed ? (
                  <div className="hero-media-fallback">
                    <GateFallbackMark />
                    <span className="eyebrow eyebrow--dark">
                      PRE-SIGN INSPECTION GATE
                    </span>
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
              <div className="hero-telemetry-bar">
                <span>
                  <strong>01 INSPECT</strong> → <strong>02 VERIFY</strong> →{' '}
                  <strong>03 INFORM</strong>
                </span>
                <span>$0.00 LLM SHORT-CIRCUIT</span>
              </div>
            </div>
            <div className="calibration-rail" aria-hidden="true" />
          </div>
        </div>
      </div>
    </section>
  );
}
