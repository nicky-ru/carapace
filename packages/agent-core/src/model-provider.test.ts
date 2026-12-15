import { describe, expect, it } from 'vitest';
import {
  FALLBACK_NARRATOR_MODEL,
  PRIMARY_NARRATOR_MODEL,
  assertAllowedNarratorModel,
  createGoogleNarratorModel,
  estimateLlmCostUsd,
} from './model-provider.js';

describe('model-provider (Gemini 2.5 Flash-Lite cliff pin)', () => {
  it('pins Gemini 2.5 Flash-Lite primary and 2.5 Flash fallback and computes token costs', () => {
    expect(PRIMARY_NARRATOR_MODEL).toBe('gemini-2.5-flash-lite');
    expect(FALLBACK_NARRATOR_MODEL).toBe('gemini-2.5-flash');

    const model = createGoogleNarratorModel(
      PRIMARY_NARRATOR_MODEL,
      'in-memory-test-key',
    );
    expect(model).toMatchObject({ modelId: 'gemini-2.5-flash-lite' });

    expect(estimateLlmCostUsd(PRIMARY_NARRATOR_MODEL, 3000, 600)).toBeCloseTo(
      0.00054,
      6,
    );
    expect(estimateLlmCostUsd(FALLBACK_NARRATOR_MODEL, 3000, 600)).toBeCloseTo(
      0.0024,
      6,
    );
    expect(estimateLlmCostUsd(null, 1000, 1000)).toBe(0);
  });

  it('rejects Gemini 3.6/3.8 models and empty API keys', () => {
    expect(() => assertAllowedNarratorModel('gemini-3.6-flash')).toThrow(
      /3\.6\/3\.8/,
    );
    expect(() => assertAllowedNarratorModel('gemini-3.8-flash')).toThrow(
      /3\.6\/3\.8/,
    );
    expect(() =>
      createGoogleNarratorModel(PRIMARY_NARRATOR_MODEL, '   '),
    ).toThrow(/required/i);
  });
});
