import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AtomicAmountSchema,
  EquityPriceCheckReasonSchema,
  GuardVerdictSchema,
  HttpsUrlSchema,
  MEMO_PROGRAM_ID,
  PresetsResponseSchema,
  SafeRouteBroadcastRequestSchema,
  SafeRouteBroadcastResponseSchema,
  SafeRouteBuildRequestSchema,
  SafeRouteBuildResponseSchema,
  SolanaGuardRequestSchema,
  SolanaGuardResponseSchema,
  SwapFundingErrorCodeSchema,
  USDC_MINT,
  USDT_MINT,
  UnsupportedInstrumentErrorSchema,
  UnsupportedInstrumentReasonCodeSchema,
  WSOL_MINT,
  buildAgentRegistration,
  buildLlmsTxt,
  buildOpenApiDocument,
  buildSecurityTxt,
  buildSkillMd,
  getMcpToolDefinitions,
  zodToJsonSchema,
} from './index.js';

const BASE_URL = 'https://api.carapace.test';

function collectAllRefs(node: unknown, refs: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectAllRefs(item, refs);
    }
    return refs;
  }
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        refs.push(value);
      } else {
        collectAllRefs(value, refs);
      }
    }
  }
  return refs;
}

function hasOpenApi30NullableFlag(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => hasOpenApi30NullableFlag(item));
  }
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'nullable') {
        return true;
      }
      if (hasOpenApi30NullableFlag(value)) {
        return true;
      }
    }
  }
  return false;
}

describe('@carapace/schemas discovery & zodToJsonSchema', () => {
  it('converts all supported Zod primitives, composites, wrappers, and descriptions to JSON Schema', () => {
    const complexSchema = z
      .object({
        id: z.string().uuid().describe('Unique identifier'),
        patternCode: z
          .string()
          .regex(/^[A-Z]+$/)
          .min(2)
          .max(10),
        exactTag: z.string().length(4),
        homepage: HttpsUrlSchema.describe('HTTPS citation URL'),
        createdAt: z.string().datetime({ offset: true }),
        score: z.number().int().min(0).max(100),
        ratio: z.number().gt(0).lt(1),
        active: z.boolean().default(true),
        verdict: z.enum(['EXECUTE', 'BLOCK_RISK']),
        version: z.literal('1.0.0'),
        tags: z.array(z.string().min(1)).min(1).max(5),
        metadata: z.record(
          z.string(),
          z.union([z.string(), z.number(), z.boolean(), z.null()]),
        ),
        optionalNote: z.string().nullable().optional(),
        defaultNullable: z.string().nullable().default(null),
      })
      .describe('Complex test payload');

    const jsonSchema = zodToJsonSchema(complexSchema);

    expect(jsonSchema.type).toBe('object');
    expect(jsonSchema.description).toBe('Complex test payload');
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.required).toEqual([
      'id',
      'patternCode',
      'exactTag',
      'homepage',
      'createdAt',
      'score',
      'ratio',
      'verdict',
      'version',
      'tags',
      'metadata',
    ]);

    expect(jsonSchema.properties?.id).toEqual({
      type: 'string',
      format: 'uuid',
      description: 'Unique identifier',
    });
    expect(jsonSchema.properties?.patternCode).toEqual({
      type: 'string',
      pattern: '^[A-Z]+$',
      minLength: 2,
      maxLength: 10,
    });
    expect(jsonSchema.properties?.exactTag).toEqual({
      type: 'string',
      minLength: 4,
      maxLength: 4,
    });
    expect(jsonSchema.properties?.homepage).toEqual({
      type: 'string',
      format: 'uri',
      description: 'HTTPS citation URL',
    });
    expect(jsonSchema.properties?.createdAt).toEqual({
      type: 'string',
      format: 'date-time',
    });
    expect(jsonSchema.properties?.score).toEqual({
      type: 'integer',
      minimum: 0,
      maximum: 100,
    });
    expect(jsonSchema.properties?.ratio).toEqual({
      type: 'number',
      exclusiveMinimum: 0,
      exclusiveMaximum: 1,
    });
    expect(jsonSchema.properties?.active).toEqual({
      type: 'boolean',
      default: true,
    });
    expect(jsonSchema.properties?.verdict).toEqual({
      type: 'string',
      enum: ['EXECUTE', 'BLOCK_RISK'],
    });
    expect(jsonSchema.properties?.version).toEqual({
      type: 'string',
      const: '1.0.0',
    });
    expect(jsonSchema.properties?.tags).toEqual({
      type: 'array',
      items: { type: 'string', minLength: 1 },
      minItems: 1,
      maxItems: 5,
    });
    expect(jsonSchema.properties?.metadata).toEqual({
      type: 'object',
      additionalProperties: {
        anyOf: [
          { type: 'string' },
          { type: 'number' },
          { type: 'boolean' },
          { type: 'null' },
        ],
      },
    });
    expect(jsonSchema.properties?.optionalNote).toEqual({
      anyOf: [{ type: 'string' }, { type: 'null' }],
    });
    expect(jsonSchema.properties?.defaultNullable).toEqual({
      anyOf: [{ type: 'string' }, { type: 'null' }],
      default: null,
    });

    const discriminated = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('a'), value: z.string() }),
      z.object({ kind: z.literal('b'), count: z.number().int() }),
    ]);
    expect(zodToJsonSchema(discriminated)).toEqual({
      anyOf: [
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'a' },
            value: { type: 'string' },
          },
          required: ['kind', 'value'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'b' },
            count: { type: 'integer' },
          },
          required: ['kind', 'count'],
          additionalProperties: false,
        },
      ],
    });
  });

  it('produces MCP tool definitions directly from Zod request schemas with zero drift', () => {
    const tools = getMcpToolDefinitions();
    expect(tools).toHaveLength(2);

    const guardTool = tools.find(
      (tool) => tool.name === 'carapace_guard_solana',
    );
    const swapTool = tools.find(
      (tool) => tool.name === 'carapace_build_safe_swap',
    );

    expect(guardTool).toBeDefined();
    expect(swapTool).toBeDefined();

    expect(guardTool?.inputSchema).toEqual(
      zodToJsonSchema(SolanaGuardRequestSchema),
    );
    expect(guardTool?.inputSchema.required).toEqual(['mint']);
    expect(guardTool?.inputSchema.properties?.inputMint?.default).toBe(
      USDC_MINT,
    );
    expect(guardTool?.inputSchema.properties?.amountAtomic?.default).toBe(
      '100000000',
    );
    expect(guardTool?.inputSchema.properties?.maxSlippageBps).toEqual({
      type: 'integer',
      minimum: 1,
      maximum: 1000,
      default: 150,
    });
    expect(guardTool?.inputSchema.properties?.mode).toEqual({
      type: 'string',
      enum: ['live', 'replay'],
      default: 'live',
      description:
        'Telemetry mode: "live" (default) or deprecated "replay" (scheduled for removal).',
    });
    expect(guardTool?.inputSchema.properties?.explain).toEqual({
      type: 'boolean',
      default: false,
    });
    expect(guardTool?.annotations.readOnlyHint).toBe(true);

    expect(swapTool?.inputSchema).toEqual(
      zodToJsonSchema(SafeRouteBuildRequestSchema),
    );
    expect(swapTool?.inputSchema.required).toEqual([
      'mint',
      'inputMint',
      'amountAtomic',
      'takerPublicKey',
    ]);
    expect(swapTool?.inputSchema.properties?.mode).toEqual({
      type: 'string',
      enum: ['swap_with_memo', 'memo_only'],
      default: 'swap_with_memo',
    });
    expect(swapTool?.annotations.destructiveHint).toBe(false);
  });

  it('builds a valid OpenAPI 3.1.0 document covering all required paths and zero schema drift', () => {
    const doc = buildOpenApiDocument(`${BASE_URL}/`);

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.license).toEqual({ name: 'MIT', identifier: 'MIT' });
    expect(doc.servers).toEqual([
      { url: BASE_URL, description: 'Carapace API origin' },
    ]);

    const expectedRoutes: Array<[string, 'get' | 'post']> = [
      ['/api/v1/assets', 'get'],
      ['/api/v1/presets', 'get'],
      ['/api/v1/guard/solana', 'post'],
      ['/api/v1/guard/solana/{mint}', 'get'],
      ['/api/v1/swap/usdc-balance', 'post'],
      ['/api/v1/swap/build', 'post'],
      ['/api/v1/swap/broadcast', 'post'],
      ['/api/v1/swap/status/{signature}', 'get'],
      ['/llms.txt', 'get'],
      ['/openapi.json', 'get'],
      ['/SKILL.md', 'get'],
      ['/.well-known/agent-registration.json', 'get'],
      ['/mcp', 'post'],
    ];

    expect(doc.paths['/health']).toBeUndefined();
    expect(doc.components.schemas.HealthResponse).toBeUndefined();
    expect(doc.tags.some((tag) => tag.name === 'System')).toBe(false);

    expect(Object.keys(doc.paths).sort()).toEqual(
      expectedRoutes.map(([path]) => path).sort(),
    );
    for (const [path, method] of expectedRoutes) {
      const pathItem = doc.paths[path];
      expect(pathItem?.[method]).toBeDefined();
      expect(pathItem?.[method]?.responses['200']).toBeDefined();
    }

    // OpenAPI 3.1.0 forbids OpenAPI 3.0 `nullable: true`
    expect(hasOpenApi30NullableFlag(doc)).toBe(false);

    // Every $ref must resolve to components.schemas
    const refs = collectAllRefs(doc);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith('#/components/schemas/')).toBe(true);
      const schemaName = ref.replace('#/components/schemas/', '');
      expect(doc.components.schemas[schemaName]).toBeDefined();
    }

    // Zero drift across Zod -> OpenAPI components -> MCP tools
    const mcpTools = getMcpToolDefinitions();
    expect(doc.components.schemas.SolanaGuardRequest).toEqual(
      zodToJsonSchema(SolanaGuardRequestSchema),
    );
    expect(doc.components.schemas.SolanaGuardRequest).toEqual(
      mcpTools[0]?.inputSchema,
    );
    expect(doc.components.schemas.SafeRouteBuildRequest).toEqual(
      zodToJsonSchema(SafeRouteBuildRequestSchema),
    );
    expect(doc.components.schemas.SafeRouteBuildRequest).toEqual(
      mcpTools[1]?.inputSchema,
    );
    expect(doc.components.schemas.SolanaGuardResponse).toEqual(
      zodToJsonSchema(SolanaGuardResponseSchema),
    );
    expect(doc.components.schemas.SafeRouteBuildResponse).toEqual(
      zodToJsonSchema(SafeRouteBuildResponseSchema),
    );
    expect(doc.components.schemas.SafeRouteBroadcastRequest).toEqual(
      zodToJsonSchema(SafeRouteBroadcastRequestSchema),
    );
    expect(doc.components.schemas.SafeRouteBroadcastResponse).toEqual(
      zodToJsonSchema(SafeRouteBroadcastResponseSchema),
    );
    expect(doc.components.schemas.PresetsResponse).toEqual(
      zodToJsonSchema(PresetsResponseSchema),
    );
    expect(doc.components.schemas.EquityMarketSession?.enum).toEqual([
      'REGULAR',
      'EXTENDED',
      'OVERNIGHT',
      'CLOSED',
    ]);
    expect(doc.components.schemas.EquityReferenceSource?.enum).toEqual([
      'DIA_LUMINA',
      'XSTOCKS_ISSUER',
    ]);
    expect(doc.components.schemas.GuardVerdict?.enum).toEqual([
      ...GuardVerdictSchema.options,
    ]);

    // GET /api/v1/guard/solana/{mint} parameters match SolanaGuardRequestSchema
    const getGuardOp = doc.paths['/api/v1/guard/solana/{mint}']?.get;
    const mintParam = getGuardOp?.parameters?.find((p) => p.name === 'mint');
    expect(mintParam?.in).toBe('path');
    expect(mintParam?.required).toBe(true);
    const inputMintParam = getGuardOp?.parameters?.find(
      (p) => p.name === 'inputMint',
    );
    expect(inputMintParam?.description).toContain('USDC');
    expect(inputMintParam?.description).toContain('6 decimals');
    expect(inputMintParam?.description).toContain('USDT');
    expect(inputMintParam?.description).toContain(USDT_MINT);
    expect(inputMintParam?.description).toContain('WSOL');
    expect(inputMintParam?.description).toContain('9 decimals');
    const amountParam = getGuardOp?.parameters?.find(
      (p) => p.name === 'amountAtomic',
    );
    expect(amountParam?.in).toBe('query');
    expect(amountParam?.required).toBe(false);
    expect(amountParam?.schema).toEqual(
      zodToJsonSchema(SolanaGuardRequestSchema.shape.amountAtomic),
    );
    expect(amountParam?.description).toContain('inputMint base units');
    expect(amountParam?.schema.pattern).toBe(
      zodToJsonSchema(AtomicAmountSchema).pattern,
    );

    // UnsupportedInstrumentError component schema (note: zodToJsonSchema emits JSON Schema 2020-12 prefixItems + items: { anyOf: [] } for z.tuple)
    const unsupportedSchema = doc.components.schemas.UnsupportedInstrumentError;
    expect(unsupportedSchema).toEqual(
      zodToJsonSchema(UnsupportedInstrumentErrorSchema),
    );
    expect(unsupportedSchema?.properties?.error).toEqual({
      type: 'string',
      const: 'UNSUPPORTED_INSTRUMENT',
    });
    expect(unsupportedSchema?.properties?.reasonCode?.enum).toEqual([
      ...UnsupportedInstrumentReasonCodeSchema.options,
    ]);
    expect(unsupportedSchema?.properties?.retryable).toEqual({
      type: 'boolean',
      const: false,
    });
    expect(unsupportedSchema?.properties?.requiresCautionAck).toEqual({
      type: 'boolean',
      const: false,
    });
    expect(unsupportedSchema?.properties?.supportedSettlementAssets).toEqual({
      type: 'array',
      minItems: 3,
      maxItems: 3,
      prefixItems: [
        { type: 'string', const: 'USDC' },
        { type: 'string', const: 'USDT' },
        { type: 'string', const: 'SOL' },
      ],
      items: { anyOf: [] },
    });
    expect(unsupportedSchema?.properties?.supportedSettlementMints).toEqual({
      type: 'array',
      minItems: 3,
      maxItems: 3,
      prefixItems: [
        { type: 'string', const: USDC_MINT },
        { type: 'string', const: USDT_MINT },
        { type: 'string', const: WSOL_MINT },
      ],
      items: { anyOf: [] },
    });

    // Verified stock-only presets/assets wording (no "Safe, Trap" / "No-Pool")
    expect(doc.paths['/api/v1/assets']?.get?.summary).toContain(
      'verified tokenized stock/ETF',
    );
    expect(doc.paths['/api/v1/assets']?.get?.description).toContain(
      'verified tokenized stock/ETF',
    );
    expect(doc.paths['/api/v1/presets']?.get?.summary).toContain(
      'tokenized stock/ETF example presets',
    );
    expect(doc.paths['/api/v1/presets']?.get?.description).toContain('USDT');
    expect(doc.paths['/api/v1/presets']?.get?.description).toContain(
      'live Backed xStocks issuer verification',
    );

    // MCP tool descriptions document USDC default on guard, USDT, required inputMint on swap/build, preflight balance checks, ~60s rebuild guidance, 422 UNSUPPORTED_INSTRUMENT, broadcast relay caveat, and retryable 503 degradation
    expect(mcpTools[0]?.description).toContain('USDC');
    expect(mcpTools[0]?.description).toContain('6 decimals');
    expect(mcpTools[0]?.description).toContain('USDT');
    expect(mcpTools[0]?.description).toContain(USDT_MINT);
    expect(mcpTools[0]?.description).toContain(WSOL_MINT);
    expect(mcpTools[0]?.description).toContain('9 decimals');
    expect(mcpTools[0]?.description).toContain('inputMintDefaulted');
    expect(mcpTools[0]?.description).toContain('UNSUPPORTED_INSTRUMENT');
    expect(mcpTools[0]?.description).toContain(
      'UNVERIFIED_INSTRUMENT_IDENTITY',
    );
    expect(mcpTools[0]?.description).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
    expect(mcpTools[0]?.description).toContain('GUARD_UPSTREAM_DEGRADED');
    expect(mcpTools[0]?.description).toContain('503');
    expect(mcpTools[1]?.description).toContain('REPLAY_SWAP_BLOCKED');
    expect(mcpTools[1]?.description).toContain('UNSUPPORTED_INSTRUMENT');
    expect(mcpTools[1]?.description).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
    expect(mcpTools[1]?.description).toContain('Requires inputMint explicitly');
    expect(mcpTools[1]?.description).toContain('USDC');
    expect(mcpTools[1]?.description).toContain('USDT');
    expect(mcpTools[1]?.description).toContain(USDT_MINT);
    expect(mcpTools[1]?.description).toContain('6 decimals');
    expect(mcpTools[1]?.description).toContain('WSOL');
    expect(mcpTools[1]?.description).toContain('walletInputBalanceAtomic');
    expect(mcpTools[1]?.description).toContain('requiredInputAmountAtomic');
    expect(mcpTools[1]?.description).toContain('hasSufficientInputBalance');
    expect(mcpTools[1]?.description).toContain('~60s');
    expect(mcpTools[1]?.description).toContain('validForSeconds');
    expect(mcpTools[1]?.description).toContain('signingGuidance');
    expect(mcpTools[1]?.description).toContain('rebuild');
    expect(mcpTools[1]?.description).toContain('Lighthouse');
    expect(mcpTools[1]?.description).toContain('omit the url parameter');
    expect(mcpTools[1]?.description).toContain(
      'RELIABLE_SIMULATION_NOT_POSSIBLE',
    );
    for (const code of SwapFundingErrorCodeSchema.options) {
      expect(mcpTools[1]?.description).toContain(code);
    }
    expect(mcpTools[1]?.description).toContain(
      'without unsignedTransactionBase64',
    );
    expect(mcpTools[1]?.description).toContain('memo_only');
    expect(mcpTools[1]?.description).toContain('GUARD_UPSTREAM_DEGRADED');
    expect(mcpTools[1]?.description).toContain('503');
    expect(mcpTools[1]?.description).toContain('pass-through RPC relay only');
    expect(mcpTools[1]?.description).toContain(
      'does not independently verify transaction provenance, mints, or instructions',
    );
    expect(mcpTools[1]?.description).toContain(
      'stocks-only transaction verification service',
    );

    // POST /api/v1/guard/solana, GET /api/v1/guard/solana/{mint}, and POST /api/v1/swap/build document HTTP 422 UNSUPPORTED_INSTRUMENT and HTTP 503 GUARD_UPSTREAM_DEGRADED
    const expected422UnsupportedRef = {
      $ref: '#/components/schemas/UnsupportedInstrumentError',
    };
    const expected503Ref = {
      $ref: '#/components/schemas/GuardUpstreamDegradedError',
    };
    const expectedFundingRef = {
      $ref: '#/components/schemas/SwapFundingError',
    };
    expect(
      doc.paths['/api/v1/guard/solana']?.post?.responses['422']?.content?.[
        'application/json'
      ]?.schema,
    ).toEqual(expected422UnsupportedRef);
    expect(
      doc.paths['/api/v1/guard/solana/{mint}']?.get?.responses['422']
        ?.content?.['application/json']?.schema,
    ).toEqual(expected422UnsupportedRef);
    expect(
      doc.paths['/api/v1/guard/solana']?.post?.responses['503']?.content?.[
        'application/json'
      ]?.schema,
    ).toEqual(expected503Ref);
    expect(
      doc.paths['/api/v1/guard/solana']?.post?.responses['503']?.description,
    ).toContain('ISSUER_VERIFICATION_UNAVAILABLE');
    expect(
      doc.paths['/api/v1/guard/solana/{mint}']?.get?.responses['503']
        ?.content?.['application/json']?.schema,
    ).toEqual(expected503Ref);
    expect(
      doc.paths['/api/v1/guard/solana/{mint}']?.get?.responses['503']
        ?.description,
    ).toContain('ISSUER_VERIFICATION_UNAVAILABLE');

    // POST /api/v1/swap/build documents HTTP 422 UnsupportedInstrumentError / SwapFundingError / POLICY_GATE_BLOCKED, HTTP 503 GUARD_UPSTREAM_DEGRADED / SwapFundingError, required inputMint, and preflight input balance fields
    const swapBuildOp = doc.paths['/api/v1/swap/build']?.post;
    expect(swapBuildOp?.description).toContain('GUARD_EVIDENCE_MISMATCH');
    expect(swapBuildOp?.description).toContain('UNSUPPORTED_INSTRUMENT');
    expect(swapBuildOp?.description).toContain('USDT');
    expect(swapBuildOp?.description).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
    expect(
      swapBuildOp?.responses['422']?.content?.['application/json']?.schema
        ?.anyOf,
    ).toEqual(
      expect.arrayContaining([
        expected422UnsupportedRef,
        expectedFundingRef,
        { $ref: '#/components/schemas/PolicyGateBlockedError' },
        { $ref: '#/components/schemas/PreSignSimulationFailedError' },
      ]),
    );
    expect(
      swapBuildOp?.responses['503']?.content?.['application/json']?.schema,
    ).toEqual({
      anyOf: [
        expected503Ref,
        expectedFundingRef,
        { $ref: '#/components/schemas/PreSignSimulationFailedError' },
      ],
    });
    expect(swapBuildOp?.responses['503']?.description).toContain(
      'ISSUER_VERIFICATION_UNAVAILABLE',
    );
    expect(swapBuildOp?.description).toContain('Requires inputMint explicitly');
    expect(swapBuildOp?.description).toContain('hasSufficientInputBalance');
    expect(swapBuildOp?.description).toContain('walletInputBalanceAtomic');
    expect(swapBuildOp?.description).toContain('requiredInputAmountAtomic');
    expect(swapBuildOp?.description).toContain('~60s');
    expect(swapBuildOp?.description).toContain('rebuild');
    expect(swapBuildOp?.description).toContain('Lighthouse');
    expect(swapBuildOp?.description).toContain('omit the url parameter');
    expect(swapBuildOp?.description).toContain(
      'RELIABLE_SIMULATION_NOT_POSSIBLE',
    );
    expect(swapBuildOp?.description).toContain('GUARD_UPSTREAM_DEGRADED');
    expect(doc.components.schemas.SwapFundingError?.required).toEqual(
      expect.arrayContaining([
        'error',
        'message',
        'verdict',
        'auditHash',
        'inputMint',
        'walletInputBalanceAtomic',
        'requiredInputAmountAtomic',
        'walletSolLamports',
        'minimumRequiredLamports',
        'preflight',
      ]),
    );
    expect(
      doc.components.schemas.SwapFundingError?.properties?.error?.enum,
    ).toEqual([...SwapFundingErrorCodeSchema.options]);
    expect(doc.components.schemas.EquityPriceCheckReason?.enum).toEqual([
      ...EquityPriceCheckReasonSchema.options,
    ]);
    expect(doc.components.schemas.SafeRouteBuildResponse?.properties).toEqual(
      expect.objectContaining({
        equityPriceChecked: expect.objectContaining({ type: 'boolean' }),
        equityPriceCheckReason: expect.objectContaining({
          type: 'string',
          enum: [...EquityPriceCheckReasonSchema.options],
        }),
        equityPriceCheckMessage: expect.objectContaining({ type: 'string' }),
      }),
    );
    expect(
      doc.components.schemas.SafeRouteBuildResponse?.properties
        ?.simulationSummary?.properties?.effectiveSlippageBps,
    ).toEqual(
      expect.objectContaining({
        type: 'integer',
        minimum: 1,
        maximum: 10_000,
      }),
    );
    expect(doc.components.schemas.SafeRouteBuildResponse?.required).toEqual(
      expect.arrayContaining([
        'inputMint',
        'inputMintSymbol',
        'inputMintDecimals',
        'inputMintDefaulted',
        'validForSeconds',
        'signingGuidance',
      ]),
    );
    expect(
      doc.components.schemas.SafeRouteBuildResponse?.properties?.preflight
        ?.required,
    ).toEqual(
      expect.arrayContaining([
        'inputAtaAddress',
        'walletInputBalanceAtomic',
        'requiredInputAmountAtomic',
        'hasSufficientInputBalance',
      ]),
    );
    expect(
      doc.components.schemas.PolicyGateBlockedError?.properties?.error,
    ).toEqual({
      type: 'string',
      const: 'POLICY_GATE_BLOCKED',
    });
    expect(
      doc.components.schemas.GuardUpstreamDegradedError?.properties?.error,
    ).toEqual({
      type: 'string',
      const: 'GUARD_UPSTREAM_DEGRADED',
    });
    expect(
      doc.components.schemas.GuardUpstreamDegradedError?.properties?.retryable,
    ).toEqual({
      type: 'boolean',
      const: true,
    });

    expect(
      doc.components.schemas.SolanaGuardResponse?.properties?.safeRoute
        ?.properties?.buildEndpoint,
    ).toEqual({
      type: 'string',
      const: '/api/v1/swap/build',
    });
    expect(
      doc.components.schemas.SafeRouteBuildResponse?.properties
        ?.lastValidBlockHeight,
    ).toEqual({
      type: 'integer',
      minimum: 0,
    });
    expect(
      doc.components.schemas.PresetsResponse?.properties?.presets?.minItems,
    ).toBe(1);
    const broadcastOp = doc.paths['/api/v1/swap/broadcast']?.post;
    expect(broadcastOp?.summary).toContain('pass-through RPC relay only');
    expect(broadcastOp?.description).toContain('Pass-through RPC relay only');
    expect(broadcastOp?.description).toContain(
      'does not independently verify transaction provenance, mints, or instructions',
    );
    expect(broadcastOp?.description).toContain(
      'stocks-only transaction verification service',
    );
    expect(
      broadcastOp?.responses['502']?.content?.['application/json']?.schema,
    ).toEqual({ $ref: '#/components/schemas/RpcBroadcastRejected' });
    // Sell/exit flow docs across Zod request schemas, MCP tools, OpenAPI, llms.txt, and SKILL.md
    expect(
      zodToJsonSchema(SolanaGuardRequestSchema.shape.mint).description,
    ).toContain(WSOL_MINT);
    expect(
      zodToJsonSchema(SolanaGuardRequestSchema.shape.mint).description,
    ).toContain('sells/exits');
    expect(
      zodToJsonSchema(SafeRouteBuildRequestSchema.shape.mint).description,
    ).toContain(WSOL_MINT);
    expect(mcpTools[0]?.description).toContain('sell/exit flows');
    expect(mcpTools[0]?.description).toContain('ZERO_SUPPLY_MINT');
    expect(mcpTools[0]?.description).toContain('scaledUiAmountConfig');
    expect(mcpTools[1]?.description).toContain('sell/exit swaps');
    expect(mcpTools[1]?.description).toContain('unwraps WSOL to native SOL');
    expect(doc.paths['/api/v1/guard/solana']?.post?.parameters).toBeUndefined();
    expect(doc.paths['/api/v1/guard/solana']?.post?.description).toContain(
      'JSON request body only',
    );
    expect(doc.paths['/api/v1/guard/solana']?.post?.description).toContain(
      '?mode=',
    );
    expect(doc.paths['/api/v1/guard/solana']?.post?.description).toContain(
      'HTTP 400 INVALID_REQUEST',
    );
    expect(doc.paths['/api/v1/guard/solana']?.post?.description).toContain(
      'deprecated',
    );
    expect(
      doc.paths['/api/v1/guard/solana']?.post?.responses['400']?.description,
    ).toContain('mode query parameter');
    expect(doc.paths['/api/v1/guard/solana']?.post?.description).toContain(
      'ZERO_SUPPLY_MINT',
    );
    expect(swapBuildOp?.description).toContain('unwraps WSOL to native SOL');
    expect(mintParam?.description).toContain(WSOL_MINT);
    expect(
      doc.components.schemas.RpcBroadcastRejected?.properties?.reason?.enum,
    ).toEqual([
      'TOKEN_ACCOUNT_NOT_INITIALIZED',
      'INVALID_TOKEN_ACCOUNT',
      'SLIPPAGE_TOLERANCE_EXCEEDED',
      'INSUFFICIENT_FUNDS',
      'INSUFFICIENT_SOL_FOR_RENT',
    ]);
  });

  it('builds concise llms.txt covering endpoints, all 5 verdicts, Memo v2, zero-LLM short-circuit, attribution, and MCP tools', () => {
    const llmsTxt = buildLlmsTxt(`${BASE_URL}/`);

    expect(llmsTxt).toContain(BASE_URL);
    for (const verdict of GuardVerdictSchema.options) {
      expect(llmsTxt).toContain(verdict);
    }
    for (const endpoint of [
      '/api/v1/assets',
      '/api/v1/presets',
      '/api/v1/guard/solana',
      '/api/v1/guard/solana/{mint}',
      '/api/v1/swap/build',
      '/api/v1/swap/broadcast',
      '/api/v1/swap/status/{signature}',
      '/llms.txt',
      '/openapi.json',
      '/SKILL.md',
      '/.well-known/agent-registration.json',
      '/mcp',
    ]) {
      expect(llmsTxt).toContain(endpoint);
    }
    expect(llmsTxt).not.toContain('/health');
    expect(llmsTxt).toContain(MEMO_PROGRAM_ID);
    expect(llmsTxt).toContain('Zero-Custody');
    expect(llmsTxt).toContain('Zero-LLM Short-Circuit');
    expect(llmsTxt).toContain('$0.00');
    expect(llmsTxt).toContain('Data provided by CoinGecko');
    expect(llmsTxt).toContain('On-chain data provided by GeckoTerminal');
    expect(llmsTxt).toContain('utm_source=carapace&utm_medium=referral');
    expect(llmsTxt).toContain('carapace_guard_solana');
    expect(llmsTxt).toContain('carapace_build_safe_swap');
    expect(llmsTxt).toContain('6 decimals');
    expect(llmsTxt).toContain('9 decimals');
    expect(llmsTxt).toContain('USDT');
    expect(llmsTxt).toContain(USDT_MINT);
    expect(llmsTxt).toContain('inputMintDefaulted');
    expect(llmsTxt).toContain('requires `inputMint` explicitly');
    expect(llmsTxt).toContain('preflight.hasSufficientInputBalance');
    expect(llmsTxt).toContain('preflight.walletInputBalanceAtomic');
    expect(llmsTxt).toContain('preflight.requiredInputAmountAtomic');
    expect(llmsTxt).toContain('Sell/exit flows');
    expect(llmsTxt).toContain('ZERO_SUPPLY_MINT');
    expect(llmsTxt).toContain('~60s');
    expect(llmsTxt).toContain('validForSeconds');
    expect(llmsTxt).toContain('signingGuidance');
    expect(llmsTxt).toContain('rebuild immediately before wallet signing');
    expect(llmsTxt).toContain('Lighthouse');
    expect(llmsTxt).toContain('omit the `url` parameter');
    expect(llmsTxt).toContain('EQUITY_OFF_HOURS');
    expect(llmsTxt).toContain('EQUITY_MARKET_CLOSED');
    expect(llmsTxt).toContain('RELIABLE_SIMULATION_NOT_POSSIBLE');
    expect(llmsTxt).toContain('UNSUPPORTED_INSTRUMENT');
    expect(llmsTxt).toContain('ISSUER_VERIFICATION_UNAVAILABLE');
    expect(llmsTxt).toContain('UNVERIFIED_INSTRUMENT_IDENTITY');
    expect(llmsTxt).toContain('GUARD_UPSTREAM_DEGRADED');
    expect(llmsTxt).toContain('503');
    expect(llmsTxt).toContain('pass-through RPC relay only');
    expect(llmsTxt).toContain(
      'does not independently verify transaction provenance, mints, or instructions',
    );
    expect(llmsTxt).toContain('stocks-only transaction verification service');
    for (const code of SwapFundingErrorCodeSchema.options) {
      expect(llmsTxt).toContain(code);
    }
    expect(llmsTxt).toContain('walletSolLamports');
    expect(llmsTxt).toContain('minimumRequiredLamports');
    expect(llmsTxt).toContain('never returning `unsignedTransactionBase64`');
    expect(llmsTxt).toContain('JSON body only');
    expect(llmsTxt).toContain('`?mode=`');
    expect(llmsTxt).toContain('INVALID_REQUEST');
    expect(llmsTxt).toContain('deprecated and scheduled for removal');
  });

  it('keeps llms.txt HTTP endpoints in exact parity with OpenAPI paths and methods', () => {
    const llmsTxt = buildLlmsTxt(BASE_URL);
    const doc = buildOpenApiDocument(BASE_URL);
    const escapedBase = BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const llmsEntries: string[] = [];

    for (const match of llmsTxt.matchAll(
      new RegExp(`^- \`(GET|POST) ${escapedBase}(\\/[^\`]+)\``, 'gm'),
    )) {
      const [, method, routePath] = match;
      if (!method || !routePath) continue;
      llmsEntries.push(`${method} ${routePath}`);
    }

    const openApiEntries: string[] = [];
    for (const [routePath, pathItem] of Object.entries(doc.paths)) {
      if (pathItem.get) openApiEntries.push(`GET ${routePath}`);
      if (pathItem.post) openApiEntries.push(`POST ${routePath}`);
    }

    expect(llmsEntries.length).toBeGreaterThan(0);
    expect(llmsEntries.sort()).toEqual(openApiEntries.sort());
  });

  it('builds machine-readable SKILL.md covering workflow, explain flag, replay mode, and HTTP 422 POLICY_GATE_BLOCKED', () => {
    const skillMd = buildSkillMd(BASE_URL);

    expect(skillMd).toContain('carapace_guard_solana');
    expect(skillMd).toContain('carapace_build_safe_swap');
    expect(skillMd).toContain('explain');
    expect(skillMd).toContain('SHORT_CIRCUITED');
    expect(skillMd).toContain('mode: "live"');
    expect(skillMd).toContain('mode: "replay"');
    expect(skillMd).toContain('JSON body only');
    expect(skillMd).toContain('`?mode=`');
    expect(skillMd).toContain('INVALID_REQUEST');
    expect(skillMd).toContain('deprecated, scheduled for removal');
    expect(skillMd).toContain('RECORDED_REPLAY');
    expect(skillMd).toContain('REPLAY_SWAP_BLOCKED');
    expect(skillMd).toContain('UNSUPPORTED_INSTRUMENT');
    expect(skillMd).toContain('ISSUER_VERIFICATION_UNAVAILABLE');
    expect(skillMd).toContain('UNVERIFIED_INSTRUMENT_IDENTITY');
    expect(skillMd).toContain('POLICY_GATE_BLOCKED');
    expect(skillMd).toContain('GUARD_UPSTREAM_DEGRADED');
    expect(skillMd).toContain('503');
    expect(skillMd).toContain('retryable: true');
    expect(skillMd).toContain('RPC_BROADCAST_REJECTED');
    expect(skillMd).toContain('TOKEN_ACCOUNT_NOT_INITIALIZED');
    expect(skillMd).toContain('INSUFFICIENT_SOL_FOR_RENT');
    expect(skillMd).toContain('422');
    expect(skillMd).toContain('memo_only');
    expect(skillMd).toContain('acknowledgeCaution: true');
    expect(skillMd).toContain('6 decimals');
    expect(skillMd).toContain('9 decimals');
    expect(skillMd).toContain('USDT');
    expect(skillMd).toContain(USDT_MINT);
    expect(skillMd).toContain('inputMintDefaulted');
    expect(skillMd).toContain('required `inputMint`');
    expect(skillMd).toContain('Sell / exit flows');
    expect(skillMd).toContain('ZERO_SUPPLY_MINT');
    expect(skillMd).toContain('unwraps WSOL to native SOL');
    expect(skillMd).toContain('preflight.hasSufficientSol !== false');
    expect(skillMd).toContain('preflight.hasSufficientInputBalance !== false');
    expect(skillMd).toContain('preflight.walletInputBalanceAtomic');
    expect(skillMd).toContain('preflight.requiredInputAmountAtomic');
    expect(skillMd).toContain('pass-through RPC relay only');
    expect(skillMd).toContain(
      'does not independently verify transaction provenance, mints, or instructions',
    );
    expect(skillMd).toContain('stocks-only transaction verification service');
    for (const code of SwapFundingErrorCodeSchema.options) {
      expect(skillMd).toContain(code);
    }
    expect(skillMd).toContain('walletSolLamports');
    expect(skillMd).toContain('minimumRequiredLamports');
    expect(skillMd).toContain('without `unsignedTransactionBase64`');
    expect(skillMd).toContain('~60 seconds');
    expect(skillMd).toContain('validForSeconds');
    expect(skillMd).toContain('signingGuidance');
    expect(skillMd).toContain('Rebuild immediately before wallet signing');
    expect(skillMd).toContain('Lighthouse');
    expect(skillMd).toContain('omit `url`');
    expect(skillMd).toContain('RELIABLE_SIMULATION_NOT_POSSIBLE');
    for (const verdict of GuardVerdictSchema.options) {
      expect(skillMd).toContain(verdict);
    }
  });

  it('builds valid /.well-known/agent-registration.json with discovery URLs, MCP endpoint, tools, MIT license, and zero custody', () => {
    const registration = buildAgentRegistration(`${BASE_URL}/`);

    expect(registration.baseUrl).toBe(BASE_URL);
    expect(registration.openApiUrl).toBe(`${BASE_URL}/openapi.json`);
    expect(registration.llmsTxtUrl).toBe(`${BASE_URL}/llms.txt`);
    expect(registration.skillMdUrl).toBe(`${BASE_URL}/SKILL.md`);
    expect(registration.registrationUrl).toBe(
      `${BASE_URL}/.well-known/agent-registration.json`,
    );
    expect(registration.description).toContain('USDT');
    expect(registration.mcp.endpoint).toBe(`${BASE_URL}/mcp`);
    expect(registration.mcp.transport).toBe('streamable-http');
    expect(registration.mcp.tools.map((tool) => tool.name)).toEqual([
      'carapace_guard_solana',
      'carapace_build_safe_swap',
    ]);
    expect(registration.mcp.tools[1]?.description).toContain(
      'pass-through RPC relay only',
    );
    expect(registration.license).toBe('MIT');
    expect(registration.openCore).toBe(true);
    expect(registration.custodyPosture).toBe('ZERO_CUSTODY');
    expect(registration.nonCustodial).toBe(true);
    expect(registration.supportedVerdicts).toEqual([
      ...GuardVerdictSchema.options,
    ]);
  });

  it('builds RFC 9116 security.txt normalized to baseUrl', () => {
    const securityTxt = buildSecurityTxt(`${BASE_URL}/`);
    expect(securityTxt).toContain(
      'Contact: https://github.com/nicky-ru/carapace/security/advisories',
    );
    expect(securityTxt).toContain(
      'Contact: https://github.com/nicky-ru/carapace/issues',
    );
    expect(securityTxt).toContain(
      `Canonical: ${BASE_URL}/.well-known/security.txt`,
    );
    expect(securityTxt).toContain(
      'Policy: https://github.com/nicky-ru/carapace',
    );
    expect(securityTxt).toContain('Preferred-Languages: en');
    expect(securityTxt).toContain('Expires:');
  });

  it('enforces hard bans: zero v1+ modules, zero x402/DB references, and zero CoinGecko endorsement claims', () => {
    const corpus = [
      JSON.stringify(getMcpToolDefinitions()),
      JSON.stringify(buildOpenApiDocument(BASE_URL)),
      buildLlmsTxt(BASE_URL),
      buildSkillMd(BASE_URL),
      JSON.stringify(buildAgentRegistration(BASE_URL)),
      buildSecurityTxt(BASE_URL),
    ].join('\n');

    const bannedPatterns = [
      new RegExp(['base', '-b20'].join(''), 'i'),
      new RegExp(['trust', '-sniper'].join(''), 'i'),
      new RegExp(['collateral', '-watch'].join(''), 'i'),
      /drizzle|neondatabase|x402|\b402\b/i,
      /pyth|hermes/i,
      /Safe,\s*Trap|No-Pool/,
      /(partner with|collaboration with|official data partner|endorsed by|recommends|together with)\s+coingecko/i,
      /coingecko\s+recommends/i,
    ];

    for (const pattern of bannedPatterns) {
      expect(corpus).not.toMatch(pattern);
    }
    expect(buildLlmsTxt(BASE_URL)).toContain('DIA Lumina');
    expect(buildLlmsTxt(BASE_URL)).toContain('ISSUER_QUOTE_UNVERIFIED_AGE');
    expect(buildSkillMd(BASE_URL)).toContain('DIA Lumina');
    expect(buildSkillMd(BASE_URL)).toContain('ISSUER_QUOTE_UNVERIFIED_AGE');
  });
});

it('normalizes discovery bases and preserves the localhost fallback', () => {
  expect(buildLlmsTxt(`  ${BASE_URL}${'/'.repeat(100000)}  `)).toBe(
    buildLlmsTxt(BASE_URL),
  );
  expect(buildLlmsTxt(`${BASE_URL}/${'/'.repeat(100000)}path/`)).toContain(
    `${BASE_URL}/${'/'.repeat(100000)}path`,
  );
  for (const base of ['', '   ', ' /// ']) {
    expect(buildLlmsTxt(base)).toBe(buildLlmsTxt('http://localhost:3001'));
  }
});

it('publishes the same equity scope and hosted evidence limits across discovery surfaces', () => {
  const openapi = buildOpenApiDocument(BASE_URL);
  const skill = buildSkillMd(BASE_URL);
  const llms = buildLlmsTxt(BASE_URL);
  for (const copy of [
    openapi.info.title,
    skill,
    llms,
    buildAgentRegistration(BASE_URL).description,
    ...getMcpToolDefinitions().map((t) => t.description),
  ]) {
    expect(copy).toMatch(/tokenized stocks and ETFs/i);
    expect(copy).not.toMatch(
      /honeypot|wash-pool|gt-verified listed mint|memecoin|rug[- ]?check/i,
    );
  }
  expect(skill).toContain('dataMode: "LIVE"');
  expect(skill).toContain('MARKET_UNAVAILABLE');
  expect(skill).toContain('telemetry.heldToken');
});

it('publishes consistent market and swap policies across discovery surfaces', () => {
  for (const surface of [
    buildLlmsTxt(BASE_URL),
    buildSkillMd(BASE_URL),
    JSON.stringify(buildOpenApiDocument(BASE_URL)),
    JSON.stringify(getMcpToolDefinitions()),
  ]) {
    for (const phrase of [
      'MARKET_UNAVAILABLE (INFO)',
      'safeRoute.allowed',
      'safeRoute.requiresCautionAck',
      'requireFreshReference: true',
      'always requires it on retry',
      'Confirmed halts block swaps',
      'Use USDC',
      '70 bps',
      '75 bps',
      '150 bps',
      'requiresCautionAck: false',
      'equityPriceChecked: false',
      'equityPriceCheckReason',
      'equityPriceCheckMessage',
      'effectiveSlippageBps',
    ]) {
      expect(surface).toContain(phrase);
    }
    expect(surface).not.toMatch(
      /MARKET_UNAVAILABLE.{0,50}(alone still return|limits an otherwise clean verdict)/,
    );
  }
});
