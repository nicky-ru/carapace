import type { CitationLink, GuardVerdict, RiskFlag } from '@carapace/schemas';
import {
  type GuardNarrativeResult,
  NOOP_THREAT_INTEL,
  OSS_BASELINE_SCORING_POLICY,
  type ScoringPolicyPort,
  type ThreatIntelPort,
} from './types.js';

export const SHORT_CIRCUIT_VERDICTS = new Set<GuardVerdict>([
  'BLOCK_RISK',
  'NO_POOL',
  'WAIT_STALE_NAV',
]);

export function shouldShortCircuitLlm(
  verdict: GuardVerdict,
  explain: boolean,
): boolean {
  return !explain || SHORT_CIRCUIT_VERDICTS.has(verdict);
}

function defaultTriggersForVerdict(
  verdict: GuardVerdict,
  flags: readonly RiskFlag[],
): string[] {
  switch (verdict) {
    case 'BLOCK_RISK':
      return flags.length > 0
        ? [
            `Blocked deterministically on ${flags.map((f) => f.code).join(', ')}.`,
          ]
        : ['Blocked deterministically by pre-sign policy gate.'];
    case 'NO_POOL':
      return ['No active DEX liquidity pool or Jupiter exit route found.'];
    case 'WAIT_STALE_NAV':
      return [
        'Re-evaluate once the equity reference feed is fresh (<= 900s), trading is unhalted, and DEX spread is within 150 bps.',
      ];
    case 'CAUTION':
      return [
        'Verify pool depth and slippage bounds before signing Safe-Route swap.',
      ];
    case 'EXECUTE':
      return [
        'Re-check if slippage or pool liquidity deteriorates prior to signing.',
      ];
  }
}

export interface DeterministicNarrativeInput {
  readonly verdict: GuardVerdict;
  readonly riskScore: number;
  readonly reasonCodes: readonly string[];
  readonly flags: readonly RiskFlag[];
  readonly droppedMalformedCards: number;
  readonly metadataQuarantined: boolean;
  readonly status: 'SHORT_CIRCUITED' | 'FALLBACK_DETERMINISTIC';
  readonly llmTelemetry?: GuardNarrativeResult['llmTelemetry'];
}

export function buildDeterministicNarrative(
  input: DeterministicNarrativeInput,
): GuardNarrativeResult {
  const citations: CitationLink[] = input.flags.map((flag, index) => ({
    claim: `[${index + 1}] ${flag.code}: ${flag.observedValue}`,
    sourceUrl: flag.sourceUrl,
  }));

  const flagSummary =
    input.flags.length > 0
      ? input.flags
          .map(
            (flag, index) =>
              `${flag.code} (${flag.observedValue}) [${index + 1}]`,
          )
          .join('; ')
      : input.reasonCodes.join(', ') || 'CLEAN_PASS';

  const summary =
    input.status === 'SHORT_CIRCUITED'
      ? `Deterministic gate returned ${input.verdict} (risk score ${input.riskScore}/100): ${flagSummary}.`
      : `Deterministic fallback summary for ${input.verdict} (risk score ${input.riskScore}/100): ${flagSummary}.`;

  return {
    status: input.status,
    summary,
    invalidationTriggers: defaultTriggersForVerdict(input.verdict, input.flags),
    citations,
    droppedMalformedCards: input.droppedMalformedCards,
    metadataQuarantined: input.metadataQuarantined,
    llmTelemetry: input.llmTelemetry ?? {
      model: null,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    },
  };
}

export interface PolicyEvaluationContext {
  readonly chain: string;
  readonly asset: string;
  readonly baseVerdict: GuardVerdict;
  readonly baseRiskScore: number;
  readonly flags: readonly RiskFlag[];
  readonly scoringPolicy?: ScoringPolicyPort;
  readonly threatIntel?: ThreatIntelPort;
}

export async function evaluatePolicyWithPorts(
  context: PolicyEvaluationContext,
): Promise<{
  readonly verdict: GuardVerdict;
  readonly riskScore: number;
  readonly threatHits: number;
}> {
  const scoringPolicy = context.scoringPolicy ?? OSS_BASELINE_SCORING_POLICY;
  const threatIntel = context.threatIntel ?? NOOP_THREAT_INTEL;

  const intel = await threatIntel.lookup({
    chain: context.chain,
    address: context.asset,
  });
  const policyOut = scoringPolicy.evaluate({
    asset: context.asset,
    flags: context.flags,
    baseRiskScore: context.baseRiskScore,
  });

  return {
    verdict: policyOut.verdictOverride ?? context.baseVerdict,
    riskScore: policyOut.riskScore,
    threatHits: intel.hits.length,
  };
}
