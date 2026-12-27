import { type KeyboardEvent, type ReactElement, useRef } from 'react';
import { USDC_INPUT_MINT } from '../lib/format.js';
import { getDefaultReplaySnapshot } from '../lib/replay-data.js';
import type { IntegrationTab } from '../lib/url-state.js';
import { useCopyFeedback } from '../lib/use-copy-feedback.js';
import { CheckIcon, CopyIcon } from './Icons.js';

const TABS: readonly {
  readonly id: IntegrationTab;
  readonly label: string;
}[] = [
  { id: 'mcp', label: 'MCP' },
  { id: 'curl', label: 'HTTP cURL' },
  { id: 'json', label: 'JSON verdict' },
];

interface AgentSetupProps {
  readonly activeTab: IntegrationTab;
  readonly onTabChange: (tab: IntegrationTab) => void;
}

export function AgentSetup({
  activeTab,
  onTabChange,
}: AgentSetupProps): ReactElement {
  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://carapace-one.vercel.app';
  const bern = getDefaultReplaySnapshot();

  const snippets: Readonly<Record<IntegrationTab, string>> = {
    mcp: `claude mcp add carapace --transport http ${origin}/mcp`,
    curl: `curl -sS '${origin}/api/v1/guard/solana' \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify({
    mint: bern.mint,
    inputMint: USDC_INPUT_MINT,
    amountAtomic: '100000000',
    mode: 'live',
    explain: false,
  })}'`,
    json: JSON.stringify(
      {
        symbol: bern.symbol,
        verdict: bern.verdict,
        riskScore: bern.riskScore,
        reasonCodes: bern.reasonCodes,
        roundTripLossBps: bern.telemetry.jupiterSimulation.roundTripLossBps,
        llmCostUsd: bern.narrative.llmTelemetry.estimatedCostUsd,
        auditHash: bern.auditHash,
      },
      null,
      2,
    ),
  };

  const { copied, copyFailed, copyTip, copy, reset } = useCopyFeedback();
  const tabRefs = useRef<Partial<Record<IntegrationTab, HTMLButtonElement>>>(
    {},
  );

  const handleSelectTab = (next: IntegrationTab): void => {
    onTabChange(next);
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
      <div className="container integrate-grid">
        <div className="integrate-copy">
          <h2
            id="integrate-heading"
            className="section-title section-title--dark"
          >
            Integrate via MCP or HTTP
          </h2>
          <p className="integrate-lead">
            Connect over Streamable HTTP MCP or call the stateless REST endpoint
            before any signing request.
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
            <div className="terminal-tools">
              <code>carapace_guard_solana</code>
              <code>carapace_build_safe_swap</code>
            </div>
            <code className="terminal-endpoint">{origin}/mcp</code>
          </div>
        </div>
      </div>
    </section>
  );
}
