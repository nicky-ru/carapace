import { ShieldIcon, WalletIcon } from './Icons.js';

export function HeaderBar() {
  return (
    <header className="c-header">
      <nav className="c-header-inner">
        <div className="c-header-left">
          <a className="c-brand" href="/">
            <img src="/brand/carapace-128.png" width={36} height={36} alt="" />
            <span className="c-wordmark">CARAPACE</span>
          </a>
          <details className="versions">
            <summary>v0.1 · Solana Guard</summary>
            <div className="c-panel">
              <strong>v0.1 · Available</strong>Solana tokens and xStocks
              <hr />
              <strong>v1.0 · Planned</strong>Additional networks
            </div>
          </details>
        </div>
        <div className="actions">
          <a href="/SKILL.md">Docs</a>
          <a className="c-btn c-btn-primary" href="#setup">
            Set up my agent ↘
          </a>
        </div>
      </nav>
    </header>
  );
}

export function Hero() {
  return (
    <section className="hero">
      <div>
        <span className="eyebrow">Security for trading agents</span>
        <h1>
          Your agent can buy it.
          <br />
          <span>Can it sell it?</span>
        </h1>
        <p>
          Carapace checks token permissions, liquidity and exit routes on Solana
          before your agent asks you to sign.
        </p>
        <div className="actions">
          <a className="c-btn c-btn-primary" href="#setup">
            Set up my agent ↘
          </a>
          <a href="#token">Try it yourself ↓</a>
        </div>
        <div className="trust">Free to use · Open source · Non-custodial</div>
      </div>
      <figure className="trace">
        <figcaption className="eyebrow">Recorded example · BERN</figcaption>
        <div>
          <span className="node">01</span>
          <span>
            Trading agent<strong>Buy $100 of BERN</strong>
          </span>
        </div>
        <div className="intercept">
          <span className="node">
            <ShieldIcon size={20} />
          </span>
          <span>
            Carapace<strong>Trade blocked</strong>The transfer fee can change.
            Exit costs are high.
          </span>
        </div>
        <div>
          <span className="node">
            <WalletIcon size={18} />
          </span>
          <span>
            Wallet<strong>Signature never requested</strong>
          </span>
        </div>
      </figure>
    </section>
  );
}
