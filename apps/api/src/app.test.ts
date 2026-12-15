import {
  PresetsResponseSchema,
  SafeRouteBuildResponseSchema,
  SolanaGuardResponseSchema,
  USDC_MINT,
} from '@carapace/schemas';
import { createSolanaGuardService } from '@carapace/solana-intel';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createCarapaceApp } from './app.js';
import { parseApiEnv } from './env.js';
import { createIpRateLimiter } from './rate-limit.js';

const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const BERN_MINT = 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo';
const ORDILINK_MINT = '5yRkPBvmENw8xZ8ckW2PhTsc4i9PDq1Qn9cwMJksETCH';
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const NO_POOL_MINT = '9NoPoo11111111111111111111111111111111111111';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createReplayTestApp(nowMs = Date.parse('2026-12-15T09:00:00Z')) {
  const env = parseApiEnv({
    PUBLIC_BASE_URL: 'https://api.carapace.test',
    COINGECKO_MODE: 'replay',
    TRUST_PROXY_HOPS: '1',
  });
  const service = createSolanaGuardService({
    coingeckoMode: 'replay',
    now: () => nowMs,
  });
  const app = createCarapaceApp({
    env,
    service,
    now: () => nowMs,
  });
  return { app, env, service };
}

function mockJupiterAndRpcFetch() {
  const blockhashBytes = Array.from(
    { length: 32 },
    (_, idx) => (idx + 5) % 256,
  );
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
        return jsonResponse({
          inAmount: '100000000',
          outAmount: '550000000',
          otherAmountThreshold: '544000000',
          priceImpactPct: '0.0002',
          router: 'Metis',
          slot: 481739999,
          computeBudgetInstructions: [],
          setupInstructions: [],
          otherInstructions: [],
          swapInstruction: {
            programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
            accounts: [
              { pubkey: TAKER_WALLET, isSigner: true, isWritable: false },
            ],
            data: Buffer.from('swap-ix').toString('base64'),
          },
          addressesByLookupTableAddress: {},
          blockhashWithMetadata: {
            blockhash: blockhashBytes,
            lastValidBlockHeight: 481740500,
          },
        });
      }
      if (init?.method === 'POST') {
        return jsonResponse({
          result: {
            context: { slot: 481739999 },
            value: {
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
          },
        });
      }
      throw new Error(`Unexpected unmocked URL: ${url}`);
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('Carapace HTTP API — Replay presets, guard routes, headers, discovery', () => {
  it('evaluates all 5 Replay Mode presets via POST and GET with exact verdicts and Cache-Control headers', async () => {
    const { app } = createReplayTestApp();

    const expectedCases: ReadonlyArray<{
      readonly label: string;
      readonly mint: string;
      readonly verdict: string;
      readonly explain: boolean;
    }> = [
      { label: 'JUP', mint: JUP_MINT, verdict: 'EXECUTE', explain: false },
      { label: 'BERN', mint: BERN_MINT, verdict: 'BLOCK_RISK', explain: true },
      {
        label: 'ORDILINK',
        mint: ORDILINK_MINT,
        verdict: 'BLOCK_RISK',
        explain: false,
      },
      { label: 'NVDAx', mint: NVDAX_MINT, verdict: 'CAUTION', explain: false },
      {
        label: 'no-pool',
        mint: NO_POOL_MINT,
        verdict: 'NO_POOL',
        explain: true,
      },
    ];

    for (const testCase of expectedCases) {
      const postRes = await request(app).post('/api/v1/guard/solana').send({
        mint: testCase.mint,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        maxSlippageBps: 150,
        mode: 'replay',
        explain: testCase.explain,
      });

      expect(postRes.status, `${testCase.label} POST`).toBe(200);
      const parsedPost = SolanaGuardResponseSchema.parse(postRes.body);
      expect(parsedPost.verdict).toBe(testCase.verdict);
      expect(parsedPost.dataMode).toBe('RECORDED_REPLAY');

      if (testCase.verdict === 'BLOCK_RISK' || testCase.verdict === 'NO_POOL') {
        expect(parsedPost.narrative.status).toBe('SHORT_CIRCUITED');
        expect(parsedPost.narrative.llmTelemetry.model).toBeNull();
        expect(parsedPost.narrative.llmTelemetry.estimatedCostUsd).toBe(0);
      }

      const getRes = await request(app).get(
        `/api/v1/guard/solana/${testCase.mint}?inputMint=${USDC_MINT}&amountAtomic=100000000&maxSlippageBps=150&mode=replay&explain=${String(testCase.explain)}`,
      );
      expect(getRes.status, `${testCase.label} GET`).toBe(200);
      expect(getRes.headers['cache-control']).toBe(
        'public, max-age=15, stale-while-revalidate=45',
      );
      const parsedGet = SolanaGuardResponseSchema.parse(getRes.body);
      expect(parsedGet.verdict).toBe(testCase.verdict);
      expect(parsedGet.auditHash).toBe(parsedPost.auditHash);
    }

    const presetsRes = await request(app).get('/api/v1/presets?mode=replay');
    expect(presetsRes.status).toBe(200);
    expect(presetsRes.headers['cache-control']).toBe(
      'public, max-age=15, stale-while-revalidate=45',
    );
    const parsedPresets = PresetsResponseSchema.parse(presetsRes.body);
    expect(parsedPresets.dataMode).toBe('RECORDED_REPLAY');
    expect(parsedPresets.presets).toHaveLength(5);
  });

  it('returns 400 INVALID_REQUEST on bad inputs and 404 REPLAY_FIXTURE_NOT_FOUND on unknown replay mint', async () => {
    const { app } = createReplayTestApp();

    const invalidPost = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: 'not-a-valid-mint' });
    expect(invalidPost.status).toBe(400);
    expect(invalidPost.body.error).toBe('INVALID_REQUEST');
    expect(invalidPost.body.details).toBeDefined();

    const invalidGetQuery = await request(app).get(
      `/api/v1/guard/solana/${JUP_MINT}?maxSlippageBps=abc&explain=maybe`,
    );
    expect(invalidGetQuery.status).toBe(400);
    expect(invalidGetQuery.body.error).toBe('INVALID_REQUEST');

    const invalidPresetMode = await request(app).get(
      '/api/v1/presets?mode=bogus',
    );
    expect(invalidPresetMode.status).toBe(400);
    expect(invalidPresetMode.body.error).toBe('INVALID_REQUEST');

    const missingReplay = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: TAKER_WALLET, mode: 'replay' });
    expect(missingReplay.status).toBe(404);
    expect(missingReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');
    expect(typeof missingReplay.body.message).toBe('string');
  });

  it('serves /health and all 4 discovery endpoints cleanly with CORS headers and clean 404/400 errors', async () => {
    const { app } = createReplayTestApp();

    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe('*');
    expect(healthRes.body).toMatchObject({
      status: 'ok',
      service: 'carapace-api',
      version: '0.1.0',
      chain: 'solana',
      dataMode: 'RECORDED_REPLAY',
    });

    const llmsRes = await request(app).get('/llms.txt');
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers['content-type']).toContain('text/plain');
    expect(llmsRes.text).toContain('https://api.carapace.test');
    expect(llmsRes.text).toContain('BLOCK_RISK');
    expect(llmsRes.text).toContain('carapace_guard_solana');

    const openApiRes = await request(app).get('/openapi.json');
    expect(openApiRes.status).toBe(200);
    expect(openApiRes.headers['content-type']).toContain('application/json');
    expect(openApiRes.body.openapi).toBe('3.1.0');
    expect(openApiRes.body.paths['/api/v1/guard/solana']).toBeDefined();
    expect(openApiRes.body.paths['/api/v1/swap/build']).toBeDefined();

    const skillRes = await request(app).get('/SKILL.md');
    expect(skillRes.status).toBe(200);
    expect(skillRes.headers['content-type']).toContain('text/markdown');
    expect(skillRes.text).toContain('POLICY_GATE_BLOCKED');

    const regRes = await request(app).get(
      '/.well-known/agent-registration.json',
    );
    expect(regRes.status).toBe(200);
    expect(regRes.headers['content-type']).toContain('application/json');
    expect(regRes.body.custodyPosture).toBe('ZERO_CUSTODY');
    expect(regRes.body.mcp.endpoint).toBe('https://api.carapace.test/mcp');

    const notFoundRes = await request(app).get('/api/v1/nonexistent');
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body).toEqual({
      error: 'NOT_FOUND',
      message: 'Route not found',
    });

    const badJsonRes = await request(app)
      .post('/api/v1/guard/solana')
      .set('Content-Type', 'application/json')
      .send('{"mint":');
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.body.error).toBe('INVALID_JSON');
    expect(badJsonRes.text).not.toContain('SyntaxError');
  });
});

describe('Carapace HTTP API — POST /api/v1/swap/build policy gate and Memo v2', () => {
  it('blocks BLOCK_RISK, NO_POOL, and unacknowledged CAUTION with 422 POLICY_GATE_BLOCKED, and allows memo_only & approved swaps', async () => {
    mockJupiterAndRpcFetch();
    const { app } = createReplayTestApp();

    // 1. BLOCK_RISK swap_with_memo -> 422 even with acknowledgeCaution=true
    const blockedRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: BERN_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        mode: 'swap_with_memo',
      });
    expect(blockedRes.status).toBe(422);
    expect(blockedRes.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'BLOCK_RISK',
      requiresCautionAck: false,
    });
    expect(blockedRes.body.auditHash).toMatch(/^[a-f0-9]{64}$/);
    expect(Array.isArray(blockedRes.body.reasonCodes)).toBe(true);

    // 2. NO_POOL swap_with_memo -> 422
    const noPoolRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NO_POOL_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(noPoolRes.status).toBe(422);
    expect(noPoolRes.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'NO_POOL',
      requiresCautionAck: false,
    });

    // 3. Unacknowledged CAUTION (NVDAx) -> 422 with requiresCautionAck: true
    const unackedCaution = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NVDAX_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: false,
        mode: 'swap_with_memo',
      });
    expect(unackedCaution.status).toBe(422);
    expect(unackedCaution.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'CAUTION',
      requiresCautionAck: true,
    });

    // 4. mode: 'memo_only' succeeds on BLOCK_RISK
    const memoOnlyRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: BERN_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'memo_only',
      });
    expect(memoOnlyRes.status).toBe(200);
    const parsedMemoOnly = SafeRouteBuildResponseSchema.parse(memoOnlyRes.body);
    expect(parsedMemoOnly.memoText).toContain('carapace:v1|BLOCK_RISK|');
    expect(parsedMemoOnly.protocolFeeBps).toBe(0);
    expect(parsedMemoOnly.feeAccountUsed).toBeNull();

    // 5. EXECUTE (JUP) swap_with_memo succeeds with mocked Jupiter /build
    const executeRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(executeRes.status).toBe(200);
    const parsedExecute = SafeRouteBuildResponseSchema.parse(executeRes.body);
    expect(parsedExecute.memoText).toContain('carapace:v1|EXECUTE|');
    expect(parsedExecute.protocolFeeBps).toBe(0);

    // 6. Acknowledged CAUTION (NVDAx) succeeds with mocked Jupiter /build
    const ackedCautionRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NVDAX_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        mode: 'swap_with_memo',
      });
    expect(ackedCautionRes.status).toBe(200);
    const parsedCaution = SafeRouteBuildResponseSchema.parse(
      ackedCautionRes.body,
    );
    expect(parsedCaution.memoText).toContain('carapace:v1|CAUTION|');

    // 7. Invalid swap request -> 400 INVALID_REQUEST
    const invalidSwapRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({ mint: 'bad', amountAtomic: '0' });
    expect(invalidSwapRes.status).toBe(400);
    expect(invalidSwapRes.body.error).toBe('INVALID_REQUEST');
  });
});

describe('Carapace HTTP API — Zero-timer per-IP rate limiting', () => {
  it('enforces 30 req/min on guard/presets and 10 req/min on swap/build, emits X-RateLimit-* headers, and prunes expired buckets lazily', async () => {
    let clockMs = Date.parse('2026-12-15T09:00:00Z');
    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'replay',
      TRUST_PROXY_HOPS: '1',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'replay',
      now: () => clockMs,
    });
    const app = createCarapaceApp({
      env,
      service,
      now: () => clockMs,
    });

    // Guard/presets limit: 30 req/min/IP
    for (let i = 0; i < 30; i++) {
      const res = await request(app)
        .get('/api/v1/presets?mode=replay')
        .set('X-Forwarded-For', '198.51.100.10');
      expect(res.status).toBe(200);
      expect(res.headers['x-ratelimit-limit']).toBe('30');
      expect(res.headers['x-ratelimit-remaining']).toBe(String(29 - i));
    }

    const blockedGuard = await request(app)
      .get(`/api/v1/guard/solana/${JUP_MINT}?mode=replay`)
      .set('X-Forwarded-For', '198.51.100.10');
    expect(blockedGuard.status).toBe(429);
    expect(blockedGuard.headers['x-ratelimit-limit']).toBe('30');
    expect(blockedGuard.headers['x-ratelimit-remaining']).toBe('0');
    expect(blockedGuard.body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(blockedGuard.body.retryAfterSeconds).toBeGreaterThan(0);

    // Different IP still allowed
    const otherIpGuard = await request(app)
      .get('/api/v1/presets?mode=replay')
      .set('X-Forwarded-For', '198.51.100.11');
    expect(otherIpGuard.status).toBe(200);

    // Swap limit: 10 req/min/IP
    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post('/api/v1/swap/build?mode=replay')
        .set('X-Forwarded-For', '203.0.113.42')
        .send({
          mint: BERN_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          mode: 'swap_with_memo',
        });
      expect(res.status).toBe(422);
      expect(res.headers['x-ratelimit-limit']).toBe('10');
      expect(res.headers['x-ratelimit-remaining']).toBe(String(9 - i));
    }

    const blockedSwap = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .set('X-Forwarded-For', '203.0.113.42')
      .send({
        mint: BERN_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(blockedSwap.status).toBe(429);
    expect(blockedSwap.body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(blockedSwap.body.retryAfterSeconds).toBeGreaterThan(0);

    // Advance clock past 60s window -> lazy pruning restores quota without setInterval
    clockMs += 61_000;
    const recoveredGuard = await request(app)
      .get('/api/v1/presets?mode=replay')
      .set('X-Forwarded-For', '198.51.100.10');
    expect(recoveredGuard.status).toBe(200);
    expect(recoveredGuard.headers['x-ratelimit-remaining']).toBe('29');
  });

  it('supports injecting a custom rateLimiter into createCarapaceApp', async () => {
    const { env, service } = createReplayTestApp();
    const customLimiter = createIpRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
    });
    const app = createCarapaceApp({
      env,
      service,
      rateLimiter: customLimiter,
    });

    expect((await request(app).get('/api/v1/presets?mode=replay')).status).toBe(
      200,
    );
    expect((await request(app).get('/api/v1/presets?mode=replay')).status).toBe(
      200,
    );
    const limited = await request(app).get('/api/v1/presets?mode=replay');
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('RATE_LIMIT_EXCEEDED');

    customLimiter.reset();
    expect((await request(app).get('/api/v1/presets?mode=replay')).status).toBe(
      200,
    );

    const boundedLimiter = createIpRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
      maxBuckets: 2,
    });
    expect(boundedLimiter.consume('10.0.0.1').allowed).toBe(true);
    expect(boundedLimiter.consume('10.0.0.2').allowed).toBe(true);
    expect(boundedLimiter.consume('10.0.0.3').allowed).toBe(true);
  });

  it('handles OPTIONS preflight, missing swap replay fixture 404, and upstream Jupiter build 502 cleanly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Upstream unavailable' }, 503)),
    );
    const { app } = createReplayTestApp();

    const preflight = await request(app).options('/api/v1/guard/solana');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('*');

    const missingSwapReplay = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: TAKER_WALLET,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
      });
    expect(missingSwapReplay.status).toBe(404);
    expect(missingSwapReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');

    const upstreamFail = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(upstreamFail.status).toBe(502);
    expect(upstreamFail.body.error).toBe('UPSTREAM_BUILD_FAILED');
  });
});
