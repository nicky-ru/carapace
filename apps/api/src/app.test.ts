import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PresetsResponseSchema,
  SafeRouteBuildResponseSchema,
  SolanaGuardResponseSchema,
  SwapFundingErrorSchema,
  USDC_MINT,
} from '@carapace/schemas';
import {
  COINGECKO_INFO_TTL_MS,
  JUPITER_MAX_BYTES_WITH_MEMO,
  LIVE_GUARD_TTL_MS,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createSolanaGuardService,
  deriveAssociatedTokenAddress,
} from '@carapace/solana-intel';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { mockLiveSwapInputs } from '../../../tests/live-swap.js';
import { createCarapaceApp } from './app.js';
import { parseApiEnv } from './env.js';
import { fundingMintRoles } from './funding-test-fixture.js';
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

function createTestApp(mode: 'auto' | 'replay' = 'replay') {
  const nowMs = Date.parse('2026-12-15T09:00:00Z');
  const env = parseApiEnv({
    PUBLIC_BASE_URL: 'https://api.carapace.test',
    COINGECKO_MODE: mode,
    TRUST_PROXY_HOPS: '1',
  });
  const service = createSolanaGuardService({
    coingeckoMode: mode,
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
    const { app } = createTestApp();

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
        verdict: 'CAUTION',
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
    expect(assets.body).toHaveLength(7);
    expect(assets.body).toContainEqual(
      expect.objectContaining({ symbol: 'SPYx' }),
    );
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
    const { app } = createTestApp();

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
    const { app } = createTestApp();

    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe('*');
    expect(healthRes.body).toMatchObject({
      status: 'ok',
      service: 'carapace-api',
      version: '0.3.0',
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
    expect(
      JSON.stringify(openApiRes.body.components.schemas.SafeRouteBuildResponse),
    ).toContain('intermediateAtasCreated');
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
    const { app } = createTestApp();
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

    const sampleSig = '5'.repeat(88);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ result: { value: [null] } })),
    );

    for (const openApiPath of Object.keys(
      openApiRes.body.paths as Record<string, unknown>,
    )) {
      const samplePath = openApiPath
        .replaceAll('{mint}', JUP_MINT)
        .replaceAll('{signature}', sampleSig);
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
      const samplePath = routePath
        .replaceAll('{mint}', JUP_MINT)
        .replaceAll('{signature}', sampleSig);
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
  it('rejects replay telemetry before fixture lookup or upstream requests', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const { app } = createTestApp('auto');
    const trade = {
      mint: TAKER_WALLET,
      inputMint: USDC_MINT,
      amountAtomic: '17400000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
    };
    for (const res of [
      await request(app).post('/api/v1/swap/build?mode=replay').send(trade),
      await request(app)
        .post('/api/v1/swap/build')
        .send({ ...trade, telemetryMode: 'replay' }),
      await request(app)
        .post('/api/v1/swap/build?mode=live')
        .send({ ...trade, telemetryMode: 'replay' }),
      await request(createTestApp().app)
        .post('/api/v1/swap/build?mode=live')
        .send(trade),
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.error).toBe('REPLAY_SWAP_BLOCKED');
      expect(res.body).not.toHaveProperty('unsignedTransactionBase64');
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('blocks BLOCK_RISK, NO_POOL, and unacknowledged WAIT_STALE_NAV with 422 POLICY_GATE_BLOCKED, and allows memo_only & approved swaps', async () => {
    const fetchMock = mockJupiterAndRpcFetch();
    const upstream = mockLiveSwapInputs();
    const { app } = createTestApp('auto');

    // 1. BLOCK_RISK swap_with_memo -> 422 even with acknowledgeCaution=true
    const blockedRes = await request(app)
      .post('/api/v1/swap/build?mode=live')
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
      .post('/api/v1/swap/build?mode=live')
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

    // 3. Unacknowledged CAUTION (NVDAx HTTP error -> UNAVAILABLE) -> 422 with requiresCautionAck: true
    const unackedNvdax = await request(app)
      .post('/api/v1/swap/build?mode=live')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: false,
        mode: 'swap_with_memo',
      });
    expect(unackedNvdax.status).toBe(422);
    expect(unackedNvdax.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'CAUTION',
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

    // Warm the replay cache for the exact trade before a live build.
    const replay = await request(app).post('/api/v1/guard/solana').send({
      mint: JUP_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      mode: 'replay',
      explain: false,
      maxSlippageBps: 150,
    });
    expect(replay.body.dataMode).toBe('RECORDED_REPLAY');
    // 5. EXECUTE (JUP) swap_with_memo succeeds with explicit USDC (defaulted false)
    const executeRes = await request(app)
      .post('/api/v1/swap/build?mode=live')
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
    expect(parsedExecute.auditHash).not.toBe(replay.body.auditHash);
    const order = upstream.mock.calls
      .map(([input]) => new URL(String(input)))
      .find(
        (url) =>
          url.pathname.endsWith('/order') &&
          url.searchParams.get('outputMint') === JUP_MINT,
      );
    expect(order?.searchParams.get('inputMint')).toBe(USDC_MINT);
    expect(order?.searchParams.get('amount')).toBe('100000000');
    expect(parsedExecute.preflight?.hasSufficientInputBalance).toBe(true);
    expect(parsedExecute.protocolFeeBps).toBe(0);
    expect(parsedExecute.inputMint).toBe(USDC_MINT);
    expect(parsedExecute.inputMintSymbol).toBe('USDC');
    expect(parsedExecute.inputMintDecimals).toBe(6);
    expect(parsedExecute.inputMintDefaulted).toBe(false);
    expect(parsedExecute.validForSeconds).toBe(60);
    expect(parsedExecute.signingGuidance).toContain('~60s');

    // 6. Acknowledged CAUTION (NVDAx replay) passes with maxBytes=820 and CAUTION memo
    const ackedNvdaxRes = await request(app)
      .post('/api/v1/swap/build?mode=live')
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
    expect(ackedNvdaxRes.status).toBe(200);
    const parsedNvdax = SafeRouteBuildResponseSchema.parse(ackedNvdaxRes.body);
    expect(parsedNvdax.memoText).toContain('carapace:v1|CAUTION|');
    expect(parsedNvdax.inputMintDefaulted).toBe(false);
    const buildUrls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.startsWith('https://api.jup.ag/swap/v2/build'));
    const lastBuildUrl = buildUrls.at(-1) ?? '';
    expect(lastBuildUrl).toContain('slippageBps=500');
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
    const { env, service } = createTestApp();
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
    const { env, service } = createTestApp();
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

  it('exempts public metadata and OPTIONS from rate limits', async () => {
    const { app } = createTestApp();
    const preflight = await request(app).options('/api/v1/assets').expect(204);
    expect(preflight.headers['x-ratelimit-limit']).toBeUndefined();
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
    const { env, service } = createTestApp();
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
      .expect('X-RateLimit-Remaining', '29');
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

  it('limits assets and unknown API routes before authorization independently of guard', async () => {
    const { env, service } = createTestApp();
    const authorize = vi.fn(
      async () => ({ allowed: true, mode: 'FREE_PASS', chargeUsd: 0 }) as const,
    );
    const app = createCarapaceApp({
      env,
      service,
      paymentGate: { name: 'test', authorize },
    });
    for (let i = 0; i < 30; i++) {
      const response = await request(app).get('/api/v1/assets').expect(200);
      expect(response.headers['x-ratelimit-remaining']).toBe(String(29 - i));
    }
    await request(app).get('/api/v1/unknown').expect(429);
    await request(app).get('/api/v1/assets').expect(429);
    expect(authorize).toHaveBeenCalledTimes(30);
    await request(app).get('/api/v1/presets').expect(200);
    await request(app)
      .get('/api/v1/assets')
      .set('X-Forwarded-For', '192.0.2.1')
      .expect(200);
  });

  it('supports injecting a custom rateLimiter into createCarapaceApp', async () => {
    const { env, service } = createTestApp();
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

  it('handles OPTIONS preflight, missing memo replay fixture 404, and upstream Jupiter build 502 cleanly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Upstream unavailable' }, 503)),
    );
    mockLiveSwapInputs();
    const { app } = createTestApp('auto');

    const preflight = await request(app).options('/api/v1/guard/solana');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('*');

    const missingSwapReplay = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mode: 'memo_only',
        mint: TAKER_WALLET,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
      });
    expect(missingSwapReplay.status).toBe(404);
    expect(missingSwapReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');

    const upstreamFail = await request(app)
      .post('/api/v1/swap/build?mode=live')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(upstreamFail.status).toBe(502);
    expect(upstreamFail.body.error).toBe('UPSTREAM_BUILD_FAILED');

    const limited = vi.fn(
      async () =>
        new Response(null, { status: 429, headers: { 'Retry-After': '20' } }),
    );
    vi.stubGlobal('fetch', limited);
    mockLiveSwapInputs();
    const rateLimited = await request(app)
      .post('/api/v1/swap/build?mode=live')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'swap_with_memo',
      });
    expect(rateLimited.status).toBe(502);
    expect(rateLimited.headers['retry-after']).toBe('20');
    expect(rateLimited.body.message).toBe('JUPITER_BUILD_FAILED_429');
    expect(limited).toHaveBeenCalledTimes(1);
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

    mockLiveSwapInputs();
    const oversizedSwap = await request(app)
      .post('/api/v1/swap/build?mode=live')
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
    mockLiveSwapInputs();
    const builtFirstBuy = await request(app)
      .post('/api/v1/swap/build?mode=live')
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
    expect(parsedBuild.preflight?.intermediateAtasCreated).toEqual([]);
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

  it('short-circuits stale DIA WAIT_STALE_NAV at $0.00 LLM cost, returns 422 without ack, and clamps slippage to 150 bps with ack', async () => {
    const nowMs = Date.parse('2026-12-22T15:30:00Z');
    const nowSec = Math.floor(nowMs / 1000);
    const buildUrls: string[] = [];
    const baseSwapMock = mockJupiterAndRpcFetch();
    const respondToken = (url: string): Response | null => {
      if (url.startsWith('https://pro-api.coingecko.com/'))
        return jsonResponse({}, 404);
      if (url.includes('/tokens/') && url.endsWith('/info')) {
        return jsonResponse({
          data: {
            attributes: {
              symbol: 'NVDAx',
              gt_verified: true,
              gt_score: 82,
              categories: ['Tokenized Stocks'],
            },
          },
        });
      }
      if (url.includes('/tokens/') && url.endsWith('/pools')) {
        return jsonResponse({
          data: [
            {
              type: 'pool',
              attributes: {
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '3000000',
                volume_usd: { h24: '4000000' },
                transactions: {
                  h24: { buys: 500, sells: 500, unique_traders: 400 },
                },
              },
            },
          ],
        });
      }
      if (url.includes('/tokens/')) {
        return jsonResponse({
          data: {
            attributes: {
              symbol: 'NVDAx',
              price_usd: '125.00',
              fdv_usd: '80000000',
              total_reserve_in_usd: '3000000',
              volume_usd: { h24: '4000000' },
            },
          },
        });
      }
      return null;
    };
    const respondEquityRef = (url: string): Response | null => {
      if (url === 'https://api.diadata.org/v2/assets') {
        return jsonResponse([
          { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
          { Group: 'etfs', Symbol: 'SPY', Quote: 'USD' },
        ]);
      }
      if (url === 'https://api.diadata.org/v2/quotation/stocks/NVDA') {
        return jsonResponse({
          Symbol: 'NVDA',
          Price: 125.0,
          Time: new Date((nowSec - 1_200) * 1000).toISOString(),
          Quote: 'USD',
          Stale: false,
        });
      }
      if (url.endsWith('/price-data')) {
        return jsonResponse({ error: 'no issuer quote' }, 404);
      }
      if (
        url.startsWith('https://api.xstocks.fi/api/v2/public/system/status/')
      ) {
        return jsonResponse({
          symbol: 'NVDAx',
          isMarketTradingHalted: false,
          isAtomicTradingHalted: false,
        });
      }
      if (url.startsWith('https://api.xstocks.fi/')) {
        return jsonResponse({
          underlyingSymbol: 'NVDA',
          isTradingHalted: false,
          underlying: {
            currency: 'USD',
            exchange: { country: 'US' },
          },
          trading: {
            currency: 'USD',
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'market',
            openNow: true,
          },
        });
      }
      return null;
    };
    const respondRpc = (
      input: RequestInfo | URL,
      init: RequestInit,
    ): Response | Promise<Response> => {
      const parsedBody = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
      };
      if (parsedBody.method === 'getAccountInfo') {
        return jsonResponse({
          result: {
            context: { slot: 481739999 },
            value: {
              owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              data: {
                program: 'spl-token',
                parsed: {
                  type: 'mint',
                  info: {
                    decimals: 8,
                    supply: '100000000000',
                    mintAuthority: null,
                    freezeAuthority: null,
                  },
                },
              },
            },
          },
        });
      }
      if (parsedBody.method === 'getMultipleAccounts')
        return jsonResponse({
          result: {
            value: [
              {
                lamports: 50_000_000,
                owner: '11111111111111111111111111111111',
              },
              null,
              {
                lamports: 2039280,
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                data: {
                  parsed: {
                    type: 'account',
                    info: {
                      state: 'initialized',
                      tokenAmount: { amount: '10000000000' },
                    },
                  },
                },
              },
            ],
          },
        });
      if (parsedBody.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: { value: [{ address: 'Holder1', amount: '20000000000' }] },
        });
      }
      return baseSwapMock(input, init);
    };
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const tokenRes = respondToken(url) ?? respondEquityRef(url);
        if (tokenRes) return tokenRes;
        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          return url.includes(`outputMint=${NVDAX_MINT}`)
            ? jsonResponse({ outAmount: '80000000', router: 'metis' })
            : jsonResponse({ outAmount: '99700000', router: 'metis' });
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          buildUrls.push(url);
          return baseSwapMock(input, init);
        }
        if (init?.method === 'POST') return respondRpc(input, init);
        return jsonResponse({}, 404);
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => nowMs,
    });
    const app = createCarapaceApp({ env, service });

    const guardRes = await request(app).post('/api/v1/guard/solana').send({
      mint: NVDAX_MINT,
      amountAtomic: '100000000',
      mode: 'live',
      explain: true,
    });
    expect(guardRes.status).toBe(200);
    const guard = SolanaGuardResponseSchema.parse(guardRes.body);
    expect(guard.verdict).toBe('WAIT_STALE_NAV');
    expect(guard.reasonCodes).toContain('EQUITY_REFERENCE_STALE');
    expect(guard.telemetry.xstockPeg.referenceStatus).toBe('STALE');
    expect(guard.telemetry.xstockPeg.referenceSource).toBe('DIA_LUMINA');
    expect(guard.telemetry.xstockPeg.referenceAgeSeconds).toBe(1_200);
    expect(guard.narrative.status).toBe('SHORT_CIRCUITED');
    expect(guard.narrative.llmTelemetry.estimatedCostUsd).toBe(0);

    const unacked = await request(app).post('/api/v1/swap/build').send({
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: false,
      mode: 'swap_with_memo',
    });
    expect(unacked.status).toBe(422);
    expect(unacked.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'WAIT_STALE_NAV',
      requiresCautionAck: true,
    });

    const acked = await request(app).post('/api/v1/swap/build').send({
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 500,
      acknowledgeCaution: true,
      mode: 'swap_with_memo',
    });
    expect(acked.status).toBe(200);
    const parsedAcked = SafeRouteBuildResponseSchema.parse(acked.body);
    expect(parsedAcked.memoText).toContain('carapace:v1|WAIT_STALE_NAV|');
    expect(buildUrls.at(-1) ?? '').toContain('slippageBps=150');
  });

  it('caps xStocks issuer fallback quotes to HTTP 200 CAUTION with ISSUER_QUOTE_UNVERIFIED_AGE', async () => {
    const SPYX_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
    const nowMs = Date.parse('2026-12-22T09:00:00Z');
    const baseSwapMock = mockJupiterAndRpcFetch();
    const respondSpyxCg = (url: string): Response | null => {
      if (url === 'https://api.xstocks.fi/api/v2/public/assets') {
        return jsonResponse({
          id: 'xstocks-ecosystem',
          data: [
            {
              id: 'sp500-xstocks',
              symbol: 'spyx',
              platforms: { solana: SPYX_MINT },
            },
          ],
        });
      }
      if (url.startsWith('https://pro-api.coingecko.com/')) {
        return jsonResponse({}, 404);
      }
      if (url.includes('/tokens/') && url.endsWith('/info')) {
        return jsonResponse({
          data: {
            attributes: {
              symbol: 'SPYx',
              gt_verified: true,
              gt_score: 90,
              categories: ['Tokenized Stocks'],
            },
          },
        });
      }
      if (url.includes('/tokens/') && url.endsWith('/pools')) {
        return jsonResponse({
          data: [
            {
              type: 'pool',
              attributes: {
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '3000000',
                volume_usd: { h24: '4000000' },
                transactions: {
                  h24: { buys: 500, sells: 500, unique_traders: 400 },
                },
              },
            },
          ],
        });
      }
      if (url.includes('/tokens/')) {
        return jsonResponse({
          data: {
            attributes: {
              symbol: 'SPYx',
              price_usd: '600.00',
              fdv_usd: '80000000',
              total_reserve_in_usd: '3000000',
              volume_usd: { h24: '4000000' },
            },
          },
        });
      }
      return null;
    };
    const respondSpyxEquity = (url: string): Response | null => {
      if (
        url === 'https://api.xstocks.fi/api/v2/public/assets/SPYx/price-data'
      ) {
        return jsonResponse({ quote: 600.0 });
      }
      if (url === 'https://api.xstocks.fi/api/v2/public/system/status/SPYx') {
        return jsonResponse({
          symbol: 'SPYx',
          isMarketTradingHalted: false,
          isAtomicTradingHalted: false,
        });
      }
      if (url === 'https://api.xstocks.fi/api/v2/public/assets/SPYx') {
        return jsonResponse({
          underlyingSymbol: 'SPY',
          isTradingHalted: false,
          underlying: { currency: 'USD', exchange: { country: 'US' } },
          trading: {
            currency: 'USD',
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'extended',
            openNow: true,
          },
        });
      }
      return null;
    };
    const respondSpyxRpc = (
      input: RequestInfo | URL,
      init: RequestInit,
    ): Response | Promise<Response> => {
      const parsedBody = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
      };
      if (parsedBody.method === 'getAccountInfo') {
        return jsonResponse({
          result: {
            context: { slot: 481739999 },
            value: {
              owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              data: {
                program: 'spl-token',
                parsed: {
                  type: 'mint',
                  info: {
                    decimals: 8,
                    supply: '100000000000',
                    mintAuthority: null,
                    freezeAuthority: null,
                  },
                },
              },
            },
          },
        });
      }
      if (parsedBody.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: { value: [{ address: 'Holder1', amount: '20000000000' }] },
        });
      }
      return baseSwapMock(input, init);
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const mocked = respondSpyxCg(url) ?? respondSpyxEquity(url);
        if (mocked) return mocked;
        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          return url.includes(`outputMint=${SPYX_MINT}`)
            ? jsonResponse({ outAmount: '16666666', router: 'metis' })
            : jsonResponse({ outAmount: '99700000', router: 'metis' });
        }
        if (init?.method === 'POST') return respondSpyxRpc(input, init);
        return jsonResponse({}, 404);
      }),
    );

    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => nowMs,
    });
    const app = createCarapaceApp({ env, service });

    const res = await request(app).post('/api/v1/guard/solana').send({
      mint: SPYX_MINT,
      amountAtomic: '100000000',
      mode: 'live',
      explain: false,
    });
    expect(res.status).toBe(200);
    const guard = SolanaGuardResponseSchema.parse(res.body);
    expect(guard.verdict).toBe('CAUTION');
    expect(guard.reasonCodes).toContain('ISSUER_QUOTE_UNVERIFIED_AGE');
    expect(guard.reasonCodes).toContain('EQUITY_OFF_HOURS');
    expect(guard.telemetry.xstockPeg.referenceStatus).toBe('UNVERIFIED_AGE');
    expect(guard.telemetry.xstockPeg.referenceSource).toBe('XSTOCKS_ISSUER');
  });
});

describe('Carapace HTTP API — Issue #29 retryable 503, Cache-Control: no-store, and RWA preservation', () => {
  const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
  const WSOL_MINT_TEST = 'So11111111111111111111111111111111111111112';

  interface TslaxMockState {
    failRpc: boolean;
    failJupiterOrder: boolean;
    failCoinGecko: boolean;
    failEquityRef: boolean;
    onOrderCall?: () => void;
    onCoinGeckoCall?: () => void;
  }

  function mockTslaxCoinGecko(
    url: string,
    state: TslaxMockState,
  ): Response | null {
    if (url.includes('/rwas/issuers/')) return jsonResponse({ data: [] }, 404);
    if (!url.includes('/tokens/')) return null;
    if (url.endsWith('/info')) {
      return state.failCoinGecko
        ? jsonResponse({ error: 'cg down' }, 503)
        : jsonResponse({
            data: {
              attributes: {
                symbol: 'TSLAx',
                name: 'Tesla xStock',
                gt_verified: true,
                gt_score: 92,
                mint_authority: true,
                freeze_authority: true,
              },
            },
          });
    }
    if (url.endsWith('/pools')) {
      return state.failCoinGecko
        ? jsonResponse({ error: 'cg down' }, 503)
        : jsonResponse({
            data: [
              {
                type: 'pool',
                attributes: {
                  address: 'PoolTsla11111111111111111111111111111111111',
                  pool_created_at: '2025-01-01T00:00:00Z',
                  reserve_in_usd: '2500000',
                  volume_usd: { h24: '500000' },
                  transactions: {
                    h24: { buys: 100, sells: 100, unique_traders: 80 },
                  },
                },
              },
            ],
          });
    }
    state.onCoinGeckoCall?.();
    return state.failCoinGecko
      ? jsonResponse({ error: 'cg down' }, 503)
      : jsonResponse({
          data: {
            attributes: {
              symbol: 'TSLAx',
              name: 'Tesla xStock',
              price_usd: '400.00',
              fdv_usd: '20000000',
              total_reserve_in_usd: '2500000',
              volume_usd: { h24: '500000' },
            },
          },
        });
  }

  function mockTslaxEquityRef(
    url: string,
    failEquityRef: boolean,
  ): Response | null {
    const { origin } = new URL(url);
    if (
      origin !== 'https://api.diadata.org' &&
      origin !== 'https://api.xstocks.fi'
    ) {
      return null;
    }
    if (failEquityRef) return jsonResponse({ error: 'equity ref down' }, 503);
    if (url === 'https://api.diadata.org/v2/assets') {
      return jsonResponse([{ Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' }]);
    }
    if (url === 'https://api.diadata.org/v2/quotation/stocks/TSLA') {
      return jsonResponse({
        Symbol: 'TSLA',
        Price: 400.0,
        Time: '2026-12-15T09:00:00Z',
        Quote: 'USD',
        Stale: false,
      });
    }
    if (url.includes('/system/status/')) {
      return jsonResponse({
        symbol: 'TSLAx',
        isMarketTradingHalted: false,
        isAtomicTradingHalted: false,
      });
    }
    if (url.endsWith('/price-data')) {
      return jsonResponse({ quote: 400.0 });
    }
    return jsonResponse({
      underlyingSymbol: 'TSLA',
      isTradingHalted: false,
      underlying: { currency: 'USD', exchange: { country: 'US' } },
      trading: {
        currency: 'USD',
        tradingHoursMode: 'TwentyFourFive',
        isTradingHalted: false,
        currentPeriod: 'market',
        openNow: true,
      },
    });
  }

  function mockTslaxRpc(
    init: RequestInit | undefined,
    failRpc: boolean,
  ): Response {
    const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
    if (failRpc && body.method === 'getAccountInfo') {
      return jsonResponse({ error: 'rpc timeout' }, 503);
    }
    if (body.method === 'getTokenLargestAccounts') {
      return jsonResponse({
        result: { value: [{ address: 'H1', amount: '100000000' }] },
      });
    }
    if (body.method === 'getMinimumBalanceForRentExemption') {
      return jsonResponse({ result: 1_500_000 });
    }
    if (body.method === 'getMultipleAccounts') {
      return jsonResponse({
        result: {
          value: [
            { lamports: 50_000_000, owner: '11111111111111111111111111111111' },
            null,
            {
              lamports: 2039280,
              owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              data: {
                parsed: {
                  type: 'account',
                  info: {
                    state: 'initialized',
                    tokenAmount: { amount: '10000000000' },
                  },
                },
              },
            },
          ],
        },
      });
    }
    if (body.method === 'simulateTransaction') {
      return jsonResponse({
        result: {
          value: { err: null, unitsConsumed: 180_000, logs: [] },
        },
      });
    }
    return jsonResponse({
      result: {
        context: { slot: 500 },
        value: {
          owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
          data: {
            program: 'spl-token-2022',
            parsed: {
              type: 'mint',
              info: {
                decimals: 8,
                supply: '100000000000',
                mintAuthority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
                freezeAuthority: '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c',
                extensions: [
                  {
                    extension: 'permanentDelegate',
                    state: {
                      delegate: 'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC',
                    },
                  },
                ],
              },
            },
          },
        },
      },
    });
  }

  function mockTslaxScenario(state: TslaxMockState) {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const cgRes = mockTslaxCoinGecko(url, state);
        if (cgRes) return cgRes;
        const eqRes = mockTslaxEquityRef(url, state.failEquityRef);
        if (eqRes) return eqRes;
        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          state.onOrderCall?.();
          if (state.failJupiterOrder) {
            return jsonResponse({ error: 'timeout' }, 503);
          }
          return url.includes(`outputMint=${TSLAX_MINT}`)
            ? jsonResponse({ outAmount: '1000000', router: 'metis' })
            : jsonResponse({ outAmount: '17350000', router: 'metis' });
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          return jsonResponse({
            inAmount: '17400000',
            outAmount: '1000000',
            otherAmountThreshold: '985000',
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
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
            outputMint: TSLAX_MINT,
          });
        }
        if (init?.method === 'POST') return mockTslaxRpc(init, state.failRpc);
        return jsonResponse({}, 404);
      },
    );
    vi.stubGlobal('fetch', fetchMock);
  }

  it('keeps COINGECKO_DEGRADED and EQUITY_REFERENCE_UNAVAILABLE at HTTP 200 CAUTION with no-store on COINGECKO_DEGRADED', async () => {
    let cgCalls = 0;
    const state = {
      failRpc: false,
      failJupiterOrder: false,
      failCoinGecko: true,
      failEquityRef: true,
      onCoinGeckoCall: () => {
        cgCalls += 1;
      },
    };
    mockTslaxScenario(state);

    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2026-12-15T15:00:00Z'),
    });
    const app = createCarapaceApp({ env, service });

    const cgDegradedRes = await request(app).get(
      `/api/v1/guard/solana/${TSLAX_MINT}?inputMint=${WSOL_MINT_TEST}&amountAtomic=17400000&mode=live`,
    );
    expect(cgDegradedRes.status).toBe(200);
    expect(cgDegradedRes.headers['cache-control']).toBe('no-store');
    expect(cgDegradedRes.body.verdict).toBe('CAUTION');
    expect(cgDegradedRes.body.reasonCodes).toContain('COINGECKO_DEGRADED');
    expect(cgDegradedRes.body.reasonCodes).toContain('REGULATED_RWA_AUTHORITY');
    const callsAfterDegraded = cgCalls;
    expect(callsAfterDegraded).toBeGreaterThan(0);

    // CoinGecko recovers, equity ref fails -> still HTTP 200 CAUTION (never 503) and re-evaluates fresh
    state.failCoinGecko = false;
    state.failEquityRef = true;
    const eqUnavailableRes = await request(app).get(
      `/api/v1/guard/solana/${TSLAX_MINT}?inputMint=${WSOL_MINT_TEST}&amountAtomic=17400000&mode=live`,
    );
    expect(eqUnavailableRes.status).toBe(200);
    expect(eqUnavailableRes.body.verdict).toBe('CAUTION');
    expect(eqUnavailableRes.body.reasonCodes).toContain(
      'EQUITY_REFERENCE_UNAVAILABLE',
    );
    expect(eqUnavailableRes.body.reasonCodes).not.toContain(
      'COINGECKO_DEGRADED',
    );
    expect(cgCalls).toBeGreaterThan(callsAfterDegraded);
  });

  it('returns uncached HTTP 503 GUARD_UPSTREAM_DEGRADED on transient RPC/Jupiter timeouts and recovers on immediate retry', async () => {
    let clockMs = Date.parse('2026-12-15T09:00:00Z');
    let orderCalls = 0;
    const state = {
      failRpc: true,
      failJupiterOrder: true,
      failCoinGecko: false,
      failEquityRef: true,
      onOrderCall: () => {
        orderCalls += 1;
      },
    };
    mockTslaxScenario(state);

    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => clockMs,
    });
    const app = createCarapaceApp({ env, service, now: () => clockMs });

    const swapPayload = {
      mint: TSLAX_MINT,
      inputMint: WSOL_MINT_TEST,
      amountAtomic: '17400000',
      takerPublicKey: TAKER_WALLET,
      slippageBps: 150,
      acknowledgeCaution: true,
    };

    const degradedPost = await request(app).post('/api/v1/guard/solana').send({
      mint: TSLAX_MINT,
      inputMint: WSOL_MINT_TEST,
      amountAtomic: '17400000',
      maxSlippageBps: 150,
      mode: 'live',
    });
    expect(degradedPost.status).toBe(503);
    expect(degradedPost.headers['cache-control']).toBe('no-store');
    expect(degradedPost.headers['retry-after']).toBe('2');
    expect(degradedPost.body).toMatchObject({
      error: 'GUARD_UPSTREAM_DEGRADED',
      retryable: true,
      retryAfterSeconds: 2,
    });
    expect(degradedPost.body.degradedReasonCodes).toContain(
      'SOLANA_RPC_DEGRADED',
    );
    expect(degradedPost.body.degradedReasonCodes).toContain(
      'JUPITER_QUOTE_TIMEOUT',
    );
    expect(degradedPost.body.reasonCodes).not.toContain(
      'REGULATED_RWA_AUTHORITY',
    );
    expect(degradedPost.body.reasonCodes).not.toContain(
      'MINT_AUTHORITY_ACTIVE',
    );
    expect(degradedPost.body.reasonCodes).not.toContain(
      'FREEZE_AUTHORITY_ACTIVE',
    );

    const degradedGet = await request(app).get(
      `/api/v1/guard/solana/${TSLAX_MINT}?inputMint=${WSOL_MINT_TEST}&amountAtomic=17400000&maxSlippageBps=150&mode=live`,
    );
    expect(degradedGet.status).toBe(503);
    expect(degradedGet.headers['cache-control']).toBe('no-store');
    expect(degradedGet.headers['retry-after']).toBe('2');

    const degradedSwap = await request(app)
      .post('/api/v1/swap/build')
      .send(swapPayload);
    expect(degradedSwap.status).toBe(503);
    expect(degradedSwap.headers['cache-control']).toBe('no-store');
    expect(degradedSwap.headers['retry-after']).toBe('2');
    expect(degradedSwap.body.error).toBe('GUARD_UPSTREAM_DEGRADED');
    expect(degradedSwap.body.retryable).toBe(true);
    expect(orderCalls).toBe(3);

    // Retry 2s later once upstreams recover -> succeeds immediately (no cached lock-in)
    clockMs += 2_000;
    state.failRpc = false;
    state.failJupiterOrder = false;
    state.failEquityRef = false;

    const recoveredGuard = await request(app)
      .post('/api/v1/guard/solana')
      .send({
        mint: TSLAX_MINT,
        inputMint: WSOL_MINT_TEST,
        amountAtomic: '17400000',
        maxSlippageBps: 150,
        mode: 'live',
      });
    expect(recoveredGuard.status).toBe(200);
    expect(recoveredGuard.body.verdict).toBe('EXECUTE');
    expect(recoveredGuard.body.reasonCodes).toContain(
      'REGULATED_RWA_AUTHORITY',
    );

    const recoveredSwap = await request(app)
      .post('/api/v1/swap/build')
      .send(swapPayload);
    expect(recoveredSwap.status).toBe(200);
    expect(SafeRouteBuildResponseSchema.parse(recoveredSwap.body)).toBeTruthy();
    expect(recoveredSwap.body.transactionVersion).toBe(0);
  });

  it('supports transactionVersion 0 and 1 on POST /api/v1/swap/build and returns 422 PRE_SIGN_SIMULATION_FAILED when simulation fails', async () => {
    const buildUrls: string[] = [];
    let simulationsUntilFailure = Number.POSITIVE_INFINITY;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          buildUrls.push(url);
          const isV1 = url.includes('transactionVersion=1');
          return jsonResponse({
            inAmount: '100000000',
            outAmount: '550000000',
            otherAmountThreshold: '544000000',
            priceImpactPct: '0.0002',
            router: 'Metis',
            slot: 481739999,
            transactionVersion: isV1 ? 1 : 0,
            computeUnitPrice: '200000',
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
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
          });
        }
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            method?: string;
          };
          if (body.method === 'simulateTransaction') {
            if (--simulationsUntilFailure === 0) {
              return jsonResponse({
                result: {
                  value: {
                    err: { InstructionError: [0, { Custom: 6001 }] },
                    logs: ['custom program error: 0x1771'],
                    unitsConsumed: 50_000,
                  },
                },
              });
            }
            return jsonResponse({
              result: {
                value: { err: null, unitsConsumed: 120_000, logs: [] },
              },
            });
          }
          if (body.method === 'getMinimumBalanceForRentExemption') {
            return jsonResponse({ result: 2_039_280 });
          }
          if (body.method === 'getMultipleAccounts') {
            return jsonResponse({
              result: { value: [{ lamports: 50_000_000 }, null] },
            });
          }
        }
        return jsonResponse({}, 404);
      }),
    );

    mockLiveSwapInputs({ customSimulation: true });
    const { app } = createTestApp('auto');
    const v1Res = await request(app).post('/api/v1/swap/build?mode=live').send({
      mint: JUP_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      transactionVersion: 1,
    });
    expect(v1Res.status).toBe(200);
    expect(SafeRouteBuildResponseSchema.parse(v1Res.body)).toMatchObject({
      transactionVersion: 1,
    });
    const parsedBuildUrl = new URL(buildUrls[0] ?? '');
    expect(parsedBuildUrl.searchParams.get('transactionVersion')).toBe('1');
    expect(parsedBuildUrl.searchParams.has('maxBytes')).toBe(false);

    simulationsUntilFailure = 2;
    const failedRes = await request(app)
      .post('/api/v1/swap/build?mode=live')
      .send({
        mint: JUP_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        transactionVersion: 1,
      });
    expect(failedRes.status).toBe(422);
    expect(failedRes.body).toMatchObject({
      error: 'PRE_SIGN_SIMULATION_FAILED',
      pass: 'final',
      transactionVersion: 1,
      verdict: 'EXECUTE',
      reason: 'SLIPPAGE_TOLERANCE_EXCEEDED',
      blockhashRefreshed: false,
      blockhashRefreshAttempts: 0,
    });
    expect(failedRes.body.retryable).toBeUndefined();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let refreshCount = 0;
      let simCount = 0;
      const handleStaleBlockhashRpc = (method: string | undefined) => {
        if (method === 'getLatestBlockhash') {
          refreshCount += 1;
          return jsonResponse({
            result: {
              context: { slot: 481740400 },
              value: {
                blockhash:
                  refreshCount === 1
                    ? '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'
                    : '1thX6LZfHDZZKUs92febYZhYRcXddmzfzF2NvTkPNE',
                lastValidBlockHeight: 481740550 - refreshCount * 10,
              },
            },
          });
        }
        if (method === 'simulateTransaction') {
          simCount += 1;
          return jsonResponse({
            result: {
              value:
                simCount === 1
                  ? { err: null, unitsConsumed: 120_000, logs: [] }
                  : { err: 'BlockhashNotFound', logs: [] },
            },
          });
        }
        if (method === 'getMinimumBalanceForRentExemption') {
          return jsonResponse({ result: 2_039_280 });
        }
        if (method === 'getMultipleAccounts') {
          return jsonResponse({
            result: { value: [{ lamports: 50_000_000 }, null] },
          });
        }
        return jsonResponse({}, 404);
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
            return jsonResponse({
              inAmount: '100000000',
              outAmount: '550000000',
              otherAmountThreshold: '544000000',
              priceImpactPct: '0.0002',
              router: 'Metis',
              slot: 481739999,
              transactionVersion: 1,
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
                blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
                lastValidBlockHeight: 481740500,
              },
            });
          }
          if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body ?? '{}')) as {
              method?: string;
            };
            return handleStaleBlockhashRpc(body.method);
          }
          return jsonResponse({}, 404);
        }),
      );

      mockLiveSwapInputs({ customSimulation: true });
      const staleRes = await request(app)
        .post('/api/v1/swap/build?mode=live')
        .send({
          mint: JUP_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          transactionVersion: 1,
        });
      expect(staleRes.status).toBe(503);
      expect(staleRes.headers['cache-control']).toBe('no-store');
      expect(staleRes.headers['retry-after']).toBe('2');
      expect(staleRes.body).toMatchObject({
        error: 'PRE_SIGN_SIMULATION_FAILED',
        pass: 'final',
        transactionVersion: 1,
        detail: 'BlockhashNotFound',
        blockhashRefreshed: true,
        blockhashRefreshAttempts: 2,
        retryable: true,
        retryAfterSeconds: 2,
      });
      expect(JSON.stringify(staleRes.body)).not.toContain('solana.com');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('issue #30: guards and builds TSLAx -> SOL sell end-to-end via HTTP without ZERO_SUPPLY_MINT block', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const nowMs = Date.now() + 3 * 86_400_000;
    const nowSec = Math.floor(nowMs / 1000);
    vi.setSystemTime(nowMs);
    const routes: Array<readonly [string, unknown]> = [
      ['/rwas/issuers/', { tokens: [] }],
      [
        '/pools',
        {
          data: [
            {
              type: 'pool',
              attributes: {
                address: 'PoolSolSell11111111111111111111111111111111',
                pool_created_at: '2024-01-01T00:00:00Z',
                reserve_in_usd: '5000000',
                volume_usd: { h24: '2000000' },
              },
            },
          ],
        },
      ],
      ['/info', { data: { attributes: { gt_verified: true, gt_score: 95 } } }],
      [
        `/tokens/${WSOL_MINT_TEST}`,
        {
          data: {
            attributes: {
              symbol: 'SOL',
              price_usd: '125.00',
              total_reserve_in_usd: '50000000',
              volume_usd: { h24: '20000000' },
            },
          },
        },
      ],
      [
        `/tokens/${TSLAX_MINT}`,
        {
          data: {
            attributes: {
              symbol: 'TSLAx',
              price_usd: '400.00',
              total_reserve_in_usd: '2500000',
              volume_usd: { h24: '500000' },
            },
          },
        },
      ],
      [
        'api.xstocks.fi/api/v2/public/system/status/',
        {
          symbol: 'TSLAx',
          isMarketTradingHalted: false,
          isAtomicTradingHalted: false,
        },
      ],
      [
        'api.xstocks.fi/api/v2/public/assets/',
        {
          underlyingSymbol: 'TSLA',
          isTradingHalted: false,
          underlying: { currency: 'USD', exchange: { country: 'US' } },
          trading: {
            currency: 'USD',
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'market',
            openNow: true,
          },
        },
      ],
      [
        'api.diadata.org/v2/assets',
        [{ Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' }],
      ],
      [
        'api.diadata.org/v2/quotation/stocks/TSLA',
        {
          Symbol: 'TSLA',
          Price: 400.0,
          Time: new Date((nowSec - 10) * 1000).toISOString(),
          Quote: 'USD',
          Stale: false,
        },
      ],
      [
        'https://api.jup.ag/swap/v2/build',
        {
          inAmount: '256510',
          outAmount: '17373822',
          otherAmountThreshold: '17113214',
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
            blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
            lastValidBlockHeight: 481740500,
          },
          outputMint: WSOL_MINT_TEST,
        },
      ],
      [
        `outputMint=${WSOL_MINT_TEST}`,
        { outAmount: '17373822', inUsdValue: '2.17', router: 'metis' },
      ],
      [
        'https://api.jup.ag/swap/v2/order',
        { outAmount: '256000', router: 'metis' },
      ],
    ];
    const mockRpc = (init: RequestInit): Response => {
      const body = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getMinimumBalanceForRentExemption') {
        return jsonResponse({ result: 1_500_000 });
      }
      if (body.method === 'simulateTransaction') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: { err: null, logs: [], unitsConsumed: 120_000 },
          },
        });
      }
      if (body.method === 'getMultipleAccounts') {
        const requested = (body.params?.[0] as string[]) ?? [];
        return jsonResponse({
          result: {
            value: requested.map((addr) =>
              addr === TAKER_WALLET
                ? {
                    lamports: 50_000_000,
                    owner: '11111111111111111111111111111111',
                  }
                : {
                    lamports: 1_500_000,
                    owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
                    data: {
                      parsed: {
                        type: 'account',
                        info: {
                          state: 'initialized',
                          tokenAmount: { amount: '500000' },
                        },
                      },
                    },
                  },
            ),
          },
        });
      }
      const isSol = body.params?.[0] === WSOL_MINT_TEST;
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: isSol
              ? 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
              : 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
            data: {
              program: isSol ? 'spl-token' : 'spl-token-2022',
              parsed: {
                type: 'mint',
                info: {
                  decimals: isSol ? 9 : 8,
                  supply: isSol ? '0' : '100000000000',
                  mintAuthority: isSol
                    ? null
                    : '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
                  freezeAuthority: isSol
                    ? null
                    : '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c',
                },
              },
            },
          },
        },
      });
    };
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.endsWith('/price-data')) return jsonResponse({}, 404);
          const hit = routes.find(([needle]) => url.includes(needle));
          if (hit) return jsonResponse(hit[1]);
          return init?.method === 'POST'
            ? mockRpc(init)
            : jsonResponse({}, 404);
        }),
      );

      const env = parseApiEnv({
        PUBLIC_BASE_URL: 'https://api.carapace.test',
        COINGECKO_MODE: 'auto',
      });
      const service = createSolanaGuardService({
        coingeckoMode: 'auto',
        now: () => nowMs,
      });
      const app = createCarapaceApp({ env, service, now: () => nowMs });

      const guardRes = await request(app).post('/api/v1/guard/solana').send({
        mint: WSOL_MINT_TEST,
        inputMint: TSLAX_MINT,
        amountAtomic: '256510',
        mode: 'live',
      });
      expect(guardRes.status).toBe(200);
      expect(guardRes.body.verdict).toBe('EXECUTE');
      expect(guardRes.body.reasonCodes).not.toContain('ZERO_SUPPLY_MINT');
      expect(guardRes.body.telemetry.xstockPeg.isXStock).toBe(true);
      expect(guardRes.body.telemetry.xstockPeg.underlyingTicker).toBe('TSLA');

      const buildRes = await request(app).post('/api/v1/swap/build').send({
        mint: WSOL_MINT_TEST,
        inputMint: TSLAX_MINT,
        amountAtomic: '256510',
        takerPublicKey: TAKER_WALLET,
        slippageBps: 150,
      });
      expect(buildRes.status).toBe(200);
      const parsed = SafeRouteBuildResponseSchema.parse(buildRes.body);
      expect(parsed.inputMint).toBe(TSLAX_MINT);
      expect(parsed.inputMintSymbol).toBe('TSLAx');
      expect(parsed.inputMintDecimals).toBe(8);
      expect(parsed.preflight?.hasSufficientInputBalance).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('issue #38: refuses underfunded live swap/build requests with structured 422/503 payloads while allowing memo_only', async () => {
    const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
    const tslaFeed =
      '16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1';
    const usdcAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      USDC_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();
    const tslaxAta = deriveAssociatedTokenAddress(
      TAKER_WALLET,
      TSLAX_MINT,
      TOKEN_2022_PROGRAM_ID,
    ).toBase58();

    vi.useFakeTimers({ toFake: ['Date'] });
    const nowMs = Date.now() + 4 * 86_400_000;
    const nowSec = Math.floor(nowMs / 1000);
    vi.setSystemTime(nowMs);

    const state = {
      walletLamports: 50_000_000,
      usdcAtomic: '999322' as string | null,
      tslaxAtomic: null as string | null,
      failBalances: false,
    };

    const httpRoutes: Array<readonly [string, unknown]> = [
      ['/rwas/issuers/', { tokens: [] }],
      [
        '/pools',
        {
          data: [
            {
              type: 'pool',
              attributes: {
                pool_created_at: '2025-01-01T00:00:00Z',
                reserve_in_usd: '2500000',
                volume_usd: { h24: '500000' },
                transactions: {
                  h24: { buys: 50, sells: 50, unique_traders: 40 },
                },
              },
            },
          ],
        },
      ],
      ['/info', { data: { attributes: { gt_verified: true, gt_score: 95 } } }],
      [
        `/tokens/${USDC_MINT}`,
        {
          data: {
            attributes: {
              symbol: 'USDC',
              price_usd: '1.00',
              total_reserve_in_usd: '50000000',
              volume_usd: { h24: '20000000' },
            },
          },
        },
      ],
      [
        `/tokens/${TSLAX_MINT}`,
        {
          data: {
            attributes: {
              symbol: 'TSLAx',
              price_usd: '400.00',
              total_reserve_in_usd: '2500000',
              volume_usd: { h24: '500000' },
            },
          },
        },
      ],
      [
        'api.xstocks.fi',
        {
          isTradingHalted: false,
          trading: {
            tradingHoursMode: 'TwentyFourFive',
            isTradingHalted: false,
            currentPeriod: 'market',
            openNow: true,
          },
        },
      ],
      [
        '/price_feeds',
        [
          {
            id: tslaFeed,
            market_hours: { is_open: true },
            attributes: {
              asset_type: 'equity',
              quote_currency: 'USD',
              symbol: 'Equity.US.TSLA/USD',
            },
          },
        ],
      ],
      [
        '/updates/price/latest',
        {
          parsed: [
            {
              id: tslaFeed,
              price: {
                price: '40000000000',
                conf: '10000000',
                expo: -8,
                publish_time: nowSec - 10,
              },
            },
          ],
        },
      ],
    ];

    const tokenAccount = (owner: string, amount: string) => ({
      lamports: 1_500_000,
      owner,
      data: {
        parsed: {
          type: 'account',
          info: { state: 'initialized', tokenAmount: { amount } },
        },
      },
    });

    const resolveAccounts = (requested: readonly string[]) => {
      if (state.failBalances) {
        return jsonResponse({ error: { code: -32005, message: 'busy' } });
      }
      return jsonResponse({
        result: {
          value: requested.map((addr) => {
            if (addr === TAKER_WALLET) {
              return {
                lamports: state.walletLamports,
                owner: '11111111111111111111111111111111',
              };
            }
            if (addr === usdcAta && state.usdcAtomic !== null) {
              return tokenAccount(SPL_TOKEN_PROGRAM_ID, state.usdcAtomic);
            }
            if (addr === tslaxAta && state.tslaxAtomic !== null) {
              return tokenAccount(TOKEN_2022_PROGRAM_ID, state.tslaxAtomic);
            }
            return null;
          }),
        },
      });
    };

    let simulateCalls = 0;
    const mockRpc = (init: RequestInit): Response => {
      const body = JSON.parse(String(init.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getLatestBlockhash') {
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: {
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
          },
        });
      }
      if (body.method === 'getMinimumBalanceForRentExemption') {
        return jsonResponse({ result: 1_500_000 });
      }
      if (body.method === 'getTokenLargestAccounts') {
        return jsonResponse({
          result: { value: [{ address: 'H1', amount: '1000000000' }] },
        });
      }
      if (body.method === 'simulateTransaction') {
        simulateCalls++;
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: { err: null, logs: [], unitsConsumed: 120_000 },
          },
        });
      }
      if (body.method === 'getMultipleAccounts') {
        return resolveAccounts((body.params?.[0] as string[]) ?? []);
      }
      const isUsdc = body.params?.[0] === USDC_MINT;
      return jsonResponse({
        result: {
          context: { slot: 500 },
          value: {
            owner: isUsdc ? SPL_TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID,
            data: {
              program: isUsdc ? 'spl-token' : 'spl-token-2022',
              parsed: {
                type: 'mint',
                info: {
                  decimals: isUsdc ? 6 : 8,
                  supply: '100000000000',
                  ...fundingMintRoles(isUsdc),
                },
              },
            },
          },
        },
      });
    };

    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          const hit = httpRoutes.find(([needle]) => url.includes(needle));
          if (hit) return jsonResponse(hit[1]);
          if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
            const parsed = new URL(url);
            const outputMint =
              parsed.searchParams.get('outputMint') ?? TSLAX_MINT;
            const inAmount = parsed.searchParams.get('amount') ?? '5000000';
            return jsonResponse({
              inAmount,
              outAmount: '253266',
              otherAmountThreshold: '250000',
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
                blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
                lastValidBlockHeight: 481740500,
              },
              outputMint,
            });
          }
          if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
            const parsed = new URL(url);
            const inputMint = parsed.searchParams.get('inputMint');
            const outputMint = parsed.searchParams.get('outputMint');
            const amount = BigInt(parsed.searchParams.get('amount') ?? '0');
            if (inputMint === USDC_MINT && outputMint === TSLAX_MINT) {
              return jsonResponse({
                outAmount: (amount / 4n).toString(),
                inUsdValue: '5.00',
                router: 'metis',
              });
            }
            return jsonResponse({
              outAmount: (amount * 4n).toString(),
              inUsdValue: '1.01',
              router: 'metis',
            });
          }
          return init?.method === 'POST'
            ? mockRpc(init)
            : jsonResponse({}, 404);
        }),
      );

      const env = parseApiEnv({
        PUBLIC_BASE_URL: 'https://api.carapace.test',
        COINGECKO_MODE: 'auto',
      });
      const service = createSolanaGuardService({
        coingeckoMode: 'auto',
        now: () => nowMs,
      });
      const app = createCarapaceApp({ env, service, now: () => nowMs });

      // 1. Buy 5 USDC of TSLAx with 0.999322 USDC
      const buyRes = await request(app).post('/api/v1/swap/build').send({
        mint: TSLAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '5000000',
        takerPublicKey: TAKER_WALLET,
        slippageBps: 100,
        acknowledgeCaution: true,
      });
      expect(buyRes.status).toBe(422);
      expect(buyRes.body.unsignedTransactionBase64).toBeUndefined();
      const buyErr = SwapFundingErrorSchema.parse(buyRes.body);
      expect(buyErr.error).toBe('INSUFFICIENT_USDC_BALANCE');
      expect(buyErr.walletInputBalanceAtomic).toBe('999322');
      expect(buyErr.requiredInputAmountAtomic).toBe('5000000');
      expect(buyErr.preflight.hasSufficientInputBalance).toBe(false);
      expect(simulateCalls).toBe(0);

      // 2. Sell 0.00253266 TSLAx with 0 balance
      const sellRes = await request(app).post('/api/v1/swap/build').send({
        mint: USDC_MINT,
        inputMint: TSLAX_MINT,
        amountAtomic: '253266',
        takerPublicKey: TAKER_WALLET,
        slippageBps: 100,
        acknowledgeCaution: true,
      });
      expect(sellRes.status).toBe(422);
      expect(sellRes.body.unsignedTransactionBase64).toBeUndefined();
      const sellErr = SwapFundingErrorSchema.parse(sellRes.body);
      expect(sellErr.error).toBe('INSUFFICIENT_INPUT_BALANCE');
      expect(sellErr.inputMintSymbol).toBe('TSLAx');
      expect(sellErr.inputMintDecimals).toBe(8);
      expect(sellErr.walletInputBalanceAtomic).toBe('0');
      expect(sellErr.requiredInputAmountAtomic).toBe('253266');
      expect(sellErr.message).toContain('0.00253266 TSLAx');
      expect(sellErr.preflight.hasSufficientInputBalance).toBe(false);

      // 3. Insufficient SOL
      state.usdcAtomic = '10000000';
      state.walletLamports = 500_000;
      const solRes = await request(app).post('/api/v1/swap/build').send({
        mint: TSLAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '5000000',
        takerPublicKey: TAKER_WALLET,
        slippageBps: 100,
        acknowledgeCaution: true,
      });
      expect(solRes.status).toBe(422);
      expect(solRes.body.unsignedTransactionBase64).toBeUndefined();
      const solErr = SwapFundingErrorSchema.parse(solRes.body);
      expect(solErr.error).toBe('INSUFFICIENT_SOL');
      expect(solErr.walletSolLamports).toBe('500000');
      expect(solErr.preflight.hasSufficientSol).toBe(false);

      // 4. BALANCE_UNAVAILABLE (503 + no-store)
      state.failBalances = true;
      const unavailRes = await request(app).post('/api/v1/swap/build').send({
        mint: TSLAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '5000000',
        takerPublicKey: TAKER_WALLET,
        slippageBps: 100,
        acknowledgeCaution: true,
      });
      expect(unavailRes.status).toBe(503);
      expect(unavailRes.headers['cache-control']).toBe('no-store');
      expect(unavailRes.body.unsignedTransactionBase64).toBeUndefined();
      const unavailErr = SwapFundingErrorSchema.parse(unavailRes.body);
      expect(unavailErr.error).toBe('BALANCE_UNAVAILABLE');
      expect(unavailErr.walletInputBalanceAtomic).toBeNull();
      expect(unavailErr.walletSolLamports).toBeNull();

      // 5. memo_only still returns HTTP 200 on underfunded wallet
      state.failBalances = false;
      state.usdcAtomic = '999322';
      state.walletLamports = 50_000_000;
      const memoRes = await request(app).post('/api/v1/swap/build').send({
        mint: TSLAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '5000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'memo_only',
      });
      expect(memoRes.status).toBe(200);
      expect(SafeRouteBuildResponseSchema.parse(memoRes.body)).toMatchObject({
        simulationSummary: { router: 'CarapaceMemoV2' },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Carapace HTTP API — Issue #39 NO_POOL on-chain checks and non-mint detection', () => {
  const FRAG2_MINT = 'FRAG2gPNXozPpYcn2a8zK7YdtfNXCLsioZNwZXwTQ3cP';
  const WALLET_MINT = 'ANunp3yMievfkj2L6C7AgaQMyNPvY856bExwx1QqUNN2';
  const HOOK_PROGRAM = 'fragnAis7Bp6FTsMoa6YcH8UffhEw43Ph79qAiK3iF3';

  function stubIssue39Fetch(target: 'hook' | 'wallet'): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const parsed = new URL(url);
        if (
          parsed.hostname === 'api.geckoterminal.com' ||
          parsed.hostname === 'api.coingecko.com' ||
          parsed.hostname === 'pro-api.coingecko.com'
        ) {
          if (parsed.pathname.endsWith('/pools')) {
            return jsonResponse({ data: [] });
          }
          return jsonResponse({ errors: [{ status: '404' }] }, 404);
        }
        if (
          parsed.hostname === 'api.jup.ag' &&
          parsed.pathname === '/swap/v2/order'
        ) {
          return jsonResponse({
            errorCode: 'COULD_NOT_FIND_ANY_ROUTE',
            errorMessage: 'No route found',
          });
        }
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            method?: string;
          };
          if (body.method === 'getTokenLargestAccounts') {
            return jsonResponse({ result: { value: [] } });
          }
          if (body.method === 'getAccountInfo') {
            if (target === 'wallet') {
              return jsonResponse({
                jsonrpc: '2.0',
                result: {
                  context: { slot: 481739500 },
                  value: {
                    lamports: 12_345_678,
                    owner: '11111111111111111111111111111111',
                    data: ['', 'base64'],
                    executable: false,
                    rentEpoch: 0,
                  },
                },
              });
            }
            return jsonResponse({
              jsonrpc: '2.0',
              result: {
                context: { slot: 481739500 },
                value: {
                  owner: TOKEN_2022_PROGRAM_ID,
                  data: {
                    program: 'spl-token-2022',
                    parsed: {
                      type: 'mint',
                      info: {
                        decimals: 9,
                        supply: '100000000000',
                        isInitialized: true,
                        mintAuthority: null,
                        freezeAuthority: null,
                        extensions: [
                          {
                            extension: 'transferHook',
                            state: {
                              authority: null,
                              programId: HOOK_PROGRAM,
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            });
          }
        }
        throw new Error(`Unexpected fetch in issue #39 test: ${url}`);
      }),
    );
  }

  it('returns BLOCK_RISK with TOKEN2022_TRANSFER_HOOK for active transferHook mint with 0 pools and blocks swap/build', async () => {
    stubIssue39Fetch('hook');
    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2026-12-23T10:36:00Z'),
    });
    const app = createCarapaceApp({ env, service });

    const guardRes = await request(app).post('/api/v1/guard/solana').send({
      mint: FRAG2_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '990000',
    });
    expect(guardRes.status).toBe(200);
    const parsed = SolanaGuardResponseSchema.parse(guardRes.body);
    expect(parsed.verdict).toBe('BLOCK_RISK');
    expect(parsed.riskScore).toBe(100);
    expect(parsed.reasonCodes[0]).toBe('TOKEN2022_TRANSFER_HOOK');
    expect(parsed.reasonCodes).toContain('NO_ACTIVE_POOL');
    expect(parsed.reasonCodes).toContain('NO_ENTRY_ROUTE');
    expect(parsed.safeRoute.allowed).toBe(false);
    expect(parsed.narrative.status).toBe('SHORT_CIRCUITED');
    expect(parsed.narrative.llmTelemetry.estimatedCostUsd).toBe(0);

    const buildRes = await request(app).post('/api/v1/swap/build').send({
      mint: FRAG2_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '990000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
    });
    expect(buildRes.status).toBe(422);
    expect(buildRes.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'BLOCK_RISK',
    });
  });

  it('returns BLOCK_RISK with NOT_A_TOKEN_MINT for System Program wallet passed as mint and blocks swap/build', async () => {
    stubIssue39Fetch('wallet');
    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => Date.parse('2026-12-23T10:36:00Z'),
    });
    const app = createCarapaceApp({ env, service });

    const guardRes = await request(app).post('/api/v1/guard/solana').send({
      mint: WALLET_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '990000',
    });
    expect(guardRes.status).toBe(200);
    const parsed = SolanaGuardResponseSchema.parse(guardRes.body);
    expect(parsed.verdict).toBe('BLOCK_RISK');
    expect(parsed.riskScore).toBe(100);
    expect(parsed.reasonCodes).toEqual(['NOT_A_TOKEN_MINT']);
    expect(parsed.telemetry.tokenProgram).toBe('unknown');
    expect(parsed.flags[0]?.sourceUrl).toBe(
      `https://solscan.io/account/${WALLET_MINT}`,
    );
    expect(parsed.flags[0]?.message).not.toContain('Mint exists');
    expect(parsed.safeRoute.allowed).toBe(false);
    expect(parsed.narrative.status).toBe('SHORT_CIRCUITED');
    expect(parsed.narrative.llmTelemetry.estimatedCostUsd).toBe(0);

    const buildRes = await request(app).post('/api/v1/swap/build').send({
      mint: WALLET_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '990000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
    });
    expect(buildRes.status).toBe(422);
    expect(buildRes.body).toMatchObject({
      error: 'POLICY_GATE_BLOCKED',
      verdict: 'BLOCK_RISK',
    });
  });
});
