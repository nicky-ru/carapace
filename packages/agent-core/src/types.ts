import type {
  CitationLink,
  FlagSeverity,
  GuardVerdict,
  RiskFlag,
} from '@carapace/schemas';

export const AGENT_CORE_VERSION = '0.2.0';

export interface SignalCard {
  readonly toolId: string;
  readonly asset: string;
  readonly metric: string;
  readonly value: string | number;
  readonly unit: string;
  readonly direction: 'safe' | 'warn' | 'risk' | 'neutral';
  readonly confidence: number;
  readonly sourceUrl: string;
  readonly relatedSourceUrls?: readonly string[];
  readonly claim?: string | undefined;
  readonly observedAt: string;
}

export interface SignalCollector<Context> {
  readonly id: string;
  collect(
    context: Context,
  ): Promise<readonly SignalCard[]> | readonly SignalCard[];
}

export interface ScoringPolicyInput {
  readonly asset: string;
  readonly flags: readonly RiskFlag[];
  readonly baseRiskScore: number;
}

export interface ScoringPolicyOutput {
  readonly riskScore: number;
  readonly verdictOverride?: GuardVerdict;
}

export interface ScoringPolicyPort {
  readonly name: string;
  evaluate(input: ScoringPolicyInput): ScoringPolicyOutput;
}

export const OSS_BASELINE_SCORING_POLICY: ScoringPolicyPort = {
  name: 'OSS_BASELINE_RULESET',
  evaluate: ({ baseRiskScore }) => ({
    riskScore: Math.max(0, Math.min(100, Math.round(baseRiskScore))),
  }),
};

export interface ThreatIntelHit {
  readonly source: string;
  readonly reasonCode: string;
  readonly severity: FlagSeverity;
  readonly detail: string;
}

export interface ThreatIntelPort {
  readonly name: string;
  lookup(subject: {
    readonly chain: string;
    readonly address: string;
  }): Promise<{ readonly hits: readonly ThreatIntelHit[] }>;
}

export const NOOP_THREAT_INTEL: ThreatIntelPort = {
  name: 'NOOP_THREAT_INTEL',
  async lookup() {
    return { hits: [] };
  },
};

export interface PaymentGateCheckInput {
  readonly route: string;
  readonly clientIp?: string;
}

export interface PaymentGateResult {
  readonly allowed: boolean;
  readonly mode: 'FREE_PASS' | 'CREDITS' | 'X402';
  readonly chargeUsd: number;
}

export interface PaymentGatePort {
  readonly name: string;
  authorize(input: PaymentGateCheckInput): Promise<PaymentGateResult>;
}

export const FREE_PASS_PAYMENT_GATE: PaymentGatePort = {
  name: 'FREE_PASS_PAYMENT_GATE',
  async authorize() {
    return { allowed: true, mode: 'FREE_PASS', chargeUsd: 0 };
  },
};

export interface GuardNarrativeResult {
  readonly status: 'SHORT_CIRCUITED' | 'GENERATED' | 'FALLBACK_DETERMINISTIC';
  readonly summary: string | null;
  readonly invalidationTriggers: readonly string[];
  readonly citations: readonly CitationLink[];
  readonly droppedMalformedCards: number;
  readonly metadataQuarantined: boolean;
  readonly llmTelemetry: {
    readonly model: string | null;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly estimatedCostUsd: number;
  };
}
