import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PresetsResponseSchema,
  SafeRouteBuildResponseSchema,
  SolanaGuardResponseSchema,
  SwapFundingErrorSchema,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
} from '@carapace/schemas';
import {
  BACKED_XSTOCKS_DELEGATE,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  BACKED_XSTOCKS_MINT_AUTHORITY,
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
const TSLAX_MINT = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB';
const AAPLX_MINT = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp';
const SPYX_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
const FAKE_NVDAX_MINT = 'XsFake1111111111111111111111111111111111111';
const NO_POOL_MINT = '9NoPoo11111111111111111111111111111111111111';
const TAKER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function backedXStockExtensions(
  delegate = BACKED_XSTOCKS_DELEGATE,
  freezeAuthority = BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  metadata?: {
    readonly mint: string;
    readonly symbol: string;
    readonly uri: string;
  },
) {
  return [
    {
      extension: 'permanentDelegate',
      state: { delegate },
    },
    {
      extension: 'pausableConfig',
      state: { authority: freezeAuthority, paused: false },
    },
    {
      extension: 'confidentialTransferMint',
      state: {
        auditorElgamalPubkey: null,
        authority: delegate,
        autoApproveNewAccounts: false,
      },
    },
    ...(metadata
      ? [
          {
            extension: 'tokenMetadata',
            state: {
              additionalMetadata: [],
              mint: metadata.mint,
              name: metadata.symbol,
              symbol: metadata.symbol,
              updateAuthority: delegate,
              uri: metadata.uri,
            },
          },
        ]
      : []),
  ];
}

function backedXStockMintAccountResult(
  slot = 481739999,
  options?: {
    readonly delegate?: string;
    readonly mintAuthority?: string | null;
    readonly freezeAuthority?: string | null;
    readonly metadata?: {
      readonly mint: string;
      readonly symbol: string;
      readonly uri: string;
    };
  },
) {
  const freezeAuthority =
    options?.freezeAuthority !== undefined
      ? options.freezeAuthority
      : BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY;
  const delegate = options?.delegate ?? BACKED_XSTOCKS_DELEGATE;
  return {
    result: {
      context: { slot },
      value: {
        owner: TOKEN_2022_PROGRAM_ID,
        data: {
          program: 'spl-token-2022',
          parsed: {
            type: 'mint',
            info: {
              decimals: 8,
              supply: '100000000000',
              isInitialized: true,
              mintAuthority:
                options?.mintAuthority !== undefined
                  ? options.mintAuthority
                  : BACKED_XSTOCKS_MINT_AUTHORITY,
              freezeAuthority,
              extensions: backedXStockExtensions(
                delegate,
                freezeAuthority ?? BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
                options?.metadata,
              ),
            },
          },
        },
      },
    },
  };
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
        const parsedBuild = new URL(url);
        return jsonResponse({
          inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
          outputMint: parsedBuild.searchParams.get('outputMint') ?? NVDAX_MINT,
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
  it('keeps the browser sample aligned with the offline guard response', async () => {
    const { app } = createTestApp();
    const bundle = JSON.parse(
      readFileSync(
        new URL('../../web/src/data/replay-snapshots.json', import.meta.url),
        'utf8',
      ),
    );
    expect(Object.keys(bundle.responsesByMint)).toEqual([NVDAX_MINT]);
    const sample = SolanaGuardResponseSchema.parse(
      bundle.responsesByMint[NVDAX_MINT],
    );
    const response = await request(app)
      .get(`/api/v1/guard/solana/${NVDAX_MINT}?mode=replay`)
      .expect(200);
    expect({ ...response.body, evaluatedAt: sample.evaluatedAt }).toEqual(
      sample,
    );
  });

  it('evaluates NVDAx replay preset, rejects ineligible mints with 422 UNSUPPORTED_INSTRUMENT, and exposes stock-only assets/presets', async () => {
    const { app } = createTestApp();

    const postNvdax = await request(app).post('/api/v1/guard/solana').send({
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      maxSlippageBps: 150,
      mode: 'replay',
      explain: true,
    });
    expect(postNvdax.status, 'NVDAx POST').toBe(200);
    const parsedPost = SolanaGuardResponseSchema.parse(postNvdax.body);
    expect(parsedPost.verdict).toBe('CAUTION');
    expect(parsedPost.dataMode).toBe('RECORDED_REPLAY');

    const getNvdax = await request(app).get(
      `/api/v1/guard/solana/${NVDAX_MINT}?inputMint=${USDC_MINT}&amountAtomic=100000000&maxSlippageBps=150&mode=replay&explain=true`,
    );
    expect(getNvdax.status, 'NVDAx GET').toBe(200);
    expect(getNvdax.headers['cache-control']).toBe(
      'public, max-age=15, stale-while-revalidate=45',
    );
    const parsedGet = SolanaGuardResponseSchema.parse(getNvdax.body);
    expect(parsedGet.verdict).toBe('CAUTION');
    expect(parsedGet.auditHash).toBe(parsedPost.auditHash);

    const unsupportedCases: ReadonlyArray<{
      readonly label: string;
      readonly mint: string;
    }> = [
      { label: 'JUP', mint: JUP_MINT },
      { label: 'BERN', mint: BERN_MINT },
      { label: 'ORDILINK', mint: ORDILINK_MINT },
      { label: 'no-pool', mint: NO_POOL_MINT },
    ];
    for (const testCase of unsupportedCases) {
      const postRes = await request(app).post('/api/v1/guard/solana').send({
        mint: testCase.mint,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        maxSlippageBps: 150,
        mode: 'replay',
        explain: false,
      });
      expect(postRes.status, `${testCase.label} POST`).toBe(422);
      expect(postRes.headers['cache-control']).toBe('no-store');
      expect(postRes.body.error).toBe('UNSUPPORTED_INSTRUMENT');

      const getRes = await request(app).get(
        `/api/v1/guard/solana/${testCase.mint}?inputMint=${USDC_MINT}&amountAtomic=100000000&maxSlippageBps=150&mode=replay&explain=false`,
      );
      expect(getRes.status, `${testCase.label} GET`).toBe(422);
      expect(getRes.headers['cache-control']).toBe('no-store');
      expect(getRes.body.error).toBe('UNSUPPORTED_INSTRUMENT');
    }

    const assets = await request(app).get('/api/v1/assets').expect(200);
    expect(assets.body).toHaveLength(4);
    expect(assets.body).toContainEqual(
      expect.objectContaining({ symbol: 'NVDAx', mint: NVDAX_MINT }),
    );
    expect(assets.body).toContainEqual(
      expect.objectContaining({ symbol: 'AAPLx', mint: AAPLX_MINT }),
    );
    expect(assets.body).toContainEqual(
      expect.objectContaining({ symbol: 'SPYx', mint: SPYX_MINT }),
    );
    expect(assets.body).toContainEqual({
      symbol: 'TSLAx',
      mint: TSLAX_MINT,
      aliases: ['TSLA', 'Tesla'],
    });
    const symbols = (assets.body as Array<{ symbol: string }>).map(
      (a) => a.symbol,
    );
    expect(symbols).not.toContain('JUP');
    expect(symbols).not.toContain('BERN');
    expect(symbols).not.toContain('ORDILINK');

    const presetsRes = await request(app).get('/api/v1/presets?mode=replay');
    expect(presetsRes.status).toBe(200);
    expect(presetsRes.headers['cache-control']).toBe(
      'public, max-age=15, stale-while-revalidate=45',
    );
    const parsedPresets = PresetsResponseSchema.parse(presetsRes.body);
    expect(parsedPresets.dataMode).toBe('RECORDED_REPLAY');
    expect(parsedPresets.presets.map((p) => p.id)).toEqual(['nvdax-xstock']);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/tokens/multi/')) {
          return jsonResponse({ data: [] });
        }
        return jsonResponse({}, 404);
      }),
    );
    const { app: liveApp } = createTestApp('auto');
    const livePresetsRes = await request(liveApp).get(
      '/api/v1/presets?mode=live',
    );
    expect(livePresetsRes.status).toBe(200);
    const parsedLivePresets = PresetsResponseSchema.parse(livePresetsRes.body);
    expect(parsedLivePresets.presets.map((p) => p.symbol)).toEqual([
      'NVDAx',
      'TSLAx',
      'AAPLx',
      'SPYx',
    ]);
  });

  it('returns 400 INVALID_REQUEST on bad inputs, 422 UNSUPPORTED_INSTRUMENT on ineligible mint, and 404 REPLAY_FIXTURE_NOT_FOUND on unknown eligible replay mint', async () => {
    const { app } = createTestApp();

    const invalidPost = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: 'not-a-valid-mint' });
    expect(invalidPost.status).toBe(400);
    expect(invalidPost.body.error).toBe('INVALID_REQUEST');
    expect(invalidPost.body.details).toBeDefined();

    const invalidGetQuery = await request(app).get(
      `/api/v1/guard/solana/${NVDAX_MINT}?maxSlippageBps=abc&explain=maybe`,
    );
    expect(invalidGetQuery.status).toBe(400);
    expect(invalidGetQuery.body.error).toBe('INVALID_REQUEST');

    const invalidPresetMode = await request(app).get(
      '/api/v1/presets?mode=bogus',
    );
    expect(invalidPresetMode.status).toBe(400);
    expect(invalidPresetMode.body.error).toBe('INVALID_REQUEST');

    const unsupportedReplay = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: JUP_MINT, mode: 'replay' });
    expect(unsupportedReplay.status).toBe(422);
    expect(unsupportedReplay.headers['cache-control']).toBe('no-store');
    expect(unsupportedReplay.body.error).toBe('UNSUPPORTED_INSTRUMENT');

    const missingWalletReplay = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: TAKER_WALLET, mode: 'replay' });
    expect(missingWalletReplay.status).toBe(404);
    expect(missingWalletReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');

    const missingReplay = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: TSLAX_MINT, mode: 'replay' });
    expect(missingReplay.status).toBe(404);
    expect(missingReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');
    expect(typeof missingReplay.body.message).toBe('string');
  });

  it('rejects any mode query parameter on POST /api/v1/guard/solana without running live checks while keeping body mode and GET replay working', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const { app } = createTestApp('auto');

    const thousandParams = Array.from(
      { length: 1_000 },
      (_, i) => `p${i}=1`,
    ).join('&');

    const rejectedCases: ReadonlyArray<{
      readonly label: string;
      readonly query: string;
      readonly body: Record<string, unknown>;
    }> = [
      {
        label: '?mode=replay',
        query: '?mode=replay',
        body: { mint: NVDAX_MINT },
      },
      { label: '?mode=live', query: '?mode=live', body: { mint: NVDAX_MINT } },
      { label: '?mode=', query: '?mode=', body: { mint: NVDAX_MINT } },
      {
        label: '?mode=bogus',
        query: '?mode=bogus',
        body: { mint: NVDAX_MINT },
      },
      {
        label: '?mode=replay&mode=live',
        query: '?mode=replay&mode=live',
        body: { mint: NVDAX_MINT },
      },
      {
        label: '?MODE=replay',
        query: '?MODE=replay',
        body: { mint: NVDAX_MINT },
      },
      {
        label: '?mode=replay (with body mode)',
        query: '?mode=replay',
        body: { mint: NVDAX_MINT, mode: 'replay' },
      },
      {
        label: '1000 params + &mode=replay',
        query: `?${thousandParams}&mode=replay`,
        body: { mint: NVDAX_MINT },
      },
      {
        label: '1000 params + &MODE=replay',
        query: `?${thousandParams}&MODE=replay`,
        body: { mint: NVDAX_MINT },
      },
      {
        label: '?%6d%6f%64%65=replay',
        query: '?%6d%6f%64%65=replay',
        body: { mint: NVDAX_MINT },
      },
    ];

    for (const testCase of rejectedCases) {
      const res = await request(app)
        .post(`/api/v1/guard/solana${testCase.query}`)
        .send(testCase.body);
      expect(res.status, testCase.label).toBe(400);
      expect(res.body.error, testCase.label).toBe('INVALID_REQUEST');
      expect(res.body.details, testCase.label).toEqual({
        field: 'mode',
        location: 'query',
      });
      expect(res.body.message, testCase.label).toContain('JSON request body');
      expect(res.body.message, testCase.label).toContain('deprecated');
    }

    const bodyReplay = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: NVDAX_MINT, mode: 'replay' });
    expect(bodyReplay.status).toBe(200);
    expect(bodyReplay.body.dataMode).toBe('RECORDED_REPLAY');

    const getReplay = await request(app).get(
      `/api/v1/guard/solana/${NVDAX_MINT}?mode=replay`,
    );
    expect(getReplay.status).toBe(200);
    expect(getReplay.body.dataMode).toBe('RECORDED_REPLAY');

    expect(upstream).not.toHaveBeenCalled();
  });

  it('serves /health and all 4 discovery endpoints cleanly with CORS headers and clean 404/400 errors', async () => {
    const { app } = createTestApp();

    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe('*');
    expect(healthRes.body).toMatchObject({
      status: 'ok',
      service: 'carapace-api',
      version: '0.4.0',
      chain: 'solana',
      dataMode: 'RECORDED_REPLAY',
    });

    const llmsRes = await request(app).get('/llms.txt');
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers['content-type']).toContain('text/plain');
    expect(llmsRes.text).toContain('https://api.carapace.test');
    expect(llmsRes.text).toContain('BLOCK_RISK');
    expect(llmsRes.text).toContain('carapace_guard_solana');
    expect(llmsRes.text.toLowerCase()).toContain('pass-through rpc relay only');
    expect(llmsRes.text).toContain(
      'does not independently verify transaction provenance',
    );

    const openApiRes = await request(app).get('/openapi.json');
    expect(
      JSON.stringify(openApiRes.body.components.schemas.SafeRouteBuildResponse),
    ).toContain('intermediateAtasCreated');
    expect(
      openApiRes.body.components.schemas.UnsupportedInstrumentError,
    ).toBeDefined();
    expect(openApiRes.status).toBe(200);
    expect(openApiRes.headers['content-type']).toContain('application/json');
    expect(openApiRes.body.openapi).toBe('3.1.0');
    expect(openApiRes.body.paths['/api/v1/guard/solana']).toBeDefined();
    expect(openApiRes.body.paths['/api/v1/swap/build']).toBeDefined();
    expect(
      String(
        openApiRes.body.paths['/api/v1/swap/broadcast'].post.description,
      ).toLowerCase(),
    ).toContain('pass-through rpc relay only');
    expect(
      String(openApiRes.body.paths['/api/v1/swap/broadcast'].post.description),
    ).toContain('does not independently verify transaction provenance');

    const skillRes = await request(app).get('/SKILL.md');
    expect(skillRes.status).toBe(200);
    expect(skillRes.headers['content-type']).toContain('text/markdown');
    expect(skillRes.text).toContain('POLICY_GATE_BLOCKED');
    expect(skillRes.text).toContain('UNSUPPORTED_INSTRUMENT');
    expect(skillRes.text.toLowerCase()).toContain(
      'pass-through rpc relay only',
    );

    const regRes = await request(app).get(
      '/.well-known/agent-registration.json',
    );
    expect(regRes.status).toBe(200);
    expect(regRes.headers['content-type']).toContain('application/json');
    expect(regRes.body.custodyPosture).toBe('ZERO_CUSTODY');
    expect(regRes.body.mcp.endpoint).toBe('https://api.carapace.test/mcp');
    expect(JSON.stringify(regRes.body).toLowerCase()).toContain(
      'pass-through rpc relay only',
    );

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
        .replaceAll('{mint}', NVDAX_MINT)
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
        .replaceAll('{mint}', NVDAX_MINT)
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

  it('rejects ineligible mints with 422 UNSUPPORTED_INSTRUMENT, gates unacknowledged CAUTION with 422 POLICY_GATE_BLOCKED, and allows memo_only & approved NVDAx swaps', async () => {
    const fetchMock = mockJupiterAndRpcFetch();
    const upstream = mockLiveSwapInputs();
    const { app } = createTestApp('auto');

    // 1. Ineligible mints (BERN, NO_POOL) swap_with_memo and memo_only -> 422 UNSUPPORTED_INSTRUMENT
    for (const badMint of [BERN_MINT, NO_POOL_MINT]) {
      const blockedRes = await request(app)
        .post('/api/v1/swap/build?mode=live')
        .send({
          mint: badMint,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
          mode: 'swap_with_memo',
        });
      expect(blockedRes.status).toBe(422);
      expect(blockedRes.headers['cache-control']).toBe('no-store');
      expect(blockedRes.body).toMatchObject({
        error: 'UNSUPPORTED_INSTRUMENT',
        retryable: false,
        requiresCautionAck: false,
      });

      const blockedMemoRes = await request(app)
        .post('/api/v1/swap/build?mode=replay')
        .send({
          mint: badMint,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          mode: 'memo_only',
        });
      expect(blockedMemoRes.status).toBe(422);
      expect(blockedMemoRes.headers['cache-control']).toBe('no-store');
      expect(blockedMemoRes.body.error).toBe('UNSUPPORTED_INSTRUMENT');
    }

    // 2. Unacknowledged CAUTION (NVDAx live HTTP error -> EQUITY_REFERENCE_UNAVAILABLE) -> 422 with requiresCautionAck: true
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
    expect(unackedNvdax.body.auditHash).toMatch(/^[a-f0-9]{64}$/);
    expect(Array.isArray(unackedNvdax.body.reasonCodes)).toBe(true);

    // 3. mode: 'memo_only' succeeds on verified NVDAx replay with explicit inputMint (defaulted false)
    const memoOnlyRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        mode: 'memo_only',
      });
    expect(memoOnlyRes.status).toBe(200);
    const parsedMemoOnly = SafeRouteBuildResponseSchema.parse(memoOnlyRes.body);
    expect(parsedMemoOnly.memoText).toContain('carapace:v1|CAUTION|');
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
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      mode: 'replay',
      explain: false,
      maxSlippageBps: 150,
    });
    expect(replay.body.dataMode).toBe('RECORDED_REPLAY');

    // 4. Acknowledged CAUTION (NVDAx live) passes with maxBytes=820, CAUTION memo, and isolated live auditHash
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
    expect(parsedNvdax.auditHash).not.toBe(replay.body.auditHash);
    const order = upstream.mock.calls
      .map(([input]) => new URL(String(input)))
      .find(
        (url) =>
          url.pathname.endsWith('/order') &&
          url.searchParams.get('outputMint') === NVDAX_MINT,
      );
    expect(order?.searchParams.get('inputMint')).toBe(USDC_MINT);
    expect(order?.searchParams.get('amount')).toBe('100000000');
    expect(parsedNvdax.preflight?.hasSufficientInputBalance).toBe(true);
    expect(parsedNvdax.protocolFeeBps).toBe(0);
    expect(parsedNvdax.inputMint).toBe(USDC_MINT);
    expect(parsedNvdax.inputMintSymbol).toBe('USDC');
    expect(parsedNvdax.inputMintDecimals).toBe(6);
    expect(parsedNvdax.inputMintDefaulted).toBe(false);
    expect(parsedNvdax.validForSeconds).toBe(60);
    expect(parsedNvdax.signingGuidance).toContain('~60s');
    const buildUrls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.startsWith('https://api.jup.ag/swap/v2/build'));
    const lastBuildUrl = buildUrls.at(-1) ?? '';
    expect(lastBuildUrl).toContain('slippageBps=500');
    expect(lastBuildUrl).toContain(`maxBytes=${JUPITER_MAX_BYTES_WITH_MEMO}`);

    // 4b. HTTP POST & GET guard distinguish omitted vs explicit inputMint with identical auditHash
    const guardOmittedPost = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: NVDAX_MINT, mode: 'replay' });
    const guardExplicitPost = await request(app)
      .post('/api/v1/guard/solana')
      .send({ mint: NVDAX_MINT, inputMint: USDC_MINT, mode: 'replay' });
    const guardOmittedGet = await request(app).get(
      `/api/v1/guard/solana/${NVDAX_MINT}?mode=replay`,
    );
    const guardExplicitGet = await request(app).get(
      `/api/v1/guard/solana/${NVDAX_MINT}?inputMint=${USDC_MINT}&mode=replay`,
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

    // 5. Invalid swap request -> 400 INVALID_REQUEST
    const invalidSwapRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({ mint: 'bad', amountAtomic: '0' });
    expect(invalidSwapRes.status).toBe(400);
    expect(invalidSwapRes.body.error).toBe('INVALID_REQUEST');

    // 5b. Omitted inputMint on swap/build -> 400 INVALID_REQUEST with fieldErrors.inputMint
    const omittedInputMintRes = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mint: NVDAX_MINT,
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
      .get(`/api/v1/guard/solana/${NVDAX_MINT}?mode=replay`)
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
          mint: NVDAX_MINT,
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
        mint: NVDAX_MINT,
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

    const unsupportedSwapReplay = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mode: 'memo_only',
        mint: BERN_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
      });
    expect(unsupportedSwapReplay.status).toBe(422);
    expect(unsupportedSwapReplay.headers['cache-control']).toBe('no-store');
    expect(unsupportedSwapReplay.body.error).toBe('UNSUPPORTED_INSTRUMENT');

    const missingSwapReplay = await request(app)
      .post('/api/v1/swap/build?mode=replay')
      .send({
        mode: 'memo_only',
        mint: TSLAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
      });
    expect(missingSwapReplay.status).toBe(404);
    expect(missingSwapReplay.body.error).toBe('REPLAY_FIXTURE_NOT_FOUND');

    const upstreamFail = await request(app)
      .post('/api/v1/swap/build?mode=live')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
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
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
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
          const parsedBuild = new URL(url);
          return jsonResponse({
            inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
            outputMint:
              parsedBuild.searchParams.get('outputMint') ?? NVDAX_MINT,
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
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        mode: 'swap_with_memo',
      });
    expect(oversizedSwap.status).toBe(422);
    expect(oversizedSwap.body.error).toBe('TX_SIZE_LIMIT_EXCEEDED');

    mockJupiterAndRpcFetch();
    mockLiveSwapInputs();
    const builtFirstBuy = await request(app)
      .post('/api/v1/swap/build?mode=live')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        mode: 'swap_with_memo',
      });
    expect(builtFirstBuy.status).toBe(200);
    const parsedBuild = SafeRouteBuildResponseSchema.parse(builtFirstBuy.body);
    expect(parsedBuild.memoText).toContain('carapace:v1|CAUTION|');
    expect(parsedBuild.preflight?.intermediateAtasCreated).toEqual([]);
    expect(parsedBuild.preflight?.outputTokenProgram).toBe('token-2022');
    expect(parsedBuild.preflight?.outputAtaInstructionAdded).toBe(true);
    expect(parsedBuild.preflight?.outputAtaAddress).toBeTruthy();
  });
});

describe('Carapace HTTP API — API-03 singleflight/proxy, NEW-API-06 cache TTLs, and NEW-DISC-01 live NO_POOL', () => {
  function buildLiveCoinGeckoResponse(
    url: string,
    emptyPools: boolean,
    symbol: string,
    onTokenHit: () => void,
  ): Response | null {
    if (url.endsWith('/info')) {
      return jsonResponse({
        data: {
          attributes: {
            symbol,
            name: `${symbol} Token`,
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
          symbol,
          name: `${symbol} Token`,
          price_usd: '125.00',
          fdv_usd: '80000000',
          total_reserve_in_usd: '1000000',
          volume_usd: { h24: '500000' },
        },
      },
    });
  }

  function buildLiveEquityRefResponse(url: string): Response | null {
    if (url === 'https://api.diadata.org/v2/assets') {
      return jsonResponse([
        { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
        { Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' },
      ]);
    }
    if (url.startsWith('https://api.diadata.org/v2/quotation/stocks/')) {
      const ticker = url.split('/').pop() ?? 'NVDA';
      return jsonResponse({
        Symbol: ticker,
        Price: 125.0,
        Time: '2026-12-15T08:59:50Z',
        Quote: 'USD',
        Stale: false,
      });
    }
    if (url.startsWith('https://api.xstocks.fi/api/v2/public/system/status/')) {
      return jsonResponse({
        symbol: url.split('/').pop() ?? 'NVDAx',
        isMarketTradingHalted: false,
        isAtomicTradingHalted: false,
      });
    }
    if (url.endsWith('/price-data')) {
      return jsonResponse({}, 404);
    }
    if (url.startsWith('https://api.xstocks.fi/api/v2/public/assets/')) {
      const sym = url.split('/').pop() ?? 'NVDAx';
      return jsonResponse({
        underlyingSymbol: sym.slice(0, -1),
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
    return null;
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
    return jsonResponse(backedXStockMintAccountResult(500));
  }

  function mockLiveCollectors(options: {
    readonly emptyPools?: boolean;
    readonly delayMs?: number;
    readonly targetMint?: string;
    readonly symbol?: string;
  }) {
    let collectorCalls = 0;
    const emptyPools = Boolean(options.emptyPools);
    const targetMint = options.targetMint ?? NVDAX_MINT;
    const symbol = options.symbol ?? 'NVDAx';
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (options.delayMs && options.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }

        const cgRes = buildLiveCoinGeckoResponse(
          url,
          emptyPools,
          symbol,
          () => {
            collectorCalls += 1;
          },
        );
        if (cgRes) return cgRes;

        const eqRes = buildLiveEquityRefResponse(url);
        if (eqRes) return eqRes;

        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          if (emptyPools) {
            return jsonResponse({ errorCode: 'NO_ROUTE' }, 400);
          }
          const parsedOrder = new URL(url);
          return jsonResponse({
            inputMint: parsedOrder.searchParams.get('inputMint'),
            outputMint: parsedOrder.searchParams.get('outputMint'),
            inAmount: parsedOrder.searchParams.get('amount'),
            swapMode: 'ExactIn',
            outAmount: url.includes(`outputMint=${targetMint}`)
              ? '80000000'
              : '99800000',
            router: 'metis',
          });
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
          .get(`/api/v1/guard/solana/${NVDAX_MINT}?mode=live`)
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

    await service.evaluateSolanaGuard({ mint: NVDAX_MINT, mode: 'live' });
    expect(mock.getCollectorCalls()).toBe(1);

    // t=20s: fresh cache hit (< 45s TTL)
    clockMs += 20_000;
    await service.evaluateSolanaGuard({ mint: NVDAX_MINT, mode: 'live' });
    expect(mock.getCollectorCalls()).toBe(1);

    // t=50s: stale-while-revalidate window (45s <= age < 90s) returns immediately & triggers background refresh
    clockMs += 30_000;
    await service.evaluateSolanaGuard({ mint: NVDAX_MINT, mode: 'live' });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(mock.getCollectorCalls()).toBe(2);
  });

  it('returns HTTP 200 NO_POOL with NO_ENTRY_ROUTE and safeRoute.allowed=false on live empty pools + NO_ROUTE (NEW-DISC-01)', async () => {
    mockLiveCollectors({
      emptyPools: true,
      targetMint: TSLAX_MINT,
      symbol: 'TSLAx',
    });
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
      `/api/v1/guard/solana/${TSLAX_MINT}?mode=live`,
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
        return jsonResponse(backedXStockMintAccountResult(481739999));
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
          const parsedOrder = new URL(url);
          return jsonResponse({
            inputMint: parsedOrder.searchParams.get('inputMint'),
            outputMint: parsedOrder.searchParams.get('outputMint'),
            inAmount: parsedOrder.searchParams.get('amount'),
            swapMode: 'ExactIn',
            outAmount: url.includes(`outputMint=${NVDAX_MINT}`)
              ? '80000000'
              : '99700000',
            router: 'metis',
          });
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
        return jsonResponse(backedXStockMintAccountResult(481739999));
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
          const parsedOrder = new URL(url);
          return jsonResponse({
            inputMint: parsedOrder.searchParams.get('inputMint'),
            outputMint: parsedOrder.searchParams.get('outputMint'),
            inAmount: parsedOrder.searchParams.get('amount'),
            swapMode: 'ExactIn',
            outAmount: url.includes(`outputMint=${SPYX_MINT}`)
              ? '16666666'
              : '99700000',
            router: 'metis',
          });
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
              symbol: url.includes(WSOL_MINT_TEST) ? 'SOL' : 'TSLAx',
              name: url.includes(WSOL_MINT_TEST)
                ? 'Wrapped SOL'
                : 'Tesla xStock',
              price_usd: url.includes(WSOL_MINT_TEST) ? '230.00' : '400.00',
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
          const parsedOrder = new URL(url);
          return jsonResponse({
            inputMint: parsedOrder.searchParams.get('inputMint'),
            outputMint: parsedOrder.searchParams.get('outputMint'),
            inAmount: parsedOrder.searchParams.get('amount'),
            swapMode: 'ExactIn',
            outAmount: url.includes(`outputMint=${TSLAX_MINT}`)
              ? '1000000'
              : '17350000',
            router: 'metis',
          });
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          const parsedBuild = new URL(url);
          return jsonResponse({
            inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
            inAmount: '17400000',
            outAmount: '1000000',
            otherAmountThreshold: '995000',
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
      'ISSUER_VERIFICATION_UNAVAILABLE',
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
            inputMint: USDC_MINT,
            outputMint: NVDAX_MINT,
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
      mint: NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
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
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        transactionVersion: 1,
      });
    expect(failedRes.status).toBe(422);
    expect(failedRes.body).toMatchObject({
      error: 'PRE_SIGN_SIMULATION_FAILED',
      pass: 'final',
      transactionVersion: 1,
      verdict: 'CAUTION',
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
            const parsedBuild = new URL(url);
            return jsonResponse({
              inputMint: parsedBuild.searchParams.get('inputMint') ?? USDC_MINT,
              outputMint:
                parsedBuild.searchParams.get('outputMint') ?? NVDAX_MINT,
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
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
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
          inputMint: TSLAX_MINT,
          inAmount: '256510',
          outAmount: '8208320',
          otherAmountThreshold: '8167278',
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
        { outAmount: '8208320', inUsdValue: '1.03', router: 'metis' },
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
      if (!isSol) {
        return jsonResponse(backedXStockMintAccountResult(500));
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
                  decimals: 9,
                  supply: '0',
                  mintAuthority: null,
                  freezeAuthority: null,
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
          if (hit) {
            if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
              const parsedOrder = new URL(url);
              return jsonResponse({
                ...(hit[1] as object),
                inputMint: parsedOrder.searchParams.get('inputMint'),
                outputMint: parsedOrder.searchParams.get('outputMint'),
                inAmount: parsedOrder.searchParams.get('amount'),
                swapMode: 'ExactIn',
              });
            }
            return jsonResponse(hit[1]);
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
              inputMint: parsed.searchParams.get('inputMint') ?? USDC_MINT,
              inAmount,
              outAmount: '253266',
              otherAmountThreshold: '252000',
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
                inputMint,
                outputMint,
                inAmount: amount.toString(),
                swapMode: 'ExactIn',
                outAmount: (amount / 4n).toString(),
                inUsdValue: '5.00',
                router: 'metis',
              });
            }
            return jsonResponse({
              inputMint,
              outputMint,
              inAmount: amount.toString(),
              swapMode: 'ExactIn',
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

  it('rejects active transferHook non-xStock mint FRAG2 with 422 UNSUPPORTED_INSTRUMENT on guard and swap/build', async () => {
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
    expect(guardRes.status).toBe(422);
    expect(guardRes.headers['cache-control']).toBe('no-store');
    expect(guardRes.body).toMatchObject({
      error: 'UNSUPPORTED_INSTRUMENT',
      retryable: false,
      requiresCautionAck: false,
    });

    const buildRes = await request(app).post('/api/v1/swap/build').send({
      mint: FRAG2_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '990000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
    });
    expect(buildRes.status).toBe(422);
    expect(buildRes.headers['cache-control']).toBe('no-store');
    expect(buildRes.body).toMatchObject({
      error: 'UNSUPPORTED_INSTRUMENT',
      retryable: false,
      requiresCautionAck: false,
    });
  });

  it('rejects System Program wallet passed as mint with 422 UNSUPPORTED_INSTRUMENT on guard and swap/build', async () => {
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
    expect(guardRes.status).toBe(422);
    expect(guardRes.headers['cache-control']).toBe('no-store');
    expect(guardRes.body).toMatchObject({
      error: 'UNSUPPORTED_INSTRUMENT',
      retryable: false,
      requiresCautionAck: false,
    });

    const buildRes = await request(app).post('/api/v1/swap/build').send({
      mint: WALLET_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '990000',
      takerPublicKey: TAKER_WALLET,
      acknowledgeCaution: true,
    });
    expect(buildRes.status).toBe(422);
    expect(buildRes.headers['cache-control']).toBe('no-store');
    expect(buildRes.body).toMatchObject({
      error: 'UNSUPPORTED_INSTRUMENT',
      retryable: false,
      requiresCautionAck: false,
    });
  });
});

describe('Carapace HTTP API — Tokenized equity instrument eligibility (10 pairs, imitation block, 503 outages)', () => {
  interface EquityTokenMeta {
    readonly symbol: string;
    readonly ticker: string | null;
    readonly decimals: number;
    readonly price1e8: bigint;
    readonly priceStr: string;
  }

  const EQUITY_TEST_TOKENS: Readonly<Record<string, EquityTokenMeta>> = {
    [USDC_MINT]: {
      symbol: 'USDC',
      ticker: null,
      decimals: 6,
      price1e8: 100_000_000n,
      priceStr: '1.00',
    },
    [USDT_MINT]: {
      symbol: 'USDT',
      ticker: null,
      decimals: 6,
      price1e8: 100_000_000n,
      priceStr: '1.00',
    },
    [WSOL_MINT]: {
      symbol: 'SOL',
      ticker: null,
      decimals: 9,
      price1e8: 12_500_000_000n,
      priceStr: '125.00',
    },
    [NVDAX_MINT]: {
      symbol: 'NVDAx',
      ticker: 'NVDA',
      decimals: 8,
      price1e8: 12_500_000_000n,
      priceStr: '125.00',
    },
    [TSLAX_MINT]: {
      symbol: 'TSLAx',
      ticker: 'TSLA',
      decimals: 8,
      price1e8: 40_000_000_000n,
      priceStr: '400.00',
    },
    [AAPLX_MINT]: {
      symbol: 'AAPLx',
      ticker: 'AAPL',
      decimals: 8,
      price1e8: 20_000_000_000n,
      priceStr: '200.00',
    },
    [SPYX_MINT]: {
      symbol: 'SPYx',
      ticker: 'SPY',
      decimals: 8,
      price1e8: 60_000_000_000n,
      priceStr: '600.00',
    },
    [FAKE_NVDAX_MINT]: {
      symbol: 'NVDAx',
      ticker: 'NVDA',
      decimals: 8,
      price1e8: 12_500_000_000n,
      priceStr: '125.00',
    },
  };

  function computeQuoteOutAtomic(
    inMint: string,
    outMint: string,
    inAmount: bigint,
  ): bigint {
    const inMeta = EQUITY_TEST_TOKENS[inMint] ?? EQUITY_TEST_TOKENS[USDC_MINT];
    const outMeta =
      EQUITY_TEST_TOKENS[outMint] ?? EQUITY_TEST_TOKENS[USDC_MINT];
    if (!inMeta || !outMeta) return 0n;
    const inScale = 10n ** BigInt(inMeta.decimals);
    const outScale = 10n ** BigInt(outMeta.decimals);
    const raw =
      (inAmount * inMeta.price1e8 * outScale) / (outMeta.price1e8 * inScale);
    return (raw * 999n) / 1000n;
  }

  function equityMintAccount(
    mint: string,
    opts: {
      readonly failRpcMint?: string | null;
      readonly tamperedMint?: string | null;
      readonly fakeValidRoles?: boolean;
    },
  ): Response {
    if (opts.failRpcMint === mint) {
      return jsonResponse({ error: 'rpc outage' }, 503);
    }
    if (opts.tamperedMint === mint) {
      return jsonResponse(
        backedXStockMintAccountResult(500, {
          delegate: TAKER_WALLET,
        }),
      );
    }
    if (mint === FAKE_NVDAX_MINT) {
      return jsonResponse(
        backedXStockMintAccountResult(500, {
          delegate: opts.fakeValidRoles
            ? BACKED_XSTOCKS_DELEGATE
            : TAKER_WALLET,
          metadata: {
            mint: FAKE_NVDAX_MINT,
            symbol: 'NVDAx',
            uri: 'https://xstocks-metadata.backed.fi/tokens/Solana/NVDAx/metadata.json',
          },
        }),
      );
    }
    const meta = EQUITY_TEST_TOKENS[mint];
    if (meta?.ticker !== null && meta?.ticker !== undefined) {
      return jsonResponse(backedXStockMintAccountResult(500));
    }
    const decimals = meta?.decimals ?? 6;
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
                decimals,
                supply: mint === WSOL_MINT ? '0' : '100000000000',
                mintAuthority: null,
                freezeAuthority: null,
              },
            },
          },
        },
      },
    });
  }

  function equityCoinGecko(url: string): Response | null {
    const match = url.match(/\/tokens\/([^/?]+)/);
    const mint = match?.[1] ?? '';
    const meta = EQUITY_TEST_TOKENS[mint];
    if (!meta) return null;
    if (url.endsWith('/info')) {
      return jsonResponse({
        data: {
          attributes: {
            symbol: meta.symbol,
            name: meta.symbol,
            gt_verified: true,
            gt_score: 95,
          },
        },
      });
    }
    if (url.endsWith('/pools')) {
      return jsonResponse({
        data: [
          {
            type: 'pool',
            attributes: {
              address: 'PoolEq1111111111111111111111111111111111111',
              pool_created_at: '2025-01-01T00:00:00Z',
              reserve_in_usd: '5000000',
              volume_usd: { h24: '2000000' },
              transactions: {
                h24: { buys: 500, sells: 500, unique_traders: 400 },
              },
            },
          },
        ],
      });
    }
    return jsonResponse({
      data: {
        attributes: {
          symbol: meta.symbol,
          name: meta.symbol,
          price_usd: meta.priceStr,
          fdv_usd: '80000000',
          total_reserve_in_usd: '5000000',
          volume_usd: { h24: '2000000' },
        },
      },
    });
  }

  function equityRefResponse(
    url: string,
    nowIso: string,
    xstocksCatalogStatus: number,
    fakeValidRoles: boolean,
  ): Response | null {
    if (url === 'https://api.xstocks.fi/api/v2/public/assets') {
      return xstocksCatalogStatus === 404
        ? jsonResponse({ data: [] }, 404)
        : jsonResponse({ error: 'catalog unavailable' }, xstocksCatalogStatus);
    }
    if (url === 'https://api.diadata.org/v2/assets') {
      return jsonResponse([
        { Group: 'stocks', Symbol: 'NVDA', Quote: 'USD' },
        { Group: 'stocks', Symbol: 'TSLA', Quote: 'USD' },
        { Group: 'stocks', Symbol: 'AAPL', Quote: 'USD' },
        { Group: 'stocks', Symbol: 'SPY', Quote: 'USD' },
      ]);
    }
    if (url.startsWith('https://api.diadata.org/v2/quotation/stocks/')) {
      const ticker = url.split('/').pop() ?? '';
      const prices: Readonly<Record<string, number>> = {
        NVDA: 125.0,
        TSLA: 400.0,
        AAPL: 200.0,
        SPY: 600.0,
      };
      return jsonResponse({
        Symbol: ticker,
        Price: prices[ticker] ?? 125.0,
        Time: nowIso,
        Quote: 'USD',
        Stale: false,
      });
    }
    if (url.startsWith('https://api.xstocks.fi/api/v2/public/system/status/')) {
      return jsonResponse({
        symbol: url.split('/').pop() ?? 'NVDAx',
        isMarketTradingHalted: false,
        isAtomicTradingHalted: false,
      });
    }
    if (url.endsWith('/price-data')) return jsonResponse({}, 404);
    if (url.startsWith('https://api.xstocks.fi/api/v2/public/assets/')) {
      if (fakeValidRoles) {
        return xstocksCatalogStatus === 404
          ? jsonResponse({ data: [] }, 404)
          : jsonResponse(
              { error: 'catalog unavailable' },
              xstocksCatalogStatus,
            );
      }
      const sym = url.split('/').pop() ?? 'NVDAx';
      return jsonResponse({
        underlyingSymbol: sym.slice(0, -1),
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
    return null;
  }

  function createEquityMockState() {
    return {
      failRpcMint: null as string | null,
      tamperedMint: null as string | null,
      fakeValidRoles: false,
      xstocksCatalogStatus: 404,
      rpcAccountCalls: 0,
    };
  }

  function handleEquityRpc(
    init: RequestInit,
    state: ReturnType<typeof createEquityMockState>,
  ): Response {
    const body = JSON.parse(String(init.body ?? '{}')) as {
      method?: string;
      params?: unknown[];
    };
    switch (body.method) {
      case 'getAccountInfo':
        state.rpcAccountCalls += 1;
        return equityMintAccount(String(body.params?.[0] ?? ''), state);
      case 'getTokenLargestAccounts':
        return jsonResponse({
          result: { value: [{ address: 'H1', amount: '100000000' }] },
        });
      case 'getMinimumBalanceForRentExemption':
        return jsonResponse({ result: 1_500_000 });
      case 'simulateTransaction':
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: { err: null, logs: [], unitsConsumed: 120_000 },
          },
        });
      case 'getLatestBlockhash':
        return jsonResponse({
          result: {
            context: { slot: 500 },
            value: {
              blockhash: '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
              lastValidBlockHeight: 481740500,
            },
          },
        });
      case 'getMultipleAccounts': {
        const requested = (body.params?.[0] as string[]) ?? [];
        return jsonResponse({
          result: {
            value: requested.map((addr) =>
              addr === TAKER_WALLET
                ? {
                    lamports: 5_000_000_000,
                    owner: '11111111111111111111111111111111',
                  }
                : {
                    lamports: 2_039_280,
                    owner: TOKEN_2022_PROGRAM_ID,
                    data: {
                      parsed: {
                        type: 'account',
                        info: {
                          state: 'initialized',
                          tokenAmount: { amount: '100000000000' },
                        },
                      },
                    },
                  },
            ),
          },
        });
      }
      default:
        return jsonResponse({}, 404);
    }
  }

  function stubEquityFetch(
    state: ReturnType<typeof createEquityMockState>,
    nowMs: number,
  ) {
    const nowIso = new Date(nowMs - 10_000).toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const eqRes = equityRefResponse(
          url,
          nowIso,
          state.xstocksCatalogStatus,
          state.fakeValidRoles,
        );
        if (eqRes) return eqRes;
        if (url.includes('/tokens/')) {
          const cgRes = equityCoinGecko(url);
          if (cgRes) return cgRes;
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/order')) {
          const parsed = new URL(url);
          const inMint = parsed.searchParams.get('inputMint') ?? USDC_MINT;
          const outMint = parsed.searchParams.get('outputMint') ?? NVDAX_MINT;
          const amt = BigInt(parsed.searchParams.get('amount') ?? '0');
          return jsonResponse({
            inputMint: inMint,
            outputMint: outMint,
            inAmount: amt.toString(),
            swapMode: 'ExactIn',
            outAmount: computeQuoteOutAtomic(inMint, outMint, amt).toString(),
            router: 'metis',
          });
        }
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          const parsed = new URL(url);
          const inMint = parsed.searchParams.get('inputMint') ?? USDC_MINT;
          const outMint = parsed.searchParams.get('outputMint') ?? NVDAX_MINT;
          const amt = BigInt(parsed.searchParams.get('amount') ?? '100000000');
          const out = computeQuoteOutAtomic(inMint, outMint, amt);
          return jsonResponse({
            inputMint: inMint,
            inAmount: amt.toString(),
            outAmount: out.toString(),
            otherAmountThreshold: ((out * 995n) / 1000n).toString(),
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
            outputMint: parsed.searchParams.get('outputMint') ?? NVDAX_MINT,
          });
        }
        return init?.method === 'POST'
          ? handleEquityRpc(init, state)
          : jsonResponse({}, 404);
      }),
    );
  }

  function makeEquityApp(nowMs: number) {
    const env = parseApiEnv({
      PUBLIC_BASE_URL: 'https://api.carapace.test',
      COINGECKO_MODE: 'auto',
    });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      now: () => nowMs,
    });
    return createCarapaceApp({ env, service, now: () => nowMs });
  }

  it('evaluates all 10 supported and rejected equity pairs across POST/GET guard and swap/build (swap_with_memo and memo_only)', async () => {
    const nowMs = Date.parse('2026-12-22T15:30:00Z');
    const state = createEquityMockState();
    stubEquityFetch(state, nowMs);
    const app = makeEquityApp(nowMs);

    const eligiblePairs = [
      {
        label: 'USDC->NVDAx',
        inputMint: USDC_MINT,
        mint: NVDAX_MINT,
        amountAtomic: '100000000',
      },
      {
        label: 'USDT->TSLAx',
        inputMint: USDT_MINT,
        mint: TSLAX_MINT,
        amountAtomic: '100000000',
      },
      {
        label: 'SOL->AAPLx',
        inputMint: WSOL_MINT,
        mint: AAPLX_MINT,
        amountAtomic: '100000000',
      },
      {
        label: 'SPYx->USDC',
        inputMint: SPYX_MINT,
        mint: USDC_MINT,
        amountAtomic: '10000000',
      },
      {
        label: 'NVDAx->SOL',
        inputMint: NVDAX_MINT,
        mint: WSOL_MINT,
        amountAtomic: '100000000',
      },
    ] as const;

    for (const [idx, pair] of eligiblePairs.entries()) {
      const clientIp = `198.51.100.${idx + 1}`;
      const postGuard = await request(app)
        .post('/api/v1/guard/solana')
        .set('X-Forwarded-For', clientIp)
        .send({
          mint: pair.mint,
          inputMint: pair.inputMint,
          amountAtomic: pair.amountAtomic,
          mode: 'live',
        });
      expect(postGuard.status, `${pair.label} POST guard`).toBe(200);
      expect(SolanaGuardResponseSchema.parse(postGuard.body).verdict).toBe(
        'EXECUTE',
      );

      const getGuard = await request(app)
        .get(
          `/api/v1/guard/solana/${pair.mint}?inputMint=${pair.inputMint}&amountAtomic=${pair.amountAtomic}&mode=live`,
        )
        .set('X-Forwarded-For', clientIp);
      expect(getGuard.status, `${pair.label} GET guard`).toBe(200);
      expect(getGuard.body.verdict).toBe('EXECUTE');

      for (const mode of ['swap_with_memo', 'memo_only'] as const) {
        const buildRes = await request(app)
          .post('/api/v1/swap/build')
          .set('X-Forwarded-For', clientIp)
          .send({
            mint: pair.mint,
            inputMint: pair.inputMint,
            amountAtomic: pair.amountAtomic,
            takerPublicKey: TAKER_WALLET,
            mode,
          });
        expect(buildRes.status, `${pair.label} ${mode}`).toBe(200);
        expect(SafeRouteBuildResponseSchema.parse(buildRes.body)).toBeTruthy();
      }
    }

    const unsupportedPairs = [
      {
        label: 'USDC->JUP',
        inputMint: USDC_MINT,
        mint: JUP_MINT,
        reasonCode: 'UNSUPPORTED_INSTRUMENT',
      },
      {
        label: 'BERN->USDC',
        inputMint: BERN_MINT,
        mint: USDC_MINT,
        reasonCode: 'UNSUPPORTED_INSTRUMENT',
      },
      {
        label: 'USDC->USDT',
        inputMint: USDC_MINT,
        mint: USDT_MINT,
        reasonCode: 'SETTLEMENT_TO_SETTLEMENT_PAIR',
      },
      {
        label: 'JUP->NVDAx',
        inputMint: JUP_MINT,
        mint: NVDAX_MINT,
        reasonCode: 'UNSUPPORTED_SETTLEMENT_ASSET',
      },
    ] as const;

    for (const [idx, pair] of unsupportedPairs.entries()) {
      const clientIp = `198.51.100.${idx + 20}`;
      const postGuard = await request(app)
        .post('/api/v1/guard/solana')
        .set('X-Forwarded-For', clientIp)
        .send({
          mint: pair.mint,
          inputMint: pair.inputMint,
          amountAtomic: '100000000',
          mode: 'live',
        });
      expect(postGuard.status, `${pair.label} POST guard`).toBe(422);
      expect(postGuard.headers['cache-control']).toBe('no-store');
      expect(postGuard.body).toMatchObject({
        error: 'UNSUPPORTED_INSTRUMENT',
        reasonCode: pair.reasonCode,
        retryable: false,
        requiresCautionAck: false,
      });

      const getGuard = await request(app)
        .get(
          `/api/v1/guard/solana/${pair.mint}?inputMint=${pair.inputMint}&amountAtomic=100000000&mode=live`,
        )
        .set('X-Forwarded-For', clientIp);
      expect(getGuard.status, `${pair.label} GET guard`).toBe(422);
      expect(getGuard.headers['cache-control']).toBe('no-store');
      expect(getGuard.body.error).toBe('UNSUPPORTED_INSTRUMENT');

      for (const mode of ['swap_with_memo', 'memo_only'] as const) {
        const buildRes = await request(app)
          .post('/api/v1/swap/build')
          .set('X-Forwarded-For', clientIp)
          .send({
            mint: pair.mint,
            inputMint: pair.inputMint,
            amountAtomic: '100000000',
            takerPublicKey: TAKER_WALLET,
            acknowledgeCaution: true,
            mode,
          });
        expect(buildRes.status, `${pair.label} ${mode}`).toBe(422);
        expect(buildRes.headers['cache-control']).toBe('no-store');
        expect(buildRes.body).toMatchObject({
          error: 'UNSUPPORTED_INSTRUMENT',
          reasonCode: pair.reasonCode,
          retryable: false,
          requiresCautionAck: false,
        });
      }
    }

    // Pair 10a: Unverified NVDAx imitation (wrong delegate, xStocks metadata URI)
    const imitationPost = await request(app).post('/api/v1/guard/solana').send({
      mint: FAKE_NVDAX_MINT,
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      mode: 'live',
    });
    expect(imitationPost.status).toBe(200);
    expect(imitationPost.body.verdict).toBe('BLOCK_RISK');
    expect(imitationPost.body.reasonCodes).toContain(
      'UNVERIFIED_INSTRUMENT_IDENTITY',
    );
    expect(imitationPost.body.safeRoute).toMatchObject({
      allowed: false,
      requiresCautionAck: false,
    });

    const imitationGet = await request(app).get(
      `/api/v1/guard/solana/${FAKE_NVDAX_MINT}?inputMint=${USDC_MINT}&amountAtomic=100000000&mode=live`,
    );
    expect(imitationGet.status).toBe(200);
    expect(imitationGet.body.verdict).toBe('BLOCK_RISK');

    for (const mode of ['swap_with_memo', 'memo_only'] as const) {
      const blockedBuild = await request(app).post('/api/v1/swap/build').send({
        mint: FAKE_NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER_WALLET,
        acknowledgeCaution: true,
        mode,
      });
      expect(blockedBuild.status, `imitation ${mode}`).toBe(422);
      expect(blockedBuild.body).toMatchObject({
        error: 'POLICY_GATE_BLOCKED',
        verdict: 'BLOCK_RISK',
        requiresCautionAck: false,
      });
      expect(blockedBuild.body.reasonCodes).toContain(
        'UNVERIFIED_INSTRUMENT_IDENTITY',
      );
    }

    // Pair 10b: Tampered roles on real NVDAX_MINT
    const tamperedApp = makeEquityApp(nowMs);
    state.tamperedMint = NVDAX_MINT;
    const tamperedGuard = await request(tamperedApp)
      .post('/api/v1/guard/solana')
      .send({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        mode: 'live',
      });
    expect(tamperedGuard.status).toBe(200);
    expect(tamperedGuard.body.verdict).toBe('BLOCK_RISK');
    expect(tamperedGuard.body.reasonCodes).toContain(
      'ISSUER_AUTHORITY_MISMATCH',
    );
    for (const mode of ['swap_with_memo', 'memo_only'] as const) {
      const tamperedBuild = await request(tamperedApp)
        .post('/api/v1/swap/build')
        .send({
          mint: NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
          mode,
        });
      expect(tamperedBuild.status, `tampered ${mode}`).toBe(422);
      expect(tamperedBuild.body).toMatchObject({
        error: 'POLICY_GATE_BLOCKED',
        verdict: 'BLOCK_RISK',
        requiresCautionAck: false,
      });
      expect(tamperedBuild.body.reasonCodes).toContain(
        'ISSUER_AUTHORITY_MISMATCH',
      );
    }
  });

  it('returns uncached 503 GUARD_UPSTREAM_DEGRADED with ISSUER_VERIFICATION_UNAVAILABLE on sell-side RPC outage and xStocks 5xx', async () => {
    const nowMs = Date.parse('2026-12-22T15:30:00Z');
    const state = createEquityMockState();
    stubEquityFetch(state, nowMs);
    const sellApp = makeEquityApp(nowMs);

    // 1. Sell-side NVDAx -> SOL RPC outage
    state.failRpcMint = NVDAX_MINT;
    const sellPost503 = await request(sellApp)
      .post('/api/v1/guard/solana')
      .send({
        mint: WSOL_MINT,
        inputMint: NVDAX_MINT,
        amountAtomic: '100000000',
        mode: 'live',
      });
    expect(sellPost503.status).toBe(503);
    expect(sellPost503.headers['cache-control']).toBe('no-store');
    expect(sellPost503.headers['retry-after']).toBe('2');
    expect(sellPost503.body).toMatchObject({
      error: 'GUARD_UPSTREAM_DEGRADED',
      retryable: true,
      retryAfterSeconds: 2,
    });
    expect(sellPost503.body.degradedReasonCodes).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
    const callsAfterFirst = state.rpcAccountCalls;

    const sellGet503 = await request(sellApp).get(
      `/api/v1/guard/solana/${WSOL_MINT}?inputMint=${NVDAX_MINT}&amountAtomic=100000000&mode=live`,
    );
    expect(sellGet503.status).toBe(503);
    expect(sellGet503.headers['cache-control']).toBe('no-store');
    expect(sellGet503.headers['retry-after']).toBe('2');
    expect(state.rpcAccountCalls).toBeGreaterThan(callsAfterFirst);

    for (const mode of ['swap_with_memo', 'memo_only'] as const) {
      const sellBuild503 = await request(sellApp)
        .post('/api/v1/swap/build')
        .send({
          mint: WSOL_MINT,
          inputMint: NVDAX_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
          mode,
        });
      expect(sellBuild503.status, `sell ${mode} 503`).toBe(503);
      expect(sellBuild503.headers['cache-control']).toBe('no-store');
      expect(sellBuild503.headers['retry-after']).toBe('2');
      expect(sellBuild503.body.degradedReasonCodes).toContain(
        'ISSUER_VERIFICATION_UNAVAILABLE',
      );
    }

    state.failRpcMint = null;
    const sellRecovered = await request(sellApp)
      .post('/api/v1/guard/solana')
      .send({
        mint: WSOL_MINT,
        inputMint: NVDAX_MINT,
        amountAtomic: '100000000',
        mode: 'live',
      });
    expect(sellRecovered.status).toBe(200);
    expect(sellRecovered.body.verdict).toBe('EXECUTE');

    // 2. xStocks API 5xx on valid-authority unseeded xStock
    const catalogApp = makeEquityApp(nowMs);
    state.fakeValidRoles = true;
    state.xstocksCatalogStatus = 503;

    const catPost503 = await request(catalogApp)
      .post('/api/v1/guard/solana')
      .send({
        mint: FAKE_NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        mode: 'live',
      });
    expect(catPost503.status).toBe(503);
    expect(catPost503.headers['cache-control']).toBe('no-store');
    expect(catPost503.headers['retry-after']).toBe('2');
    expect(catPost503.body.degradedReasonCodes).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );

    const catGet503 = await request(catalogApp).get(
      `/api/v1/guard/solana/${FAKE_NVDAX_MINT}?inputMint=${USDC_MINT}&amountAtomic=100000000&mode=live`,
    );
    expect(catGet503.status).toBe(503);
    expect(catGet503.headers['cache-control']).toBe('no-store');
    expect(catGet503.headers['retry-after']).toBe('2');

    for (const mode of ['swap_with_memo', 'memo_only'] as const) {
      const catBuild503 = await request(catalogApp)
        .post('/api/v1/swap/build')
        .send({
          mint: FAKE_NVDAX_MINT,
          inputMint: USDC_MINT,
          amountAtomic: '100000000',
          takerPublicKey: TAKER_WALLET,
          acknowledgeCaution: true,
          mode,
        });
      expect(catBuild503.status, `catalog ${mode} 503`).toBe(503);
      expect(catBuild503.headers['cache-control']).toBe('no-store');
      expect(catBuild503.headers['retry-after']).toBe('2');
      expect(catBuild503.body.degradedReasonCodes).toContain(
        'ISSUER_VERIFICATION_UNAVAILABLE',
      );
    }

    // Recovers uncached once xStocks returns 404 (unlisted -> BLOCK_RISK)
    state.xstocksCatalogStatus = 404;
    const catRecovered = await request(catalogApp)
      .post('/api/v1/guard/solana')
      .send({
        mint: FAKE_NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        mode: 'live',
      });
    expect(catRecovered.status).toBe(200);
    expect(catRecovered.body.verdict).toBe('BLOCK_RISK');
    expect(catRecovered.body.reasonCodes).toContain(
      'UNVERIFIED_INSTRUMENT_IDENTITY',
    );
  });
});
