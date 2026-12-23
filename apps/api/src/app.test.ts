import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PresetsResponseSchema,
  SafeRouteBuildResponseSchema,
  SolanaGuardResponseSchema,
  USDC_MINT,
} from '@carapace/schemas';
import {
  COINGECKO_INFO_TTL_MS,
  JUPITER_MAX_BYTES_WITH_MEMO,
  LIVE_GUARD_TTL_MS,
  SPL_TOKEN_PROGRAM_ID,
  createSolanaGuardService,
} from '@carapace/solana-intel';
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
      {
        label: 'NVDAx',
        mint: NVDAX_MINT,
        verdict: 'WAIT_STALE_NAV',
        explain: true,
      },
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

      if (
        testCase.verdict === 'BLOCK_RISK' ||
        testCase.verdict === 'NO_POOL' ||
        testCase.verdict === 'WAIT_STALE_NAV'
      ) {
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

    const assets = await request(app).get('/api/v1/assets').expect(200);
    expect(assets.body).toHaveLength(5);
    expect(assets.body).toContainEqual({
      symbol: 'TSLAx',
      mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
      aliases: ['TSLA', 'Tesla'],
    });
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

    const securityTxtRes = await request(app).get('/.well-known/security.txt');
    expect(securityTxtRes.status).toBe(200);
    expect(securityTxtRes.headers['content-type']).toContain('text/plain');
    expect(securityTxtRes.text).toContain(
      'Contact: https://github.com/nicky-ru/carapace/security/advisories',
    );
    expect(securityTxtRes.text).toContain(
      'Canonical: https://api.carapace.test/.well-known/security.txt',
    );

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

  it('omits /health from public discovery and routes every advertised endpoint through vercel.json and Express without 404', async () => {
    const { app } = createReplayTestApp();
    const llmsRes = await request(app).get('/llms.txt');
    const openApiRes = await request(app).get('/openapi.json');

    expect(llmsRes.status).toBe(200);
    expect(openApiRes.status).toBe(200);
    expect(llmsRes.text).not.toContain('/health');
    expect(openApiRes.body.paths['/health']).toBeUndefined();
    expect(openApiRes.body.components.schemas.HealthResponse).toBeUndefined();

    const vercelConfigPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../vercel.json',
    );
    const vercelConfig = JSON.parse(readFileSync(vercelConfigPath, 'utf8')) as {
      rewrites?: Array<{
        source: string;
        destination?: { service?: string };
      }>;
    };
    const apiRewritePatterns = (vercelConfig.rewrites ?? [])
      .filter((rewrite) => rewrite.destination?.service === 'api')
      .map((rewrite) => new RegExp(`^${rewrite.source}$`));
    expect(apiRewritePatterns.length).toBeGreaterThan(0);

    for (const openApiPath of Object.keys(
      openApiRes.body.paths as Record<string, unknown>,
    )) {
      const samplePath = openApiPath.replaceAll('{mint}', JUP_MINT);
      expect(
        apiRewritePatterns.some((pattern) => pattern.test(samplePath)),
        `OpenAPI path ${openApiPath} (${samplePath}) is not routed to service "api" in vercel.json`,
      ).toBe(true);
    }
    expect(
      apiRewritePatterns.some((pattern) =>
        pattern.test('/.well-known/security.txt'),
      ),
      '/.well-known/security.txt is not routed to service "api" in vercel.json',
    ).toBe(true);

    const advertisedEndpoints: Array<['GET' | 'POST', string]> = [];
    for (const match of llmsRes.text.matchAll(
      /^- `(GET|POST) https:\/\/api\.carapace\.test(\/[^`]+)`/gm,
    )) {
      const [, method, routePath] = match;
      if (!method || !routePath) continue;
      advertisedEndpoints.push([method as 'GET' | 'POST', routePath]);
    }
    expect(advertisedEndpoints.length).toBeGreaterThan(0);

    for (const [method, routePath] of advertisedEndpoints) {
      const samplePath = routePath.replaceAll('{mint}', JUP_MINT);
      expect(
        apiRewritePatterns.some((pattern) => pattern.test(samplePath)),
        `llms.txt endpoint ${method} ${routePath} is not routed to service "api" in vercel.json`,
      ).toBe(true);

      if (method === 'GET') {
        const querySuffix =
          samplePath === '/api/v1/presets' ||
          samplePath.startsWith('/api/v1/guard/solana/')
            ? '?mode=replay'
            : '';
        const res = await request(app).get(`${samplePath}${querySuffix}`);
        expect(res.status, `GET ${samplePath}${querySuffix}`).toBe(200);
      } else if (samplePath === '/mcp') {
        const res = await request(app)
          .post(samplePath)
          .set('Accept', 'application/json, text/event-stream')
          .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
        expect(res.status, 'POST /mcp').toBe(200);
      } else {
        const res = await request(app).post(samplePath).send({});
        expect(res.status, `POST ${samplePath}`).not.toBe(404);
      }
    }
  });
});

describe('Carapace HTTP API — POST /api/v1/swap/build policy gate and Memo v2', () => {
  it('blocks BLOCK_RISK, NO_POOL, and unacknowledged WAIT_STALE_NAV with 422 POLICY_GATE_BLOCKED, and allows memo_only & approved swaps', async () => {
    const fetchMock = mockJupiterAndRpcFetch();
    const { app } = createReplayTestApp();

    // 1. BLOCK_RISK swap_with_memo -> 422 even with acknowledgeCaution=true
    const blockedRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: BERN_MINT,
        inputMint: USDC_MINT,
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
        inputMint: USDC_MINT,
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

    // 3. Unacknowledged WAIT_STALE_NAV (NVDAx) -> 422 with requiresCautionAck: true
    const unackedStaleNav = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: false,
        mode: 'swap_with_memo',
      });
    expect(unackedStaleNav.status).toBe(422);
    expect(unackedStaleNav.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'WAIT_STALE_NAV',
      requiresCautionAck: true,
    });

    // 4. mode: 'memo_only' succeeds on BLOCK_RISK with explicit inputMint (defaulted false)
    const memoOnlyRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: BERN_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'memo_only',
      });
    expect(memoOnlyRes.status).toBe(200);
    const parsedMemoOnly = SafeRouteBuildResponseSchema.parse(memoOnlyRes.body);
    expect(parsedMemoOnly.memoText).toContain('carapace:v1|BLOCK_RISK|');
    expect(parsedMemoOnly.protocolFeeBps).toBe(0);
    expect(parsedMemoOnly.feeAccountUsed).toBeNull();
    expect(parsedMemoOnly.inputMint).toBe(USDC_MINT);
    expect(parsedMemoOnly.inputMintSymbol).toBe('USDC');
    expect(parsedMemoOnly.inputMintDecimals).toBe(6);
    expect(parsedMemoOnly.inputMintDefaulted).toBe(false);
    expect(parsedMemoOnly.validForSeconds).toBe(60);
    expect(parsedMemoOnly.signingGuidance).toContain('rebuild');

    // 5. EXECUTE (JUP) swap_with_memo succeeds with explicit USDC (defaulted false)
    const executeRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(executeRes.status).toBe(200);
    const parsedExecute = SafeRouteBuildResponseSchema.parse(executeRes.body);
    expect(parsedExecute.memoText).toContain('carapace:v1|EXECUTE|');
    expect(parsedExecute.protocolFeeBps).toBe(0);
    expect(parsedExecute.inputMint).toBe(USDC_MINT);
    expect(parsedExecute.inputMintSymbol).toBe('USDC');
    expect(parsedExecute.inputMintDecimals).toBe(6);
    expect(parsedExecute.inputMintDefaulted).toBe(false);
    expect(parsedExecute.validForSeconds).toBe(60);
    expect(parsedExecute.signingGuidance).toContain('~60s');

    // 6. Acknowledged WAIT_STALE_NAV (NVDAx) clamps slippage at 150 bps & sends maxBytes=820
    const ackedStaleNavRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        slippageBps: 500,
        acknowledgeCaution: true,
        includeMemoReceipt: true,
        mode: 'swap_with_memo',
      });
    expect(ackedStaleNavRes.status).toBe(200);
    const parsedStaleNav = SafeRouteBuildResponseSchema.parse(
      ackedStaleNavRes.body,
    );
    expect(parsedStaleNav.memoText).toContain('carapace:v1|WAIT_STALE_NAV|');
    expect(parsedStaleNav.inputMintDefaulted).toBe(false);
    const buildUrls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.startsWith('https://api.jup.ag/swap/v2/build'));
    const lastBuildUrl = buildUrls.at(-1) ?? '';
    expect(lastBuildUrl).toContain('slippageBps=150');
    expect(lastBuildUrl).toContain(`maxBytes=${JUPITER_MAX_BYTES_WITH_MEMO}`);

    // 6b. HTTP POST & GET guard distinguish omitted vs explicit inputMint with identical auditHash
    const guardOmittedPost = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: JUP_MINT, mode: 'replay' });
    const guardExplicitPost = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: JUP_MINT, inputMint: USDC_MINT, mode: 'replay' });
    const guardOmittedGet = await request(app).get(
      `/api/v1/guard/solana/${JUP_MINT}?mode=replay`,
    );
    const guardExplicitGet = await request(app).get(
      `/api/v1/guard/solana/${JUP_MINT}?inputMint=${USDC_MINT}&mode=replay`,
    );
    expect(guardOmittedPost.body.telemetry.jupiterSimulation).toMatchObject({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: true,
    });
    expect(guardExplicitPost.body.telemetry.jupiterSimulation).toMatchObject({
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: false,
    });
    expect(guardOmittedGet.body.telemetry.jupiterSimulation).toMatchObject({
      inputMintDefaulted: true,
    });
    expect(guardExplicitGet.body.telemetry.jupiterSimulation).toMatchObject({
      inputMintDefaulted: false,
    });
    expect(guardOmittedPost.body.auditHash).toBe(
      guardExplicitPost.body.auditHash,
    );
    expect(guardOmittedGet.body.auditHash).toBe(
      guardExplicitGet.body.auditHash,
    );

    // 7. Invalid swap request -> 400 INVALID_REQUEST
    const invalidSwapRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({ mint: 'bad', amountAtomic: '0' });
    expect(invalidSwapRes.status).toBe(400);
    expect(invalidSwapRes.body.error).toBe('INVALID_REQUEST');

    // 7b. Omitted inputMint on swap/build -> 400 INVALID_REQUEST with fieldErrors.inputMint
    const omittedInputMintRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        amountAtomic: '17400000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(omittedInputMintRes.status).toBe(400);
    expect(omittedInputMintRes.body.error).toBe('INVALID_REQUEST');
    expect(
      omittedInputMintRes.body.details?.fieldErrors?.inputMint,
    ).toBeDefined();
  });
});

describe('Carapace HTTP API — Zero-timer per-IP rate limiting', () => {
  it('stops denied swap attempts at the shared production quota before authorization', async () => {
    const { env, service } = createReplayTestApp();
    const authorize = vi.fn(async () => ({
      allowed: false,
      mode: 'FREE_PASS' as const,
      chargeUsd: 0,
    }));
    const app = createCarapaceApp({
      env,
      service,
      now: () => 1000,
      paymentGate: { name: 'deny', authorize },
    });
    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/v1/swap/build').expect(403);
    }
    const blocked = await request(app)
      .post('/api/v1/SWAP/broadcast/?mode=replay')
      .expect(429);
    expect(blocked.body).toMatchObject({
      error: 'RATE_LIMIT_EXCEEDED',
      retryAfterSeconds: 60,
    });
    expect(authorize).toHaveBeenCalledTimes(10);
  });

  it('counts denied requests once and stops before authorization or parsing when exhausted', async () => {
    const { env, service } = createReplayTestApp();
    const authorize = vi.fn(async () => ({
      allowed: false,
      mode: 'FREE_PASS' as const,
      chargeUsd: 0,
    }));
    const app = createCarapaceApp({
      env,
      service,
      paymentGate: { name: 'deny', authorize },
      rateLimiter: {
        guard: createIpRateLimiter({ maxRequests: 1 }),
        swap: createIpRateLimiter({ maxRequests: 1 }),
      },
    });
    await request(app).get('/api/v1/presets').expect(403);
    await request(app)
      .post('/api/v1/GUARD/solana')
      .type('json')
      .send('{')
      .expect(429);
    await request(app).post('/api/v1/swap/build').expect(403);
    await request(app).post('/api/v1/swap/broadcast/?mode=replay').expect(429);
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it('shares the default quota across assets and unknown paths and exempts public metadata and OPTIONS', async () => {
    const { env, service } = createReplayTestApp();
    const app = createCarapaceApp({ env, service, now: () => 1000 });
    for (let i = 0; i < 60; i++) {
      await request(app)
        .get('/api/v1/assets')
        .expect(200)
        .expect('X-RateLimit-Remaining', String(59 - i));
    }
    await request(app)
      .get('/api/v1/unknown')
      .expect(429)
      .expect('Retry-After', '60');
    await request(app).get('/api/v1/assets').expect(429);
    await request(app)
      .get('/api/v1/assets')
      .set('X-Forwarded-For', '198.51.100.21')
      .expect(200);
    await request(app).options('/api/v1/assets').expect(204);
    for (const path of [
      '/health',
      '/llms.txt',
      '/openapi.json',
      '/SKILL.md',
      '/.well-known/agent-registration.json',
      '/.well-known/security.txt',
    ]) {
      const response = await request(app).get(path).expect(200);
      expect(response.headers['x-ratelimit-limit']).toBeUndefined();
    }
  });

  it('limits MCP POSTs before parsing, separately from REST and unsupported methods', async () => {
    const { env, service } = createReplayTestApp();
    const app = createCarapaceApp({ env, service, now: () => 1000 });
    for (let i = 0; i < 30; i++) {
      await request(app).post('/mcp').type('json').send('{').expect(400);
    }
    await request(app)
      .post('/mcp')
      .send({})
      .expect(429)
      .expect('Retry-After', '60');
    await request(app).get('/mcp').expect(405);
    await request(app)
      .get('/api/v1/assets')
      .expect('X-RateLimit-Remaining', '59');
  });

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
          inputMint: USDC_MINT,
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
        inputMint: USDC_MINT,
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
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
      });
    expect(missingSwapReplay.status).toBe(404);
    expect(missingSwapReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');

    const upstreamFail = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(upstreamFail.status).toBe(502);
    expect(upstreamFail.body.error).toBe('UPSTREAM_BUILD_FAILED');

    // Oversized bare swap exceeds 1232-byte Solana MTU -> HTTP 422 TX_SIZE_LIMIT_EXCEEDED
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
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
              data: Buffer.alloc(1120, 7).toString('base64'),
            },
            addressesByLookupTableAddress: {},
            blockhashWithMetadata: {
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const oversizedSwap = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(oversizedSwap.status).toBe(422);
    expect(oversizedSwap.body.error).toBe('TX_SIZE_LIMIT_EXCEEDED');

    mockJupiterAndRpcFetch();
    const builtFirstBuy = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(builtFirstBuy.status).toBe(200);
    const parsedBuild = SafeRouteBuildResponseSchema.parse(builtFirstBuy.body);
    expect(parsedBuild.memoText).toContain('carapace:v1|EXECUTE|');
    expect(parsedBuild.preflight?.outputTokenProgram).toBe('spl-token');
    expect(parsedBuild.preflight?.outputAtaInstructionAdded).toBe(true);
    expect(parsedBuild.preflight?.outputAtaAddress).toBeTruthy();
  });
});

describe('Carapace HTTP API — API-03 singleflight/proxy, NEW-API-06 cache TTLs, and NEW-DISC-01 live NO_POOL', () => {
  function buildLiveCoinGeckoResponse(
    url: string,
    emptyPools: boolean,
    onTokenHit: () => void,
  ): Response | null {
    if (url.endsWith('/info')) {
      return jsonResponse({
        data: {
          attributes: {
            symbol: 'SOLTEST',
            name: 'SolTest Token',
            gt_verified: !emptyPools,
            gt_score: emptyPools ? 0 : 90,
          },
        },
      });
    }
    if (url.endsWith('/pools')) {
      const pools = emptyPools
        ? []
        : [
            {
              type: 'pool',
              attributes: {
                address: 'PoolLive11111111111111111111111111111111111',
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '1000000',
                volume_usd: { h24: '500000' },
                transactions: {
                  h24: { buys: 100, sells: 100, unique_traders: 80 },
                },
              },
            },
          ];
      return jsonResponse({ data: pools });
    }
    if (!url.includes('/tokens/')) return null;
    onTokenHit();
    if (emptyPools) {
      return jsonResponse(
        { errors: [{ status: '404', title: 'Not Found' }] },
        404,
      );
    }
    return jsonResponse({
      data: {
        attributes: {
          symbol: 'SOLTEST',
          name: 'SolTest Token',
          price_usd: '1.00',
          fdv_usd: '10000000',
          total_reserve_in_usd: '1000000',
          volume_usd: { h24: '500000' },
        },
      },
    });
  }

  function buildLiveRpcResponse(init?: RequestInit): Response {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      method?: string;
    };
    if (body.method === 'getTokenLargestAccounts') {
      return jsonResponse({
        result: { value: [{ address: 'H1', amount: '100000000' }] },
      });
    }
    return jsonResponse({
      result: {
        context: { slot: 500 },
        value: {
          owner: SPL_TOKEN_PROGRAM_ID,
          data: {
            program: 'spl-token',
            parsed: {
              type: 'mint',
              info: {
                decimals: 6,
                supply: '1000000000',
                mintAuthority: null,
                freezeAuthority: null,
              },
            },
          },
        },
      },
    });
  }

  function mockLiveCollectors(options: {
    readonly emptyPools?: boolean;
    readonly delayMs?: number;
  }) {
    let collectorCalls = 0;
    const emptyPools = Boolean(options.emptyPools);
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (options.delayMs && options.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }

        const cgRes = buildLiveCoinGeckoResponse(url, emptyPools, () => {
          collectorCalls += 1;
        });
        if (cgRes) return cgRes;

        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          if (emptyPools) {
            return jsonResponse({ errorCode: 'NO_ROUTE' }, 400);
          }
          return url.includes(`outputMint=${JUP_MINT}`)
            ? jsonResponse({ outAmount: '100000000', router: 'metis' })
            : jsonResponse({ outAmount: '99800000', router: 'metis' });
        }
        if (init?.method === 'POST') {
          return buildLiveRpcResponse(init);
        }
        return jsonResponse({}, 404);
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    return { getCollectorCalls: () => collectorCalls };
  }

  it('resolves TRUST_PROXY_HOPS=2 multi-hop X-Forwarded-For accurately and deduplicates 5 concurrent live requests (API-03)', async () => {
    const mock = mockLiveCollectors({ delayMs: 15 });
    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
      TRUST_PROXY_HOPS: '2',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2026-12-15T09:00:00Z'),
    });
    const app = createCarapaceApp({ env, service });

    // With TRUST_PROXY_HOPS=2, rightmost XFF entry is trusted proxy and second-from-right is resolved client IP
    const firstClientReq1 = await request(app)
      .get('/api/v1/presets?mode=replay')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.55, 10.0.0.1');
    const firstClientReq2 = await request(app)
      .get('/api/v1/presets?mode=replay')
      .set('X-Forwarded-For', '192.0.2.99, 203.0.113.55, 10.0.0.2');
    const secondClientReq = await request(app)
      .get('/api/v1/presets?mode=replay')
      .set('X-Forwarded-For', '192.0.2.99, 203.0.113.77, 10.0.0.2');

    expect(firstClientReq1.headers['x-ratelimit-remaining']).toBe('29');
    expect(firstClientReq2.headers['x-ratelimit-remaining']).toBe('28');
    expect(secondClientReq.headers['x-ratelimit-remaining']).toBe('29');

    // 5 concurrent live guard requests must coalesce into a single collector run via SwrCache singleflight
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        request(app)
          .get(`/api/v1/guard/solana/${JUP_MINT}?mode=live`)
          .set('X-Forwarded-For', `198.51.100.${idx + 10}, 10.0.0.1`),
      ),
    );
    for (const res of concurrent) {
      expect(res.status).toBe(200);
      expect(res.body.verdict).toBe('EXECUTE');
    }
    expect(mock.getCollectorCalls()).toBe(1);
  });

  it('enforces LIVE_GUARD_TTL_MS >= 45s & COINGECKO_INFO_TTL_MS >= 600s and serves t=20s hit + t=50s SWR refresh (NEW-API-06)', async () => {
    expect(LIVE_GUARD_TTL_MS).toBeGreaterThan(15_000);
    expect(LIVE_GUARD_TTL_MS).toBeGreaterThanOrEqual(45_000);
    expect(COINGECKO_INFO_TTL_MS).toBeGreaterThan(15_000);
    expect(COINGECKO_INFO_TTL_MS).toBeGreaterThanOrEqual(600_000);

    let clockMs = Date.parse('2026-12-15T09:00:00Z');
    const mock = mockLiveCollectors({});
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => clockMs,
    });

    await service.evaluateSolanaGuard({ mint: JUP_MINT, mode: 'live' });
    expect(mock.getCollectorCalls()).toBe(1);

    // t=20s: fresh cache hit (< 45s TTL)
    clockMs += 20_000;
    await service.evaluateSolanaGuard({ mint: JUP_MINT, mode: 'live' });
    expect(mock.getCollectorCalls()).toBe(1);

    // t=50s: stale-while-revalidate window (45s <= age < 90s) returns immediately & triggers background refresh
    clockMs += 30_000;
    await service.evaluateSolanaGuard({ mint: JUP_MINT, mode: 'live' });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(mock.getCollectorCalls()).toBe(2);
  });

  it('returns HTTP 200 NO_POOL with NO_ENTRY_ROUTE and safeRoute.allowed=false on live empty pools + NO_ROUTE (NEW-DISC-01)', async () => {
    mockLiveCollectors({ emptyPools: true });
    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2026-12-15T09:00:00Z'),
    });
    const app = createCarapaceApp({ env, service });

    const res = await request(app).get(
      `/api/v1/guard/solana/${NO_POOL_MINT}?mode=live`,
    );
    expect(res.status).toBe(200);
    const parsed = SolanaGuardResponseSchema.parse(res.body);
    expect(parsed.verdict).toBe('NO_POOL');
    expect(parsed.reasonCodes).toContain('NO_ACTIVE_POOL');
    expect(parsed.reasonCodes).toContain('NO_ENTRY_ROUTE');
    expect(parsed.safeRoute.allowed).toBe(false);
    expect(parsed.narrative.status).toBe('SHORT_CIRCUITED');
  });
});
