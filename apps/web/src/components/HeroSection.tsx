import { type ReactElement, useState } from 'react';
import { GateFallbackMark } from './Icons.js';

export function HeroSection(): ReactElement {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <section id="top" className="hero-section" aria-labelledby="hero-heading">
      <div className="container">
        <div className="hero-grid">
          <div className="hero-copy">
            <span className="eyebrow">NON-CUSTODIAL · SOLANA XSTOCKS</span>
            <h1 id="hero-heading" className="hero-title">
              Pre-sign security for tokenized stocks and ETFs.
            </h1>
            <p className="hero-lead">
              Verify the issuer and mint, compare prices with the underlying
              equity, and simulate an exit for your exact trade size before your
              agent signs a Solana swap.
            </p>
            <div className="hero-actions">
              <a className="c-btn c-btn-primary" href="#guard">
                Inspect an Asset →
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
                    alt="A matte-black Carapace gate inspecting a crystal token before signing"
                    className="hero-media-img"
                    fetchPriority="high"
                    onError={() => setImageFailed(true)}
                  />
                )}
              </div>
              <div className="hero-telemetry-bar">
                <span>
                  <strong>01 IDENTIFY</strong> → <strong>02 COMPARE</strong> →{' '}
                  <strong>03 DECIDE</strong>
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
