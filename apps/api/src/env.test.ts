import { USDC_MINT, WSOL_MINT } from '@carapace/schemas';
import { describe, expect, it } from 'vitest';
import {
  createSolanaGuardServiceFromEnv,
  parseApiEnv,
  resolveApiDataMode,
} from './env.js';

const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';

describe('parseApiEnv', () => {
  it('applies .env.example defaults when environment variables are unset or empty strings', () => {
    const fromEmptyObj = parseApiEnv({});
    expect(fromEmptyObj).toEqual({
      PORT: 3001,
      PUBLIC_BASE_URL: 'http://localhost:3001',
      TRUST_PROXY_HOPS: 1,
      COINGECKO_MODE: 'auto',
      COINGECKO_PRO_API_KEY: undefined,
      COINGECKO_DEMO_API_KEY: undefined,
      SOLANA_RPC_URL: 'https://api.mainnet-beta.solana.com',
      JUPITER_API_KEY: undefined,
      DIA_LUMINA_ENABLED: true,
      XSTOCKS_ISSUER_QUOTE_FALLBACK: true,
      EQUITY_REF_TIMEOUT_MS: 2200,
      GOOGLE_GENERATIVE_AI_API_KEY: undefined,
      CARAPACE_V1_SIMULATION_DIAGNOSTICS: false,
      CARAPACE_HACKATHON_FEE_ZERO: true,
      CARAPACE_FEE_BPS_TIER_CORE: 10,
      CARAPACE_FEE_BPS_TIER_LONGTAIL: 15,
      CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS: 1_000_000,
      CARAPACE_JUPITER_FEE_ACCOUNT_USDC: undefined,
      CARAPACE_JUPITER_FEE_ACCOUNT_WSOL: undefined,
    });

    const fromTemplateStrings = parseApiEnv({
      PORT: '3001',
      PUBLIC_BASE_URL: 'http://localhost:3001/',
      TRUST_PROXY_HOPS: '1',
      COINGECKO_MODE: 'auto',
      COINGECKO_PRO_API_KEY: '',
      COINGECKO_DEMO_API_KEY: '',
      SOLANA_RPC_URL: '',
      JUPITER_API_KEY: '   ',
      DIA_LUMINA_ENABLED: 'true',
      XSTOCKS_ISSUER_QUOTE_FALLBACK: 'true',
      EQUITY_REF_TIMEOUT_MS: '2200',
      GOOGLE_GENERATIVE_AI_API_KEY: '',
      CARAPACE_HACKATHON_FEE_ZERO: 'true',
      CARAPACE_FEE_BPS_TIER_CORE: '10',
      CARAPACE_FEE_BPS_TIER_LONGTAIL: '15',
      CARAPACE_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS: '1000000',
      CARAPACE_JUPITER_FEE_ACCOUNT_USDC: '',
      CARAPACE_JUPITER_FEE_ACCOUNT_WSOL: '',
    });
    expect(fromTemplateStrings).toEqual(fromEmptyObj);
  });

  it('parses valid explicit overrides including TRUST_PROXY_HOPS=0, fees, and fee accounts', () => {
    const parsed = parseApiEnv({
      PORT: '4000',
      PUBLIC_BASE_URL: 'https://api.carapace.example/',
      TRUST_PROXY_HOPS: '0',
      COINGECKO_MODE: 'analyst',
      COINGECKO_PRO_API_KEY: 'cg-pro-test-placeholder',
      COINGECKO_DEMO_API_KEY: 'cg-demo-test-placeholder',
      SOLANA_RPC_URL: 'https://rpc.example.com',
      JUPITER_API_KEY: 'jup-test-placeholder',
      DIA_LUMINA_ENABLED: 'false',
      XSTOCKS_ISSUER_QUOTE_FALLBACK: 'false',
      EQUITY_REF_TIMEOUT_MS: '3500',
      GOOGLE_GENERATIVE_AI_API_KEY: 'gem-test-placeholder',
      CARAPACE_V1_SIMULATION_DIAGNOSTICS: 'true',
      CARAPACE_HACKATHON_FEE_ZERO: 'false',
      CARAPACE_FEE_BPS_TIER_CORE: '10',
      CARAPACE_FEE_BPS_TIER_LONGTAIL: '15',
      CARAPACE_JUPITER_FEE_ACCOUNT_USDC: USDC_MINT,
      CARAPACE_JUPITER_FEE_ACCOUNT_WSOL: WSOL_MINT,
    });

    expect(parsed.PORT).toBe(4000);
    expect(parsed.PUBLIC_BASE_URL).toBe('https://api.carapace.example');
    expect(parsed.TRUST_PROXY_HOPS).toBe(0);
    expect(parsed.COINGECKO_MODE).toBe('analyst');
    expect(parsed.DIA_LUMINA_ENABLED).toBe(false);
    expect(parsed.XSTOCKS_ISSUER_QUOTE_FALLBACK).toBe(false);
    expect(parsed.EQUITY_REF_TIMEOUT_MS).toBe(3500);
    expect(parsed.CARAPACE_V1_SIMULATION_DIAGNOSTICS).toBe(true);
    expect(parsed.CARAPACE_HACKATHON_FEE_ZERO).toBe(false);
    expect(parsed.CARAPACE_JUPITER_FEE_ACCOUNT_USDC).toBe(USDC_MINT);
    expect(parsed.CARAPACE_JUPITER_FEE_ACCOUNT_WSOL).toBe(WSOL_MINT);
    expect(resolveApiDataMode(parsed)).toBe('LIVE');
  });

  it('fails closed on invalid ports, URLs, modes, booleans, fee bps, or Solana pubkeys', () => {
    expect(() => parseApiEnv({ PORT: '0' })).toThrow();
    expect(() => parseApiEnv({ PORT: '70000' })).toThrow();
    expect(() => parseApiEnv({ PORT: 'abc' })).toThrow();
    expect(() => parseApiEnv({ PORT: '3001.5' })).toThrow();

    expect(() => parseApiEnv({ PUBLIC_BASE_URL: 'not-a-url' })).toThrow();
    expect(() =>
      parseApiEnv({ PUBLIC_BASE_URL: 'ftp://example.com' }),
    ).toThrow();
    expect(() => parseApiEnv({ SOLANA_RPC_URL: 'ws://invalid' })).toThrow();

    expect(() => parseApiEnv({ TRUST_PROXY_HOPS: '-1' })).toThrow();
    expect(() => parseApiEnv({ TRUST_PROXY_HOPS: 'many' })).toThrow();
    expect(() => parseApiEnv({ COINGECKO_MODE: 'mainnet' })).toThrow();
    expect(() => parseApiEnv({ DIA_LUMINA_ENABLED: 'maybe' })).toThrow();
    expect(() =>
      parseApiEnv({ XSTOCKS_ISSUER_QUOTE_FALLBACK: 'maybe' }),
    ).toThrow();
    expect(() => parseApiEnv({ EQUITY_REF_TIMEOUT_MS: '249' })).toThrow();
    expect(() => parseApiEnv({ EQUITY_REF_TIMEOUT_MS: '10001' })).toThrow();
    expect(() =>
      parseApiEnv({ CARAPACE_HACKATHON_FEE_ZERO: 'maybe' }),
    ).toThrow();
    expect(() => parseApiEnv({ CARAPACE_FEE_BPS_TIER_CORE: '101' })).toThrow();
    expect(() =>
      parseApiEnv({ CARAPACE_FEE_BPS_TIER_LONGTAIL: '-1' }),
    ).toThrow();
    expect(() =>
      parseApiEnv({ CARAPACE_JUPITER_FEE_ACCOUNT_USDC: 'invalid-pubkey' }),
    ).toThrow();
    expect(() =>
      parseApiEnv({ CARAPACE_JUPITER_FEE_ACCOUNT_WSOL: '0x1234' }),
    ).toThrow();
  });

  it('resolves dataMode and constructs SolanaGuardService cleanly without network calls', async () => {
    expect(resolveApiDataMode(parseApiEnv({ COINGECKO_MODE: 'replay' }))).toBe(
      'RECORDED_REPLAY',
    );
    expect(resolveApiDataMode(parseApiEnv({ COINGECKO_MODE: 'demo' }))).toBe(
      'LIVE',
    );
    expect(
      resolveApiDataMode(
        parseApiEnv({
          COINGECKO_MODE: 'auto',
          COINGECKO_PRO_API_KEY: 'pro-placeholder',
        }),
      ),
    ).toBe('LIVE');

    const replayService = createSolanaGuardServiceFromEnv(
      parseApiEnv({ COINGECKO_MODE: 'replay' }),
    );
    const guard = await replayService.evaluateSolanaGuard({
      mint: NVDAX_MINT,
      mode: 'replay',
      explain: true,
    });
    expect(guard.verdict).toBe('CAUTION');
    expect(guard.dataMode).toBe('RECORDED_REPLAY');
    expect(guard.narrative.status).toBe('SHORT_CIRCUITED');
    expect(guard.narrative.llmTelemetry.model).toBeNull();

    const withGeminiKey = createSolanaGuardServiceFromEnv(
      parseApiEnv({
        COINGECKO_MODE: 'replay',
        GOOGLE_GENERATIVE_AI_API_KEY: 'gemini-placeholder-key',
      }),
    );
    const shortCircuited = await withGeminiKey.evaluateSolanaGuard({
      mint: NVDAX_MINT,
      mode: 'replay',
      explain: false,
    });
    expect(shortCircuited.narrative.status).toBe('SHORT_CIRCUITED');
    expect(shortCircuited.narrative.llmTelemetry.estimatedCostUsd).toBe(0);
  });
});
