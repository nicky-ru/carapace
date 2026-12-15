import type { CitationLink, GuardVerdict, RiskFlag } from '@carapace/schemas';
import {
  type LanguageModel,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  ToolLoopAgent,
  type ToolLoopAgentOnStepFinishCallback,
  type ToolSet,
  generateText,
  stepCountIs,
} from 'ai';
import { z } from 'zod';
import {
  collectAllowedNumericTokens,
  hasOnlyAllowedNumbers,
  isAllowedCitationUrl,
  sanitizeSignalCards,
  verifyZeroUncitedDigits,
} from './citations.js';
import { buildDeterministicNarrative, shouldShortCircuitLlm } from './gate.js';
import {
  PRIMARY_NARRATOR_MODEL,
  estimateLlmCostUsd,
} from './model-provider.js';
import {
  type QuarantinedTokenMetadata,
  type TokenMetadataInput,
  quarantineMetadata,
} from './quarantine.js';
import type { GuardNarrativeResult, SignalCard } from './types.js';

const narrativeOutputSchema = z.object({
  summary: z.string().min(1).max(600),
  invalidationTriggers: z.array(z.string().min(1).max(200)).max(5),
  citations: z.array(
    z.object({
      claim: z.string().min(1).max(200),
      sourceUrl: z.string().url(),
    }),
  ),
});
type NarrativeOutput = z.infer<typeof narrativeOutputSchema>;

const NARRATOR_INSTRUCTIONS = [
  'You are Carapace, a deterministic pre-sign security narrator.',
  'Never compute or alter the verdict or riskScore; explain only the supplied deterministic flags and SignalCards.',
  'Every number in summary or invalidationTriggers must match a supplied SignalCard or flag value and carry a [n] citation anchor with its exact sourceUrl.',
  'Never use promotional hype or custodial terms (deposit, vault, yield, stake, guaranteed, rug-proof).',
].join(' ');

export interface NarrativeTelemetryMetrics {
  readonly modelTurns: number;
  readonly toolCalls: number;
  readonly droppedMalformedCards: number;
  readonly metadataQuarantined: boolean;
  readonly shortCircuited: boolean;
  readonly usage: readonly LanguageModelUsage[];
}

export interface NarrateGuardDecisionInput {
  readonly mint: string;
  readonly verdict: GuardVerdict;
  readonly riskScore: number;
  readonly reasonCodes: readonly string[];
  readonly flags: readonly RiskFlag[];
  readonly metadata: TokenMetadataInput;
  readonly cards: readonly SignalCard[];
  readonly explain: boolean;
  readonly model: LanguageModel | null;
  readonly fallbackModel?: LanguageModel | undefined;
  readonly modelId?: string | undefined;
  readonly fallbackModelId?: string | undefined;
  readonly tools?: ToolSet | undefined;
  readonly allowedCitationHosts?: readonly string[] | undefined;
  readonly onMetrics?:
    | ((metrics: NarrativeTelemetryMetrics) => void)
    | undefined;
}

function buildNarratorPrompt(
  input: NarrateGuardDecisionInput,
  quarantined: QuarantinedTokenMetadata,
  validCards: readonly SignalCard[],
): string {
  const metadataPayload = quarantined.metadataQuarantined
    ? {
        symbol: quarantined.symbol,
        name: quarantined.name,
        poolName: null,
        gtVerified: false,
        metadataQuarantined: true,
      }
    : quarantined;

  const deterministicPayload = JSON.stringify({
    mint: input.mint,
    verdict: input.verdict,
    riskScore: input.riskScore,
    reasonCodes: input.reasonCodes,
    flags: input.flags,
    signals: validCards.map((card, index) => ({
      citationAnchor: `[${index + 1}]`,
      ...card,
    })),
  });

  return `${deterministicPayload}\n<untrusted_metadata readonly="true">${JSON.stringify(metadataPayload)}</untrusted_metadata>`;
}

function collectAllowedUrls(
  cards: readonly SignalCard[],
  flags: readonly RiskFlag[],
): Set<string> {
  const urls = new Set<string>();
  for (const card of cards) {
    urls.add(card.sourceUrl);
    for (const related of card.relatedSourceUrls ?? []) {
      urls.add(related);
    }
  }
  for (const flag of flags) {
    urls.add(flag.sourceUrl);
  }
  return urls;
}

function sanitizeNarrativeOutput(
  output: NarrativeOutput,
  validCards: readonly SignalCard[],
  input: NarrateGuardDecisionInput,
  droppedMalformedCards: number,
  metadataQuarantined: boolean,
  llmTelemetry: GuardNarrativeResult['llmTelemetry'],
): GuardNarrativeResult {
  const allowedNumbers = collectAllowedNumericTokens(validCards, [
    String(input.riskScore),
    '100',
    ...input.flags.map((flag) => flag.observedValue),
  ]);

  const allowedUrls = collectAllowedUrls(validCards, input.flags);
  const cleanCitations: CitationLink[] = output.citations.filter(
    (citation) =>
      allowedUrls.has(citation.sourceUrl) &&
      isAllowedCitationUrl(citation.sourceUrl, input.allowedCitationHosts) &&
      hasOnlyAllowedNumbers(citation.claim, allowedNumbers),
  );

  const summaryCheck = verifyZeroUncitedDigits(output.summary, allowedNumbers);
  if (!summaryCheck.ok) {
    return buildDeterministicNarrative({
      verdict: input.verdict,
      riskScore: input.riskScore,
      reasonCodes: input.reasonCodes,
      flags: input.flags,
      droppedMalformedCards,
      metadataQuarantined,
      status: 'FALLBACK_DETERMINISTIC',
      llmTelemetry,
    });
  }

  const cleanTriggers = output.invalidationTriggers.filter(
    (trigger) => verifyZeroUncitedDigits(trigger, allowedNumbers).ok,
  );

  return {
    status: 'GENERATED',
    summary: output.summary,
    invalidationTriggers: cleanTriggers,
    citations: cleanCitations,
    droppedMalformedCards,
    metadataQuarantined,
    llmTelemetry,
  };
}

function extractRawSignalsFromToolOutput(output: unknown): readonly unknown[] {
  if (
    !output ||
    typeof output !== 'object' ||
    !('signals' in output) ||
    !Array.isArray(output.signals)
  ) {
    return [];
  }
  return output.signals;
}

export async function narrateGuardDecision(
  input: NarrateGuardDecisionInput,
): Promise<GuardNarrativeResult> {
  const quarantined = quarantineMetadata(input.metadata);
  const sanitizedInput = sanitizeSignalCards(input.cards, {
    expectedAsset: input.mint,
    allowedHosts: input.allowedCitationHosts,
  });

  let droppedMalformedCards = sanitizedInput.droppedCount;
  const validCards: SignalCard[] = [...sanitizedInput.validCards];
  const deterministicAllowedNumbers = collectAllowedNumericTokens(validCards, [
    String(input.riskScore),
    '100',
    ...input.flags.map((flag) => flag.observedValue),
  ]);

  if (shouldShortCircuitLlm(input.verdict, input.explain) || !input.model) {
    input.onMetrics?.({
      modelTurns: 0,
      toolCalls: 0,
      droppedMalformedCards,
      metadataQuarantined: quarantined.metadataQuarantined,
      shortCircuited: true,
      usage: [],
    });
    return buildDeterministicNarrative({
      verdict: input.verdict,
      riskScore: input.riskScore,
      reasonCodes: input.reasonCodes,
      flags: input.flags,
      droppedMalformedCards,
      metadataQuarantined: quarantined.metadataQuarantined,
      status: 'SHORT_CIRCUITED',
    });
  }

  const usageHistory: LanguageModelUsage[] = [];
  let modelTurns = 0;
  let toolCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let activeModelId = input.modelId ?? PRIMARY_NARRATOR_MODEL;

  const onStepFinish: ToolLoopAgentOnStepFinishCallback<ToolSet> = (step) => {
    modelTurns++;
    usageHistory.push(step.usage);
    inputTokens += step.usage.inputTokens ?? 0;
    outputTokens += step.usage.outputTokens ?? 0;

    for (const call of step.toolCalls) {
      toolCalls++;
      const result = step.toolResults.find(
        (item) => item.toolCallId === call.toolCallId,
      );
      const rawSignals = extractRawSignalsFromToolOutput(result?.output);
      if (rawSignals.length > 0) {
        const checked = sanitizeSignalCards(rawSignals, {
          expectedAsset: input.mint,
          expectedToolId: call.toolName,
          allowedHosts: input.allowedCitationHosts,
          allowedNumericTokens: deterministicAllowedNumbers,
        });
        droppedMalformedCards += checked.droppedCount;
        validCards.push(...checked.validCards);
      }
    }
  };

  const output = Output.object({ schema: narrativeOutputSchema });
  const initialPrompt = buildNarratorPrompt(input, quarantined, validCards);
  let generated: NarrativeOutput | null = null;

  try {
    const agent = new ToolLoopAgent({
      model: input.model,
      instructions: NARRATOR_INSTRUCTIONS,
      tools: input.tools ?? {},
      maxRetries: 0,
      stopWhen: stepCountIs(3),
      output,
      onStepFinish,
    });

    try {
      generated = (
        await agent.generate({
          prompt: initialPrompt,
          abortSignal: AbortSignal.timeout(20_000),
        })
      ).output;
    } catch (primaryError) {
      if (
        !NoOutputGeneratedError.isInstance(primaryError) &&
        !NoObjectGeneratedError.isInstance(primaryError)
      ) {
        throw primaryError;
      }

      const fallbackModel = input.fallbackModel ?? input.model;
      if (input.fallbackModel && input.fallbackModelId) {
        activeModelId = input.fallbackModelId;
      }
      const fallbackPrompt = buildNarratorPrompt(
        input,
        quarantined,
        validCards,
      );
      generated = (
        await generateText({
          model: fallbackModel,
          system: NARRATOR_INSTRUCTIONS,
          output,
          maxRetries: 0,
          onStepFinish,
          abortSignal: AbortSignal.timeout(15_000),
          prompt: fallbackPrompt,
        })
      ).output;
    }
  } catch {
    generated = null;
  } finally {
    input.onMetrics?.({
      modelTurns,
      toolCalls,
      droppedMalformedCards,
      metadataQuarantined: quarantined.metadataQuarantined,
      shortCircuited: false,
      usage: usageHistory,
    });
  }

  const llmTelemetry: GuardNarrativeResult['llmTelemetry'] = {
    model: activeModelId,
    inputTokens,
    outputTokens,
    estimatedCostUsd: estimateLlmCostUsd(
      activeModelId,
      inputTokens,
      outputTokens,
    ),
  };

  if (!generated) {
    return buildDeterministicNarrative({
      verdict: input.verdict,
      riskScore: input.riskScore,
      reasonCodes: input.reasonCodes,
      flags: input.flags,
      droppedMalformedCards,
      metadataQuarantined: quarantined.metadataQuarantined,
      status: 'FALLBACK_DETERMINISTIC',
      llmTelemetry,
    });
  }

  return sanitizeNarrativeOutput(
    generated,
    validCards,
    input,
    droppedMalformedCards,
    quarantined.metadataQuarantined,
    llmTelemetry,
  );
}
