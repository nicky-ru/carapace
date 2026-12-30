import { type KeyboardEvent, type ReactElement, useRef, useState } from 'react';
import { USDC_INPUT_MINT } from '../lib/format.js';
import { getDefaultReplaySnapshot } from '../lib/replay-data.js';
import { useCopyFeedback } from '../lib/use-copy-feedback.js';
import { CheckIcon, CopyIcon } from './Icons.js';

type IntegrationTab = 'mcp' | 'curl' | 'json';

const TABS: readonly {
  readonly id: IntegrationTab;
  readonly label: string;
}[] = [
  { id: 'mcp', label: 'MCP' },
  { id: 'curl', label: 'HTTP cURL' },
  { id: 'json', label: 'Dec 15 API replay (excerpt)' },
];

export function AgentSetup(): ReactElement {
  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://carapace-one.vercel.app';
  const nvdax = getDefaultReplaySnapshot();

  const snippets: Readonly<Record<IntegrationTab, string>> = {
    mcp: `claude mcp add carapace --transport http ${origin}/mcp`,
    curl: `curl -sS '${origin}/api/v1/guard/solana' \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify({
    mint: nvdax.mint,
    inputMint: USDC_INPUT_MINT,
    amountAtomic: '100000000',
    mode: 'live',
    explain: false,
  })}'`,
    json: JSON.stringify(
      {
        schemaVersion: nvdax.schemaVersion,
        dataMode: nvdax.dataMode,
        recordedAt: nvdax.recordedAt,
        mint: nvdax.mint,
        symbol: nvdax.symbol,
        verdict: nvdax.verdict,
        riskScore: nvdax.riskScore,
        reasonCodes: nvdax.reasonCodes,
        telemetry: {
          issuerVerification: nvdax.telemetry.issuerVerification,
          xstockPeg: nvdax.telemetry.xstockPeg,
          jupiterSimulation: nvdax.telemetry.jupiterSimulation,
        },
        narrative: { llmTelemetry: nvdax.narrative.llmTelemetry },
        auditHash: nvdax.auditHash,
      },
      null,
      2,
    ),
  };

  const [activeTab, setActiveTab] = useState<IntegrationTab>('mcp');
  const { copied, copyFailed, copyTip, copy, reset } = useCopyFeedback();
  const tabRefs = useRef<Partial<Record<IntegrationTab, HTMLButtonElement>>>(
    {},
  );

  const handleSelectTab = (next: IntegrationTab): void => {
    setActiveTab(next);
    reset();
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    let targetIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      targetIndex = (index + 1) % TABS.length;
    } else if (event.key === 'ArrowLeft') {
      targetIndex = (index - 1 + TABS.length) % TABS.length;
    } else if (event.key === 'Home') {
      targetIndex = 0;
    } else if (event.key === 'End') {
      targetIndex = TABS.length - 1;
    }
    if (targetIndex === null) return;
    event.preventDefault();
    const targetTab = TABS[targetIndex];
    if (!targetTab) return;
    handleSelectTab(targetTab.id);
    tabRefs.current[targetTab.id]?.focus();
  };

  const handleCopy = async (): Promise<void> => {
    await copy(snippets[activeTab]);
  };

  const activeLabel =
    TABS.find((item) => item.id === activeTab)?.label ?? 'MCP';

  return (
    <section
      id="integrate"
      className="obsidian-band"
      aria-labelledby="integrate-heading"
    >
      <div className="obsidian-band-inner">
        <div className="container integrate-grid">
          <div className="integrate-copy">
            <span className="eyebrow eyebrow--dark">
              AGENT INTEGRATION · ZERO API KEY
            </span>
            <h2
              id="integrate-heading"
              className="section-title section-title--dark"
            >
              BUILT FOR AGENTS.
              <br />
              VERIFIED BY HUMANS.
            </h2>
            <p className="integrate-lead">
              Check tokenized stock and ETF trades through MCP or HTTP. The live
              request checks NVDAx against USDC. The JSON excerpt shows an
              independent recorded example.
            </p>
            <div className="discovery-list">
              <a className="discovery-link" href="/llms.txt">
                /llms.txt ↗
              </a>
              <a className="discovery-link" href="/openapi.json">
                /openapi.json ↗
              </a>
              <a className="discovery-link" href="/SKILL.md">
                /SKILL.md ↗
              </a>
              <a
                className="discovery-link"
                href="/.well-known/agent-registration.json"
              >
                agent-registration.json ↗
              </a>
            </div>
          </div>

          <div className="terminal-frame">
            <div className="terminal-header">
              <div
                className="terminal-tabs"
                role="tablist"
                aria-label="Integration snippet format"
              >
                {TABS.map((tab, index) => {
                  const selected = tab.id === activeTab;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        if (el) {
                          tabRefs.current[tab.id] = el;
                        }
                      }}
                      id={`tab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`panel-${tab.id}`}
                      tabIndex={selected ? 0 : -1}
                      className="terminal-tab"
                      onClick={() => handleSelectTab(tab.id)}
                      onKeyDown={(event) => handleTabKeyDown(event, index)}
                    >
                      <span>{tab.label}</span>
                      {selected ? (
                        <span
                          className="spectrum-rule terminal-tab-underline"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="terminal-copy-cluster">
                <span className="c-copy-wrap">
                  <button
                    type="button"
                    className="terminal-copy-btn"
                    aria-label={`Copy ${activeLabel} snippet`}
                    onClick={() => {
                      void handleCopy();
                    }}
                  >
                    {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                    <span>Copy</span>
                  </button>
                  <span
                    className="c-copy-tip c-copy-tip--dark"
                    // biome-ignore lint/a11y/useSemanticElements: live status feedback bubble per copy-button pattern
                    role="status"
                    data-visible={copyTip.length > 0 ? 'true' : 'false'}
                    data-failed={copyFailed ? 'true' : 'false'}
                  >
                    {copyTip}
                  </span>
                </span>
              </div>
            </div>

            <div
              id={`panel-${activeTab}`}
              role="tabpanel"
              aria-labelledby={`tab-${activeTab}`}
            >
              <pre className="terminal-pre mono-tabular">
                <code>{snippets[activeTab]}</code>
              </pre>
            </div>

            <div className="terminal-footer">
              <span>
                Tools: carapace_guard_solana · carapace_build_safe_swap
              </span>
              <span>Endpoint: {origin}/mcp</span>
            </div>
          </div>
        </div>
      </div>
      <div className="calibration-rail" aria-hidden="true" />
    </section>
  );
}
