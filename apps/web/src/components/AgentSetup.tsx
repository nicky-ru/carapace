import { useState } from 'react';
import { getDefaultReplaySnapshot } from '../lib/replay-data.js';
import { ActionButton } from './ui/ActionButton.js';

export function AgentSetup() {
  const origin = window.location.origin;
  const instructions = {
    'For my agent': `Before proposing a Solana swap, follow ${origin}/SKILL.md. Confirm the exact mint and amount, then run a live Carapace check. Stop on BLOCK_RISK, NO_POOL, WAIT_STALE_NAV, recorded results or unavailable checks. Show the evidence and get explicit acknowledgement for CAUTION. Always ask for my approval before signing.`,
    MCP: `Add this Streamable HTTP server in your MCP client:
${origin}/mcp

Check a trade with carapace_guard_solana. Only after live review and approval, request an unsigned transaction with carapace_build_safe_swap.`,
    'REST API': `curl '${origin}/api/v1/guard/solana' -H 'Content-Type: application/json' -d '${JSON.stringify({ mint: getDefaultReplaySnapshot().mint, amountAtomic: '100000000', mode: 'live', explain: false })}'`,
  };
  const [tab, setTab] = useState<keyof typeof instructions>('For my agent');
  const [feedback, setFeedback] = useState('');
  return (
    <section id="setup" tabIndex={-1} aria-labelledby="setup-title">
      <div>
        <span className="eyebrow">Agent integration</span>
        <h2 id="setup-title">Give your agent the same checks.</h2>
        <p>
          Paste these instructions into your trading agent. No wallet or API key
          is required to check a trade.
        </p>
        <a className="setup-back c-btn" href="#token">
          ← Check a trade
        </a>
      </div>
      <div className="c-panel setup-box">
        <div className="actions">
          {(Object.keys(instructions) as (keyof typeof instructions)[]).map(
            (name) => (
              <ActionButton
                key={name}
                aria-pressed={name === tab}
                variant={name === tab ? 'active' : 'default'}
                onClick={() => {
                  setTab(name);
                  setFeedback('');
                }}
              >
                {name}
              </ActionButton>
            ),
          )}
        </div>
        <pre>{instructions[tab]}</pre>
        <div className="actions">
          <ActionButton
            variant="primary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(instructions[tab]);
                setFeedback('Copied');
              } catch {
                setFeedback('Select the text above to copy manually.');
              }
            }}
          >
            Copy {tab === 'REST API' ? 'request' : 'instructions'}
          </ActionButton>
          <a href={tab === 'REST API' ? '/openapi.json' : '/SKILL.md'}>
            Read the guide ↗
          </a>
          <output>{feedback}</output>
        </div>
      </div>
    </section>
  );
}
