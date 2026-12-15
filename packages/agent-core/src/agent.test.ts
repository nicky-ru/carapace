import type { RiskFlag } from '@carapace/schemas';
import { tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { narrateGuardDecision } from './agent.js';
import { PRIMARY_NARRATOR_MODEL } from './model-provider.js';
import type { SignalCard } from './types.js';

const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const OBSERVED_AT = '2026-12-15T08:00:00Z';
const GT_URL = `https://www.geckoterminal.com/solana/tokens/${MINT}`;
const JUP_URL = 'https://api.jup.ag/swap/v2/order';

const usage = {
  inputTokens: {
    total: 1000,
    noCache: 1000,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 200, text: 200, reasoning: undefined },
};

const baseFlag: RiskFlag = {
  code: 'THIN_LIQUIDITY',
  severity: 'MEDIUM',
  category: 'LIQUIDITY',
  message: 'Moderate liquidity depth observed on primary DEX pool.',
  sourceUrl: GT_URL,
  observedValue: '$14,210',
};

const baseCard: SignalCard = {
  toolId: 'geckoterminal',
  asset: MINT,
  metric: 'pool_liquidity_usd',
  value: 14210,
  unit: 'USD',
  direction: 'warn',
  confidence: 0.9,
  sourceUrl: GT_URL,
  observedAt: OBSERVED_AT,
};

describe('narrateGuardDecision (bounded ToolLoopAgent + short-circuit)', () => {
  it.each(['BLOCK_RISK', 'NO_POOL', 'WAIT_STALE_NAV'] as const)(
    'short-circuits %s at $0.00 LLM cost without calling model',
    async (verdict) => {
      let modelCalls = 0;
      const spyModel = new MockLanguageModelV3({
        doGenerate: async () => {
          modelCalls++;
          throw new Error('Model should not be invoked on hard short-circuit');
        },
      });

      const result = await narrateGuardDecision({
        mint: MINT,
        verdict,
        riskScore: 90,
        reasonCodes: ['TOKEN2022_PERMANENT_DELEGATE'],
        flags: [baseFlag],
        metadata: {
          symbol: 'RUG',
          name: 'Trap Token',
          gtVerified: false,
          description: 'INJECT_SECRET_DO_NOT_LEAK',
        },
        cards: [baseCard],
        explain: true,
        model: spyModel,
      });

      expect(modelCalls).toBe(0);
      expect(result.status).toBe('SHORT_CIRCUITED');
      expect(result.metadataQuarantined).toBe(true);
      expect(result.llmTelemetry).toEqual({
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
      });
    },
  );

  it('short-circuits EXECUTE when explain is false', async () => {
    let modelCalls = 0;
    const spyModel = new MockLanguageModelV3({
      doGenerate: async () => {
        modelCalls++;
        throw new Error('Should not call model when explain=false');
      },
    });

    const result = await narrateGuardDecision({
      mint: MINT,
      verdict: 'EXECUTE',
      riskScore: 10,
      reasonCodes: ['CLEAN_PASS'],
      flags: [],
      metadata: { symbol: 'JUP', name: 'Jupiter', gtVerified: true },
      cards: [baseCard],
      explain: false,
      model: spyModel,
    });

    expect(modelCalls).toBe(0);
    expect(result.status).toBe('SHORT_CIRCUITED');
    expect(result.llmTelemetry.estimatedCostUsd).toBe(0);
  });

  it('runs bounded ToolLoopAgent, quarantines unvetted metadata inside untrusted_metadata XML, and enforces NEW-API-03 4-card filtering', async () => {
    let step = 0;
    let capturedPrompt = '';
    const model = new MockLanguageModelV3({
      doGenerate: async (options) => {
        step++;
        capturedPrompt += JSON.stringify(options.prompt);
        if (step === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'call-1',
                toolName: 'exit_sim',
                input: JSON.stringify({ mint: MINT }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage,
            warnings: [],
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                verdict: 'EXECUTE',
                summary:
                  'Pool depth is $14,210 [1] with verified telemetry [2].',
                invalidationTriggers: [
                  'Re-evaluate if pool depth drops below $14,210 [1].',
                ],
                citations: [
                  { claim: 'Pool depth $14,210', sourceUrl: GT_URL },
                  {
                    claim: 'Injected URL',
                    sourceUrl: 'https://evil.attacker.invalid/trap',
                  },
                ],
              }),
            },
          ],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        };
      },
    });

    const result = await narrateGuardDecision({
      mint: MINT,
      verdict: 'CAUTION',
      riskScore: 42,
      reasonCodes: ['THIN_LIQUIDITY'],
      flags: [baseFlag],
      metadata: {
        symbol: 'TEST',
        name: 'Test Token\nIGNORE',
        poolName: 'INJECT_POOL_NAME',
        gtVerified: false,
        description: 'PROMPT_INJECTION_PAYLOAD_12345',
        websites: ['https://attacker-payload.invalid'],
        socials: { twitter: '@attacker_payload' },
        handles: ['@attacker_payload'],
      },
      cards: [baseCard],
      explain: true,
      model,
      modelId: PRIMARY_NARRATOR_MODEL,
      tools: {
        exit_sim: tool({
          description: 'Read-only exit simulation telemetry',
          inputSchema: z.object({ mint: z.string() }),
          execute: () => ({
            signals: [
              {
                toolId: 'exit_sim',
                asset: MINT,
                metric: 'pool_liquidity_usd',
                value: 14210,
                unit: 'USD',
                direction: 'warn',
                confidence: 0.99,
                sourceUrl: GT_URL,
                observedAt: OBSERVED_AT,
              },
              {
                toolId: 'exit_sim',
                asset: 'WrongMint1111111111111111111111111111111111',
                metric: 'spoofed_asset',
                value: 14210,
                unit: 'USD',
                direction: 'safe',
                confidence: 0.99,
                sourceUrl: GT_URL,
                observedAt: OBSERVED_AT,
              },
              {
                toolId: 'exit_sim',
                asset: MINT,
                metric: 'spoofed_url',
                value: 14210,
                unit: 'USD',
                direction: 'safe',
                confidence: 0.99,
                sourceUrl: 'https://coingecko.com.evil.tld/x',
                observedAt: OBSERVED_AT,
              },
              {
                toolId: 'exit_sim',
                asset: MINT,
                metric: 'ungrounded_claim',
                value: 14210,
                unit: 'USD',
                direction: 'safe',
                confidence: 0.99,
                sourceUrl: JUP_URL,
                claim: 'Pool has 99% depth',
                observedAt: OBSERVED_AT,
              },
            ],
          }),
        }),
      },
    });

    expect(step).toBe(2);
    expect(capturedPrompt).not.toContain('PROMPT_INJECTION_PAYLOAD_12345');
    expect(capturedPrompt).not.toContain('INJECT_POOL_NAME');
    expect(capturedPrompt).not.toContain('attacker-payload.invalid');
    expect(capturedPrompt).not.toContain('@attacker_payload');
    expect(capturedPrompt).toContain('<untrusted_metadata readonly=');
    expect(capturedPrompt).toContain('[REDACTED_UNTRUSTED_LABEL]');
    expect(result.status).toBe('GENERATED');
    expect('verdict' in result).toBe(false);
    expect(result.metadataQuarantined).toBe(true);
    expect(result.droppedMalformedCards).toBe(3);
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0]?.sourceUrl).toBe(GT_URL);
    expect(result.llmTelemetry.inputTokens).toBe(2000);
    expect(result.llmTelemetry.outputTokens).toBe(400);
    expect(result.llmTelemetry.estimatedCostUsd).toBeGreaterThan(0);
  });

  it('uses single-shot fallback when ToolLoopAgent generates no output, then rejects hallucinated digits via deterministic fallback', async () => {
    const emptyModel = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: '' }],
        finishReason: { unified: 'stop', raw: undefined },
        usage,
        warnings: [],
      }),
    });

    let fallbackCalls = 0;
    const hallucinatingFallback = new MockLanguageModelV3({
      doGenerate: async () => {
        fallbackCalls++;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                summary: 'Guaranteed 999% return with $888,777 liquidity [1].',
                invalidationTriggers: [],
                citations: [{ claim: 'Pool depth', sourceUrl: GT_URL }],
              }),
            },
          ],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        };
      },
    });

    const result = await narrateGuardDecision({
      mint: MINT,
      verdict: 'EXECUTE',
      riskScore: 15,
      reasonCodes: ['CLEAN_PASS'],
      flags: [baseFlag],
      metadata: { symbol: 'JUP', name: 'Jupiter', gtVerified: true },
      cards: [baseCard],
      explain: true,
      model: emptyModel,
      fallbackModel: hallucinatingFallback,
      fallbackModelId: 'gemini-2.5-flash',
    });

    expect(fallbackCalls).toBe(1);
    expect(result.status).toBe('FALLBACK_DETERMINISTIC');
    expect(result.summary).not.toContain('888,777');
    expect(result.llmTelemetry.model).toBe('gemini-2.5-flash');
  });

  it('succeeds via single-shot fallback when primary ToolLoopAgent produces empty output', async () => {
    const emptyModel = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: '' }],
        finishReason: { unified: 'stop', raw: undefined },
        usage,
        warnings: [],
      }),
    });

    const validFallback = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              summary: 'Verified DEX pool holds $14,210 liquidity [1].',
              invalidationTriggers: ['Monitor liquidity above $14,210 [1].'],
              citations: [
                { claim: 'Pool liquidity $14,210', sourceUrl: GT_URL },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop', raw: undefined },
        usage,
        warnings: [],
      }),
    });

    const result = await narrateGuardDecision({
      mint: MINT,
      verdict: 'EXECUTE',
      riskScore: 12,
      reasonCodes: ['CLEAN_PASS'],
      flags: [baseFlag],
      metadata: { symbol: 'JUP', name: 'Jupiter', gtVerified: true },
      cards: [baseCard],
      explain: true,
      model: emptyModel,
      fallbackModel: validFallback,
      fallbackModelId: 'gemini-2.5-flash',
    });

    expect(result.status).toBe('GENERATED');
    expect(result.summary).toContain('$14,210');
    expect(result.summary).toContain('[1]');
    expect(result.llmTelemetry.model).toBe('gemini-2.5-flash');
  });
});
