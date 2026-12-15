import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';

export const PRIMARY_NARRATOR_MODEL = 'gemini-2.5-flash-lite';
export const FALLBACK_NARRATOR_MODEL = 'gemini-2.5-flash';

export const ALLOWED_NARRATOR_MODELS = [
  PRIMARY_NARRATOR_MODEL,
  FALLBACK_NARRATOR_MODEL,
] as const;

export type AllowedNarratorModel = (typeof ALLOWED_NARRATOR_MODELS)[number];

const MODEL_PRICING_PER_1M_USD: Record<
  AllowedNarratorModel,
  { readonly inputUsd: number; readonly outputUsd: number }
> = {
  'gemini-2.5-flash-lite': { inputUsd: 0.1, outputUsd: 0.4 },
  'gemini-2.5-flash': { inputUsd: 0.3, outputUsd: 2.5 },
};

const BLOCKED_CLIFF_MODEL_RE = /3\.[68]/i;

export function assertAllowedNarratorModel(
  model: string,
): asserts model is AllowedNarratorModel {
  const normalized = model.trim();
  if (BLOCKED_CLIFF_MODEL_RE.test(normalized)) {
    throw new Error(
      `Rejected narrator model "${model}": Gemini 3.6/3.8 models are blocked due to the Jan 2027 2x pricing cliff. Use ${PRIMARY_NARRATOR_MODEL} or ${FALLBACK_NARRATOR_MODEL}.`,
    );
  }
  if (!(ALLOWED_NARRATOR_MODELS as readonly string[]).includes(normalized)) {
    throw new Error(
      `Unsupported narrator model "${model}". Allowed models: ${ALLOWED_NARRATOR_MODELS.join(', ')}.`,
    );
  }
}

export function estimateLlmCostUsd(
  model: string | null,
  inputTokens: number,
  outputTokens: number,
): number {
  if (!model) return 0;
  const pricing =
    MODEL_PRICING_PER_1M_USD[model as AllowedNarratorModel] ??
    MODEL_PRICING_PER_1M_USD[PRIMARY_NARRATOR_MODEL];
  const cost =
    (Math.max(0, inputTokens) * pricing.inputUsd +
      Math.max(0, outputTokens) * pricing.outputUsd) /
    1_000_000;
  return Number(cost.toFixed(8));
}

export function createGoogleNarratorModel(
  model: string,
  apiKey: string,
): LanguageModel {
  assertAllowedNarratorModel(model);
  if (!apiKey.trim()) {
    throw new Error('GOOGLE_GENERATIVE_AI_API_KEY is required');
  }
  return createGoogleGenerativeAI({ apiKey })(model);
}
