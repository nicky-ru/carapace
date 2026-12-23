import { z } from 'zod';
import {
  AssetCatalogSchema,
  AtomicAmountSchema,
  CoinGeckoAttributionSchema,
  NonNegativeAtomicAmountSchema,
  PresetItemSchema,
  PresetsResponseSchema,
  SolanaGuardRequestSchema,
  SolanaGuardResponseSchema,
  SolanaMintSchema,
  Token2022ExtensionSummarySchema,
  USDC_MINT,
  WSOL_MINT,
} from './guard-solana.js';
import {
  ReplayCategorySchema,
  ReplayManifestEntrySchema,
  ReplayManifestSchema,
} from './replay.js';
import {
  MEMO_PROGRAM_ID,
  RpcBroadcastRejectedSchema,
  SAFE_ROUTE_TX_VALID_FOR_SECONDS,
  SafeRouteBroadcastRequestSchema,
  SafeRouteBroadcastResponseSchema,
  SafeRouteBuildRequestSchema,
  SafeRouteBuildResponseSchema,
  SafeRouteFeeConfigSchema,
  SafeRoutePreflightSchema,
  SafeRouteTierSchema,
} from './swap.js';
import {
  CitationLinkSchema,
  DataModeSchema,
  FlagCategorySchema,
  FlagSeveritySchema,
  GuardVerdictSchema,
  ReasonCodeSchema,
  RiskFlagSchema,
} from './verdict.js';

export type JsonSchemaPrimitive = string | number | boolean | null;

export interface JsonSchemaObject {
  type?: string | readonly string[];
  description?: string;
  default?: unknown;
  const?: JsonSchemaPrimitive;
  enum?: readonly JsonSchemaPrimitive[];
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  items?: JsonSchemaObject;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, JsonSchemaObject>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchemaObject;
  anyOf?: readonly JsonSchemaObject[];
  allOf?: readonly JsonSchemaObject[];
  $ref?: string;
}

const COINGECKO_ATTRIBUTION_URL =
  'https://www.coingecko.com?utm_source=carapace&utm_medium=referral';
const GECKOTERMINAL_ATTRIBUTION_URL =
  'https://www.geckoterminal.com?utm_source=carapace&utm_medium=referral';

const ApiErrorResponseSchema = z.object({
  error: ReasonCodeSchema,
  message: z.string().min(1),
  details: z.unknown().optional(),
});

const PolicyGateBlockedErrorSchema = z.object({
  error: z.literal('POLICY_GATE_BLOCKED'),
  message: z.string().min(1),
  verdict: GuardVerdictSchema,
  reasonCodes: z.array(ReasonCodeSchema),
  auditHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  requiresCautionAck: z.boolean(),
});

const GuardUpstreamDegradedErrorSchema = z.object({
  error: z.literal('GUARD_UPSTREAM_DEGRADED'),
  message: z.string().min(1),
  retryable: z.literal(true),
  retryAfterSeconds: z.number().int().positive(),
  degradedReasonCodes: z.array(ReasonCodeSchema).min(1),
  reasonCodes: z.array(ReasonCodeSchema),
});

const McpJsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const McpToolAnnotationsSchema = z.object({
  readOnlyHint: z.boolean(),
  destructiveHint: z.boolean(),
  idempotentHint: z.boolean(),
  openWorldHint: z.boolean(),
});

const AgentRegistrationToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: McpToolAnnotationsSchema.optional(),
});

const AgentRegistrationSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  name: z.literal('Carapace'),
  version: z.string().min(1),
  description: z.string().min(1),
  chain: z.literal('solana'),
  license: z.literal('MIT'),
  openCore: z.literal(true),
  custodyPosture: z.literal('ZERO_CUSTODY'),
  nonCustodial: z.literal(true),
  activeModules: z.array(z.string().min(1)).min(1),
  supportedVerdicts: z.array(GuardVerdictSchema).min(1),
  baseUrl: z.string().url(),
  openApiUrl: z.string().url(),
  llmsTxtUrl: z.string().url(),
  skillMdUrl: z.string().url(),
  registrationUrl: z.string().url(),
  mcp: z.object({
    endpoint: z.string().url(),
    transport: z.literal('streamable-http'),
    tools: z.array(AgentRegistrationToolSchema).min(1),
  }),
  attribution: z.array(
    z.object({
      provider: z.enum(['CoinGecko', 'GeckoTerminal']),
      label: CoinGeckoAttributionSchema,
      url: z.string().url(),
    }),
  ),
});

export type AgentRegistration = z.infer<typeof AgentRegistrationSchema>;

export interface McpToolDefinition {
  readonly name: 'carapace_guard_solana' | 'carapace_build_safe_swap';
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
}

export interface OpenApiParameter {
  readonly name: string;
  readonly in: 'path' | 'query' | 'header';
  readonly required: boolean;
  readonly schema: JsonSchemaObject;
  readonly description?: string;
}

export interface OpenApiMediaType {
  readonly schema: JsonSchemaObject;
}

export interface OpenApiResponse {
  readonly description: string;
  readonly content?: Readonly<Record<string, OpenApiMediaType>>;
}

export interface OpenApiOperation {
  readonly operationId: string;
  readonly summary: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: {
    readonly required: boolean;
    readonly content: Readonly<Record<string, OpenApiMediaType>>;
  };
  readonly responses: Readonly<Record<string, OpenApiResponse>>;
}

export interface OpenApiPathItem {
  readonly get?: OpenApiOperation;
  readonly post?: OpenApiOperation;
}

export interface OpenApiDocument {
  readonly openapi: '3.1.0';
  readonly info: {
    readonly title: string;
    readonly version: string;
    readonly description: string;
    readonly license: {
      readonly name: 'MIT';
      readonly identifier: 'MIT';
    };
  };
  readonly servers: readonly {
    readonly url: string;
    readonly description: string;
  }[];
  readonly tags: readonly {
    readonly name: string;
    readonly description: string;
  }[];
  readonly paths: Readonly<Record<string, OpenApiPathItem>>;
  readonly components: {
    readonly schemas: Readonly<Record<string, JsonSchemaObject>>;
  };
}

function cloneJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  const cloned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    cloned[key] = cloneJsonValue(entry);
  }
  return cloned;
}

function applyStringCheck(
  schema: JsonSchemaObject,
  check: z.ZodStringCheck,
): void {
  switch (check.kind) {
    case 'min':
      schema.minLength = Math.max(schema.minLength ?? 0, check.value);
      return;
    case 'max':
      schema.maxLength =
        schema.maxLength !== undefined
          ? Math.min(schema.maxLength, check.value)
          : check.value;
      return;
    case 'length':
      schema.minLength = check.value;
      schema.maxLength = check.value;
      return;
    case 'regex':
      if (!schema.pattern) {
        schema.pattern = check.regex.source;
        return;
      }
      schema.allOf = [...(schema.allOf ?? []), { pattern: check.regex.source }];
      return;
    case 'url':
      schema.format = 'uri';
      return;
    case 'datetime':
      schema.format = 'date-time';
      return;
    case 'email':
      schema.format = 'email';
      return;
    case 'uuid':
      schema.format = 'uuid';
      return;
    default:
      return;
  }
}

function convertStringSchema(zodSchema: z.ZodString): JsonSchemaObject {
  const result: JsonSchemaObject = { type: 'string' };
  for (const check of zodSchema._def.checks) {
    applyStringCheck(result, check);
  }
  return result;
}

function convertNumberSchema(zodSchema: z.ZodNumber): JsonSchemaObject {
  const checks = zodSchema._def.checks;
  const isInt = checks.some((check) => check.kind === 'int');
  const result: JsonSchemaObject = { type: isInt ? 'integer' : 'number' };

  for (const check of checks) {
    if (check.kind === 'min') {
      if (check.inclusive) {
        result.minimum = check.value;
      } else {
        result.exclusiveMinimum = check.value;
      }
    } else if (check.kind === 'max') {
      if (check.inclusive) {
        result.maximum = check.value;
      } else {
        result.exclusiveMaximum = check.value;
      }
    }
  }
  return result;
}

function convertLiteralSchema(
  zodSchema: z.ZodLiteral<unknown>,
): JsonSchemaObject {
  const value = zodSchema._def.value;
  if (typeof value === 'string') {
    return { type: 'string', const: value };
  }
  if (typeof value === 'number') {
    return {
      type: Number.isInteger(value) ? 'integer' : 'number',
      const: value,
    };
  }
  if (typeof value === 'boolean') {
    return { type: 'boolean', const: value };
  }
  if (value === null) {
    return { type: 'null', const: null };
  }
  return {};
}

function convertArraySchema(
  zodSchema: z.ZodArray<z.ZodTypeAny>,
): JsonSchemaObject {
  const def = zodSchema._def;
  const result: JsonSchemaObject = {
    type: 'array',
    items: zodToJsonSchema(def.type),
  };
  if (def.minLength !== null) {
    result.minItems = def.minLength.value;
  }
  if (def.maxLength !== null) {
    result.maxItems = def.maxLength.value;
  }
  if (def.exactLength !== null) {
    result.minItems = def.exactLength.value;
    result.maxItems = def.exactLength.value;
  }
  return result;
}

function isOptionalProperty(schema: z.ZodTypeAny): boolean {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) {
    return true;
  }
  if (schema instanceof z.ZodEffects) {
    return isOptionalProperty(schema._def.schema);
  }
  if (schema instanceof z.ZodReadonly) {
    return isOptionalProperty(schema.unwrap());
  }
  return false;
}

function convertObjectSchema(
  zodSchema: z.ZodObject<z.ZodRawShape>,
): JsonSchemaObject {
  const shape = zodSchema.shape;
  const properties: Record<string, JsonSchemaObject> = {};
  const required: string[] = [];

  for (const [key, fieldSchema] of Object.entries(shape)) {
    properties[key] = zodToJsonSchema(fieldSchema);
    if (!isOptionalProperty(fieldSchema)) {
      required.push(key);
    }
  }

  const result: JsonSchemaObject = {
    type: 'object',
    properties,
    additionalProperties: zodSchema._def.unknownKeys === 'passthrough',
  };
  if (required.length > 0) {
    result.required = required;
  }
  return result;
}

function convertNullableSchema(
  zodSchema: z.ZodNullable<z.ZodTypeAny>,
): JsonSchemaObject {
  const inner = zodToJsonSchema(zodSchema.unwrap());
  if (inner.anyOf && Object.keys(inner).length === 1) {
    const hasNullBranch = inner.anyOf.some((branch) => branch.type === 'null');
    return hasNullBranch
      ? inner
      : { anyOf: [...inner.anyOf, { type: 'null' }] };
  }
  return { anyOf: [inner, { type: 'null' }] };
}

function convertDefaultSchema(
  zodSchema: z.ZodDefault<z.ZodTypeAny>,
): JsonSchemaObject {
  const inner = zodToJsonSchema(zodSchema._def.innerType);
  const defaultValue = zodSchema._def.defaultValue();
  if (defaultValue === undefined) {
    return inner;
  }
  return {
    ...inner,
    default: cloneJsonValue(defaultValue),
  };
}

function convertNativeEnumSchema(
  zodSchema: z.ZodNativeEnum<z.EnumLike>,
): JsonSchemaObject {
  const enumObj = zodSchema._def.values;
  const values: JsonSchemaPrimitive[] = [];
  for (const [key, value] of Object.entries(enumObj)) {
    if (
      typeof enumObj[value as string] !== 'number' ||
      Number.isNaN(Number(key))
    ) {
      if (typeof value === 'string' || typeof value === 'number') {
        values.push(value);
      }
    }
  }
  return { enum: values };
}

function convertPrimitiveOrCompositeSchema(
  schema: z.ZodTypeAny,
): JsonSchemaObject | null {
  if (schema instanceof z.ZodString) {
    return convertStringSchema(schema);
  }
  if (schema instanceof z.ZodNumber) {
    return convertNumberSchema(schema);
  }
  if (schema instanceof z.ZodBoolean) {
    return { type: 'boolean' };
  }
  if (schema instanceof z.ZodNull) {
    return { type: 'null' };
  }
  if (schema instanceof z.ZodLiteral) {
    return convertLiteralSchema(schema);
  }
  if (schema instanceof z.ZodEnum) {
    return { type: 'string', enum: [...schema._def.values] };
  }
  if (schema instanceof z.ZodNativeEnum) {
    return convertNativeEnumSchema(schema);
  }
  if (schema instanceof z.ZodArray) {
    return convertArraySchema(schema);
  }
  if (schema instanceof z.ZodObject) {
    return convertObjectSchema(schema);
  }
  if (schema instanceof z.ZodRecord) {
    return {
      type: 'object',
      additionalProperties: zodToJsonSchema(schema._def.valueType),
    };
  }
  if (schema instanceof z.ZodUnion) {
    const options = schema._def.options as readonly z.ZodTypeAny[];
    return {
      anyOf: options.map((option) => zodToJsonSchema(option)),
    };
  }
  if (schema instanceof z.ZodDiscriminatedUnion) {
    const options = schema._def.options as readonly z.ZodTypeAny[];
    return {
      anyOf: options.map((option) => zodToJsonSchema(option)),
    };
  }
  return null;
}

function convertZodCore(schema: z.ZodTypeAny): JsonSchemaObject {
  const direct = convertPrimitiveOrCompositeSchema(schema);
  if (direct !== null) {
    return direct;
  }
  if (schema instanceof z.ZodNullable) {
    return convertNullableSchema(schema);
  }
  if (schema instanceof z.ZodOptional) {
    return zodToJsonSchema(schema.unwrap());
  }
  if (schema instanceof z.ZodDefault) {
    return convertDefaultSchema(schema);
  }
  if (schema instanceof z.ZodEffects) {
    return zodToJsonSchema(schema._def.schema);
  }
  if (schema instanceof z.ZodReadonly) {
    return zodToJsonSchema(schema.unwrap());
  }
  if (schema instanceof z.ZodBranded) {
    return zodToJsonSchema(schema.unwrap());
  }
  if (schema instanceof z.ZodCatch) {
    return zodToJsonSchema(schema._def.innerType);
  }
  return {};
}

export function zodToJsonSchema(schema: z.ZodTypeAny): JsonSchemaObject {
  const converted = convertZodCore(schema);
  const description = schema.description;
  if (
    typeof description === 'string' &&
    description.length > 0 &&
    converted.description !== description
  ) {
    return { ...converted, description };
  }
  return converted;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : 'http://localhost:3001';
}

export function getMcpToolDefinitions(): readonly McpToolDefinition[] {
  return [
    {
      name: 'carapace_guard_solana',
      description: `Pre-sign security firewall for Solana SPL, Token-2022, and xStocks tokens. Runs deterministic RPC inspection, CoinGecko/GeckoTerminal pool telemetry, Jupiter Swap V2 read-only round-trip exit simulation, and Pyth Hermes v2 equity peg checks. Optional inputMint defaults to USDC (${USDC_MINT}, 6 decimals) when omitted; pass WSOL (${WSOL_MINT}, 9 decimals) explicitly when quoting or paying in SOL so amountAtomic is not read as USDC base units. Responses echo telemetry.jupiterSimulation.{inputMint, inputMintSymbol, inputMintDecimals, inputMintDefaulted}. Returns an HTTP 200 domain verdict (EXECUTE, CAUTION, WAIT_STALE_NAV, BLOCK_RISK, NO_POOL) and SHA-256 auditHash, with zero-LLM short-circuiting on hard blocks or explain=false. Transient critical upstream timeouts (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED (retryable: true, Retry-After) instead of a cached BLOCK_RISK (confirmed on-chain BLOCK_RISK/NO_POOL still take precedence; EQUITY_REFERENCE_UNAVAILABLE and COINGECKO_DEGRADED alone still return HTTP 200 CAUTION).`,
      inputSchema: zodToJsonSchema(SolanaGuardRequestSchema),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    {
      name: 'carapace_build_safe_swap',
      description: `Non-custodial Safe-Route unsigned Solana v0 transaction builder wrapping Jupiter Swap V2 /build and optional Solana Memo v2 audit receipt anchoring. Requires inputMint explicitly (no default; returns InvalidParams / HTTP 400 if omitted) — pass USDC (${USDC_MINT}, 6 decimals) or WSOL (${WSOL_MINT}, 9 decimals) matching amountAtomic base units. Responses echo inputMint, inputMintSymbol, inputMintDecimals, and preflight checks both SOL rent/fees (hasSufficientSol) and taker input token balance (walletInputBalanceAtomic, requiredInputAmountAtomic, hasSufficientInputBalance). Unsigned transactions reserve byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse) inside Solana's 1232-byte v0 limit and expire after ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s (Solana blockhash lifetime; check expiresAt, validForSeconds, lastValidBlockHeight, and signingGuidance) — obtain human approval first and rebuild immediately before wallet signing. When simulating unsignedTransactionBase64 via Phantom MCP simulate, omit the url parameter (Carapace is a stateless API/MCP builder; passing an unreviewed origin URL can trigger RELIABLE_SIMULATION_NOT_POSSIBLE). Enforces the deterministic policy gate (HTTP 422 POLICY_GATE_BLOCKED on confirmed BLOCK_RISK/NO_POOL or unacknowledged CAUTION/WAIT_STALE_NAV for swap_with_memo; memo_only allowed on any verdict). Transient critical upstream timeouts (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED (retryable: true, Retry-After) instead of 422 POLICY_GATE_BLOCKED. Never holds keys, never signs, and never sets integrator payer.`,
      inputSchema: zodToJsonSchema(SafeRouteBuildRequestSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
  ];
}

function buildGuardGetParameters(): readonly OpenApiParameter[] {
  const requestSchema = zodToJsonSchema(SolanaGuardRequestSchema);
  const props = requestSchema.properties ?? {};
  const mintSchema = props.mint ?? zodToJsonSchema(SolanaMintSchema);

  const parameters: OpenApiParameter[] = [
    {
      name: 'mint',
      in: 'path',
      required: true,
      schema: mintSchema,
      description: 'Target Solana SPL or Token-2022 base58 mint address.',
    },
  ];

  const queryKeys = [
    'inputMint',
    'amountAtomic',
    'maxSlippageBps',
    'mode',
    'explain',
  ] as const;

  for (const key of queryKeys) {
    const paramSchema = props[key];
    if (paramSchema) {
      parameters.push({
        name: key,
        in: 'query',
        required: false,
        schema: paramSchema,
        ...(paramSchema.description
          ? { description: paramSchema.description }
          : {}),
      });
    }
  }

  return parameters;
}

function buildComponentSchemas(): Record<string, JsonSchemaObject> {
  return {
    GuardVerdict: zodToJsonSchema(GuardVerdictSchema),
    DataMode: zodToJsonSchema(DataModeSchema),
    FlagSeverity: zodToJsonSchema(FlagSeveritySchema),
    FlagCategory: zodToJsonSchema(FlagCategorySchema),
    ReasonCode: zodToJsonSchema(ReasonCodeSchema),
    RiskFlag: zodToJsonSchema(RiskFlagSchema),
    CitationLink: zodToJsonSchema(CitationLinkSchema),
    SolanaMint: zodToJsonSchema(SolanaMintSchema),
    AtomicAmount: zodToJsonSchema(AtomicAmountSchema),
    NonNegativeAtomicAmount: zodToJsonSchema(NonNegativeAtomicAmountSchema),
    Token2022ExtensionSummary: zodToJsonSchema(Token2022ExtensionSummarySchema),
    CoinGeckoAttribution: zodToJsonSchema(CoinGeckoAttributionSchema),
    SolanaGuardRequest: zodToJsonSchema(SolanaGuardRequestSchema),
    SolanaGuardResponse: zodToJsonSchema(SolanaGuardResponseSchema),
    PresetItem: zodToJsonSchema(PresetItemSchema),
    PresetsResponse: zodToJsonSchema(PresetsResponseSchema),
    SafeRouteTier: zodToJsonSchema(SafeRouteTierSchema),
    SafeRouteBuildRequest: zodToJsonSchema(SafeRouteBuildRequestSchema),
    SafeRouteBuildResponse: zodToJsonSchema(SafeRouteBuildResponseSchema),
    SafeRoutePreflight: zodToJsonSchema(SafeRoutePreflightSchema),
    SafeRouteBroadcastRequest: zodToJsonSchema(SafeRouteBroadcastRequestSchema),
    SafeRouteBroadcastResponse: zodToJsonSchema(
      SafeRouteBroadcastResponseSchema,
    ),
    RpcBroadcastRejected: zodToJsonSchema(RpcBroadcastRejectedSchema),
    SafeRouteFeeConfig: zodToJsonSchema(SafeRouteFeeConfigSchema),
    ReplayCategory: zodToJsonSchema(ReplayCategorySchema),
    ReplayManifestEntry: zodToJsonSchema(ReplayManifestEntrySchema),
    ReplayManifest: zodToJsonSchema(ReplayManifestSchema),
    ApiErrorResponse: zodToJsonSchema(ApiErrorResponseSchema),
    PolicyGateBlockedError: zodToJsonSchema(PolicyGateBlockedErrorSchema),
    GuardUpstreamDegradedError: zodToJsonSchema(
      GuardUpstreamDegradedErrorSchema,
    ),
    McpJsonRpcRequest: zodToJsonSchema(McpJsonRpcRequestSchema),
    AgentRegistration: zodToJsonSchema(AgentRegistrationSchema),
  };
}

function textDocumentGetOperation(
  operationId: string,
  summary: string,
  description: string,
  contentType: 'text/markdown' | 'application/json',
  schema: JsonSchemaObject,
): OpenApiOperation {
  return {
    operationId,
    summary,
    description,
    tags: ['Discovery'],
    responses: {
      '200': {
        description: summary,
        content: {
          [contentType]: { schema },
        },
      },
    },
  };
}

export function buildOpenApiDocument(baseUrl: string): OpenApiDocument {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const jsonErrorRef: JsonSchemaObject = {
    $ref: '#/components/schemas/ApiErrorResponse',
  };
  const upstreamDegradedResponse: OpenApiResponse = {
    description:
      'Transient critical upstream telemetry degraded or timed out (SOLANA_RPC_DEGRADED or JUPITER_QUOTE_TIMEOUT); uncached and retryable.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/GuardUpstreamDegradedError' },
      },
    },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'Carapace Pre-Sign Security Firewall API',
      version: '0.1.0',
      description:
        'Non-custodial Solana pre-sign security firewall, bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route + Memo v2 receipt builder. Single-sourced from @carapace/schemas.',
      license: {
        name: 'MIT',
        identifier: 'MIT',
      },
    },
    servers: [
      {
        url: normalizedBaseUrl,
        description: 'Carapace API origin',
      },
    ],
    tags: [
      {
        name: 'Guard',
        description: 'Deterministic Solana pre-sign firewall and presets',
      },
      {
        name: 'Swap',
        description: 'Unsigned Safe-Route v0 swap and Memo v2 builder',
      },
      {
        name: 'Discovery',
        description: 'Machine-readable discovery surfaces',
      },
      { name: 'MCP', description: 'Model Context Protocol transport' },
    ],
    paths: {
      '/api/v1/assets': {
        get: {
          operationId: 'listAssets',
          summary: 'List curated Solana mints and search aliases',
          tags: ['Guard'],
          description:
            'Match an asset by name and confirm its exact mint. Inclusion does not indicate trade safety.',
          responses: {
            '200': {
              description: 'Solana assets',
              content: {
                'application/json': {
                  schema: zodToJsonSchema(AssetCatalogSchema),
                },
              },
            },
          },
        },
      },
      '/api/v1/presets': {
        get: {
          operationId: 'getPresets',
          summary: 'List curated Solana preset tokens',
          description:
            'Returns curated Safe, Trap, xStock, and No-Pool Solana preset tokens for live or recorded replay inspection.',
          tags: ['Guard'],
          parameters: [
            {
              name: 'mode',
              in: 'query',
              required: false,
              schema: zodToJsonSchema(SolanaGuardRequestSchema.shape.mode),
              description: 'Telemetry source mode for preset prices.',
            },
          ],
          responses: {
            '200': {
              description:
                'Curated Solana presets with CoinGecko/GeckoTerminal attribution',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/PresetsResponse' },
                },
              },
            },
          },
        },
      },
      '/api/v1/guard/solana': {
        post: {
          operationId: 'guardSolanaPost',
          summary: 'Evaluate Solana pre-sign security firewall',
          description: `Evaluates SPL/Token-2022 state, CoinGecko/GeckoTerminal pool telemetry, Jupiter Swap V2 round-trip exit simulation, and Pyth Hermes v2 xStocks peg checks. Optional inputMint defaults to USDC (${USDC_MINT}, 6 decimals); pass WSOL (${WSOL_MINT}, 9 decimals) when quoting or paying in SOL. Responses echo telemetry.jupiterSimulation.{inputMint, inputMintSymbol, inputMintDecimals, inputMintDefaulted}. Returns HTTP 200 for all 5 GuardVerdict states. Transient critical upstream timeouts (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED instead of a cached BLOCK_RISK (confirmed on-chain BLOCK_RISK/NO_POOL still take precedence; EQUITY_REFERENCE_UNAVAILABLE and COINGECKO_DEGRADED alone still return HTTP 200 CAUTION).`,
          tags: ['Guard'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SolanaGuardRequest' },
              },
            },
          },
          responses: {
            '200': {
              description:
                'Deterministic pre-sign firewall verdict and evidence',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/SolanaGuardResponse' },
                },
              },
            },
            '400': {
              description: 'Invalid request payload',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '429': {
              description: 'Rate limit exceeded',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '503': upstreamDegradedResponse,
          },
        },
      },
      '/api/v1/guard/solana/{mint}': {
        get: {
          operationId: 'guardSolanaGet',
          summary: 'Evaluate Solana pre-sign security firewall by mint',
          description:
            'GET convenience endpoint mirroring POST /api/v1/guard/solana for cacheable mint lookups. Transient critical upstream timeouts (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT) return uncached HTTP 503 GUARD_UPSTREAM_DEGRADED with Cache-Control: no-store and Retry-After.',
          tags: ['Guard'],
          parameters: buildGuardGetParameters(),
          responses: {
            '200': {
              description:
                'Deterministic pre-sign firewall verdict and evidence',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/SolanaGuardResponse' },
                },
              },
            },
            '400': {
              description: 'Invalid mint or query parameters',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '429': {
              description: 'Rate limit exceeded',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '503': upstreamDegradedResponse,
          },
        },
      },
      '/api/v1/swap/build': {
        post: {
          operationId: 'buildSafeRouteSwap',
          summary: 'Build unsigned Safe-Route v0 swap and/or Memo v2 receipt',
          description: `Constructs an unsigned Solana VersionedTransaction (v0) via Jupiter Swap V2 /build with optional Memo v2 audit receipt. Requires inputMint explicitly (HTTP 400 INVALID_REQUEST when omitted) — pass USDC (${USDC_MINT}, 6 decimals) or WSOL (${WSOL_MINT}, 9 decimals) matching amountAtomic base units. Responses echo inputMint, inputMintSymbol, inputMintDecimals, and preflight validates both SOL rent/fees (hasSufficientSol) and taker SPL/SOL input token balance (walletInputBalanceAtomic, requiredInputAmountAtomic, hasSufficientInputBalance). Unsigned transactions reserve byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse) inside Solana's 1232-byte v0 limit and expire after ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s (Solana blockhash lifetime; check expiresAt, validForSeconds, lastValidBlockHeight, and signingGuidance) — obtain approval first and rebuild immediately before signing. When simulating unsignedTransactionBase64 via Phantom MCP simulate, omit the url parameter (Carapace is a stateless API/MCP builder; passing an unreviewed origin URL can trigger RELIABLE_SIMULATION_NOT_POSSIBLE). Returns HTTP 422 POLICY_GATE_BLOCKED for swap_with_memo when verdict is confirmed BLOCK_RISK/NO_POOL or unacknowledged CAUTION/WAIT_STALE_NAV; memo_only is allowed on any verdict. Transient critical upstream timeouts (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED (retryable: true, Retry-After) instead of HTTP 422 POLICY_GATE_BLOCKED.`,
          tags: ['Swap'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SafeRouteBuildRequest' },
              },
            },
          },
          responses: {
            '200': {
              description:
                'Unsigned v0 transaction payload ready for user wallet signing',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/SafeRouteBuildResponse',
                  },
                },
              },
            },
            '400': {
              description: 'Invalid swap build request',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '422': {
              description: 'Blocked by deterministic pre-sign policy gate',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/PolicyGateBlockedError',
                  },
                },
              },
            },
            '429': {
              description: 'Rate limit exceeded',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '503': upstreamDegradedResponse,
          },
        },
      },
      '/api/v1/swap/broadcast': {
        post: {
          operationId: 'broadcastSafeRouteSwap',
          summary:
            'Broadcast a wallet-signed Safe-Route or Memo v2 transaction',
          description:
            'Relays a user-signed Solana transaction to JSON-RPC sendTransaction using the server-side RPC endpoint. The browser never calls the RPC host, and the response never includes the RPC URL. Carapace does not sign or custody keys.',
          tags: ['Swap'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/SafeRouteBroadcastRequest',
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Transaction accepted by the Solana cluster',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/SafeRouteBroadcastResponse',
                  },
                },
              },
            },
            '400': {
              description: 'Invalid signed transaction payload',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '429': {
              description: 'Rate limit exceeded',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '502': {
              description:
                'Upstream Solana RPC rejected the transaction. code stays RPC_BROADCAST_REJECTED. reason is set for known Jupiter/Solana simulation errors (TOKEN_ACCOUNT_NOT_INITIALIZED, SLIPPAGE_TOLERANCE_EXCEEDED, INSUFFICIENT_FUNDS, INSUFFICIENT_SOL_FOR_RENT). message is human-readable when reason is set; detail is the sanitized RPC text and never includes the RPC URL.',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/RpcBroadcastRejected',
                  },
                },
              },
            },
          },
        },
      },
      '/llms.txt': {
        get: textDocumentGetOperation(
          'getLlmsTxt',
          'LLM-readable service directory',
          'Returns concise Markdown describing endpoints, GuardVerdict states, zero-custody unsigned swap model, and MCP tools.',
          'text/markdown',
          { type: 'string' },
        ),
      },
      '/openapi.json': {
        get: textDocumentGetOperation(
          'getOpenApiSpec',
          'OpenAPI 3.1.0 JSON specification',
          'Returns the OpenAPI 3.1.0 document generated directly from @carapace/schemas.',
          'application/json',
          { type: 'object', additionalProperties: true },
        ),
      },
      '/SKILL.md': {
        get: textDocumentGetOperation(
          'getSkillMd',
          'Agent skill guide (SKILL.md)',
          'Returns machine-readable workflow instructions for pre-sign checks, explain short-circuiting, replay mode, and POLICY_GATE_BLOCKED handling.',
          'text/markdown',
          { type: 'string' },
        ),
      },
      '/.well-known/agent-registration.json': {
        get: textDocumentGetOperation(
          'getAgentRegistration',
          'Agent service registration manifest',
          'Returns machine-readable agent registration metadata, discovery URLs, MCP endpoint, tool definitions, MIT license, and zero-custody posture.',
          'application/json',
          { $ref: '#/components/schemas/AgentRegistration' },
        ),
      },
      '/mcp': {
        post: {
          operationId: 'invokeMcp',
          summary: 'MCP Streamable HTTP endpoint',
          description:
            'Handles Model Context Protocol JSON-RPC requests exposing carapace_guard_solana and carapace_build_safe_swap.',
          tags: ['MCP'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/McpJsonRpcRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'MCP JSON-RPC response payload',
              content: {
                'application/json': {
                  schema: { type: 'object', additionalProperties: true },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: buildComponentSchemas(),
    },
  };
}

export function buildLlmsTxt(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  const tools = getMcpToolDefinitions();
  const verdicts = GuardVerdictSchema.options;

  return [
    '# Carapace',
    '',
    '> Non-custodial Solana pre-sign security firewall, bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route builder (v0.1, MIT Open Core).',
    '',
    `Base URL: ${base}`,
    '',
    '## HTTP Endpoints',
    '',
    `- \`GET ${base}/api/v1/assets\` — Curated Solana mints and search aliases`,
    `- \`GET ${base}/api/v1/presets\` — Curated Solana Safe, Trap, xStock, and No-Pool presets`,
    `- \`POST ${base}/api/v1/guard/solana\` — Evaluate Solana pre-sign firewall (HTTP 200 for domain verdicts; retryable HTTP 503 \`GUARD_UPSTREAM_DEGRADED\` on uncached critical upstream timeout)`,
    `- \`GET ${base}/api/v1/guard/solana/{mint}\` — GET lookup mirror for Solana pre-sign firewall`,
    `- \`POST ${base}/api/v1/swap/build\` — Build unsigned Solana v0 Safe-Route swap and/or Memo v2 audit receipt`,
    `- \`POST ${base}/api/v1/swap/broadcast\` — Relay a wallet-signed transaction through the server-side Solana RPC`,
    `- \`GET ${base}/llms.txt\` — LLM-readable service directory`,
    `- \`GET ${base}/openapi.json\` — OpenAPI 3.1.0 JSON specification`,
    `- \`GET ${base}/SKILL.md\` — Machine-readable agent skill workflow guide`,
    `- \`GET ${base}/.well-known/agent-registration.json\` — Agent service registration metadata`,
    `- \`POST ${base}/mcp\` — MCP Streamable HTTP endpoint`,
    '',
    '## GuardVerdict States (HTTP 200) & Transient Failures (HTTP 503)',
    '',
    `- \`${verdicts[0]}\`: All deterministic RPC, liquidity, round-trip exit, and xStock peg checks passed.`,
    `- \`${verdicts[1]}\`: Medium warning flags (young pool, elevated concentration, moderate slippage, \`COINGECKO_DEGRADED\`, or \`EQUITY_REFERENCE_UNAVAILABLE\`); requires \`acknowledgeCaution: true\` before \`swap_with_memo\`.`,
    `- \`${verdicts[2]}\`: Tokenized equity (xStock) with stale/off-hours Pyth reference (\`EQUITY_REFERENCE_STALE\`) or peg dislocation; short-circuits LLM ($0.00) and requires \`acknowledgeCaution: true\` before \`swap_with_memo\`.`,
    `- \`${verdicts[3]}\`: Critical deterministic risk (honeypot \`NO_EXIT_ROUTE\`, active Token-2022 \`permanentDelegate\`/\`transferHook\`/\`nonTransferable\`, \`TOKEN2022_MINT_PAUSED\`, excessive transfer fee, wash-pool trap). Pinned issuer authorities on a gt-verified listed mint downgrade to \`REGULATED_RWA_AUTHORITY\` (INFO) instead. Short-circuits LLM ($0.00) and blocks swaps with HTTP 422 \`POLICY_GATE_BLOCKED\`.`,
    `- \`${verdicts[4]}\`: Mint lacks active DEX pools and Jupiter routes; short-circuits LLM ($0.00) and blocks swaps with HTTP 422 \`POLICY_GATE_BLOCKED\`.`,
    '- HTTP 503 `GUARD_UPSTREAM_DEGRADED` (`retryable: true`, `Retry-After`, `Cache-Control: no-store`): Critical upstream telemetry timed out or degraded (`SOLANA_RPC_DEGRADED` or `JUPITER_QUOTE_TIMEOUT`) without a confirmed on-chain `BLOCK_RISK`/`NO_POOL`. Never cached — retry after `retryAfterSeconds` instead of treating the token as risky.',
    '',
    '## Zero-Custody Swap & Memo v2 Model',
    '',
    '- Carapace never holds private keys, never signs transactions, and never acts as gas or ATA rent `payer`.',
    `- On read-only guard requests (\`POST/GET /api/v1/guard/solana\`), optional \`inputMint\` defaults to USDC (\`${USDC_MINT}\`, 6 decimals); pass WSOL (\`${WSOL_MINT}\`, 9 decimals) explicitly when quoting in SOL so \`amountAtomic\` is not interpreted as USDC base units. Guard responses echo \`inputMint\`, \`inputMintSymbol\`, \`inputMintDecimals\`, and \`inputMintDefaulted\`.`,
    '- `POST /api/v1/swap/build` **requires `inputMint` explicitly** (HTTP 400 `INVALID_REQUEST` when omitted — pass USDC or WSOL matching `amountAtomic`), returns an unsigned Solana v0 transaction (`unsignedTransactionBase64`) built via Jupiter Swap V2 `/build` (`0 bps` Hackathon Mode fee), reserves byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse) inside the 1232-byte v0 limit, and checks both SOL rent/fees (`preflight.hasSufficientSol`) and taker SPL/SOL input balance (`preflight.walletInputBalanceAtomic`, `preflight.requiredInputAmountAtomic`, `preflight.hasSufficientInputBalance`).',
    '- When simulating `unsignedTransactionBase64` with Phantom MCP `simulate`, omit the `url` parameter (Carapace is a stateless API/MCP builder; passing an unreviewed origin URL can trigger `RELIABLE_SIMULATION_NOT_POSSIBLE`).',
    `- Unsigned transactions expire after ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s (Solana blockhash lifetime; check \`expiresAt\`, \`validForSeconds\`, \`lastValidBlockHeight\`, and \`signingGuidance\`). Wait for user approval first, then rebuild immediately before wallet signing and broadcast.`,
    `- Optional Solana Memo v2 instruction (\`${MEMO_PROGRAM_ID}\`) anchors \`carapace:v1|{verdict}|{auditHash16}|{slot}\`. \`mode: "memo_only"\` is allowed on every verdict, including \`BLOCK_RISK\` and \`NO_POOL\`.`,
    '- `POST /api/v1/swap/broadcast` submits the wallet-signed transaction with JSON-RPC `sendTransaction`. The RPC URL stays on the server and is never returned to the client.',
    '',
    '## Zero-LLM Short-Circuit & Quarantine',
    '',
    '- `BLOCK_RISK`, `NO_POOL`, `WAIT_STALE_NAV`, and `explain: false` bypass the LLM completely (`$0.00` cost, `model: null`).',
    '- When `explain: true` runs on `EXECUTE` or `CAUTION`, unvetted metadata (`gtVerified !== true`) is quarantined prior to prompt construction and every narrative digit requires a validated citation anchor.',
    '',
    '## MCP Tools',
    '',
    ...tools.map((tool) => `- \`${tool.name}\`: ${tool.description}`),
    '',
    '## Data Attribution',
    '',
    `- Data provided by CoinGecko: ${COINGECKO_ATTRIBUTION_URL}`,
    `- On-chain data provided by GeckoTerminal: ${GECKOTERMINAL_ATTRIBUTION_URL}`,
    '',
  ].join('\n');
}

export function buildSkillMd(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  const tools = getMcpToolDefinitions();

  return [
    '---',
    'name: carapace-solana-guard',
    'version: 0.1.0',
    'license: MIT',
    'description: Non-custodial Solana pre-sign security firewall, citation middleware, and unsigned Jupiter Swap V2 Safe-Route builder.',
    '---',
    '',
    '# Carapace Solana Pre-Sign Guard Skill',
    '',
    `Service Origin: \`${base}\``,
    `Discovery: [OpenAPI 3.1.0](${base}/openapi.json) | [llms.txt](${base}/llms.txt) | [Agent Registration](${base}/.well-known/agent-registration.json)`,
    '',
    '## 1. Pre-Sign Firewall Workflow',
    '',
    `Use GET ${base}/api/v1/assets to look up known mints. Confirm the exact mint with the user. Never authorize a trade from recorded data.`,
    `1. **Inspect before signing**: Call \`POST ${base}/api/v1/guard/solana\` (or \`GET ${base}/api/v1/guard/solana/{mint}\` or MCP tool \`${tools[0]?.name ?? 'carapace_guard_solana'}\`) with target \`mint\`, \`inputMint\` (optional; defaults to USDC \`${USDC_MINT}\`, 6 decimals — pass WSOL \`${WSOL_MINT}\`, 9 decimals explicitly when quoting or paying in SOL so lamport amounts are not read as USDC base units), \`amountAtomic\` (BigInt integer string in \`inputMint\` base units, default \`"100000000"\`), \`maxSlippageBps\` (\`1\`-\`1000\`, default \`150\`), \`mode\` (\`"live"\` | \`"replay"\`), and \`explain\` (default \`false\`).`,
    '2. **Read the HTTP 200 GuardVerdict**: Inspect `verdict` (`EXECUTE`, `CAUTION`, `WAIT_STALE_NAV`, `BLOCK_RISK`, `NO_POOL`), `riskScore` (`0`-`100`), `SCREAMING_SNAKE_CASE` `reasonCodes`, cited `flags[]`, deterministic `telemetry` (including `telemetry.jupiterSimulation.inputMint`, `inputMintSymbol`, `inputMintDecimals`, and `inputMintDefaulted` to confirm which payment asset and decimals were simulated), and SHA-256 `auditHash`. If `SOLANA_RPC_DEGRADED` or `JUPITER_QUOTE_TIMEOUT` occurs without a confirmed on-chain `BLOCK_RISK`/`NO_POOL`, Carapace does **not** cache the result and returns **HTTP 503 `GUARD_UPSTREAM_DEGRADED`** (`retryable: true`, `retryAfterSeconds`, `Retry-After`) — retry after `retryAfterSeconds` instead of treating the token as risky. (`EQUITY_REFERENCE_UNAVAILABLE` and `COINGECKO_DEGRADED` alone still return HTTP 200 `CAUTION`.)',
    `3. **Build unsigned transaction (optional, ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s lifetime)**: Obtain explicit user approval **before** calling \`POST ${base}/api/v1/swap/build\` (or MCP tool \`${tools[1]?.name ?? 'carapace_build_safe_swap'}\`) with \`mint\`, **required \`inputMint\`** (no default; HTTP 400 \`INVALID_REQUEST\` if omitted — pass USDC \`${USDC_MINT}\`, 6 decimals or WSOL \`${WSOL_MINT}\`, 9 decimals matching \`amountAtomic\`), \`amountAtomic\`, and \`takerPublicKey\`, because unsigned Solana transactions expire after **~${SAFE_ROUTE_TX_VALID_FOR_SECONDS} seconds** (Solana blockhash lifetime; check \`expiresAt\`, \`validForSeconds\`, \`lastValidBlockHeight\`, and \`signingGuidance\`). Rebuild immediately before wallet signing if approval took longer. Before presenting \`unsignedTransactionBase64\` for signing, verify both \`preflight.hasSufficientSol !== false\` and \`preflight.hasSufficientInputBalance !== false\` (checking \`preflight.walletInputBalanceAtomic\` vs. \`preflight.requiredInputAmountAtomic\`), plus echoed \`inputMint\`, \`inputMintSymbol\`, and \`inputMintDecimals\`. Unsigned swaps reserve byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse). When previewing \`unsignedTransactionBase64\` via Phantom MCP \`simulate\`, **omit \`url\`** (passing an unreviewed origin URL can trigger \`RELIABLE_SIMULATION_NOT_POSSIBLE\`). Present \`unsignedTransactionBase64\` to the user wallet for client-side signing. Carapace holds zero custody and never sets an integrator \`payer\`. After the wallet signs, relay the signed bytes with \`POST ${base}/api/v1/swap/broadcast\`. A rejected relay is HTTP 502 \`RPC_BROADCAST_REJECTED\`. Known Jupiter/Solana simulation failures also set \`reason\` to \`TOKEN_ACCOUNT_NOT_INITIALIZED\`, \`SLIPPAGE_TOLERANCE_EXCEEDED\`, \`INSUFFICIENT_FUNDS\`, or \`INSUFFICIENT_SOL_FOR_RENT\`, with a short \`message\` and a sanitized \`detail\`. The RPC URL is never returned.`,
    '',
    '## 2. `explain` Flag & Zero-LLM Short-Circuit',
    '',
    '- `explain: false` (default): Skips LLM synthesis completely (`narrative.status: "SHORT_CIRCUITED"`, `model: null`, `$0.00` LLM cost).',
    '- Hard-gate verdicts (`BLOCK_RISK`, `NO_POOL`, `WAIT_STALE_NAV`): Always short-circuit at `$0.00` LLM cost even when `explain: true`.',
    '- `explain: true` on `EXECUTE` or `CAUTION`: Invokes bounded citation synthesis after stripping unvetted metadata (`gtVerified !== true`, `metadataQuarantined: true`) and enforces zero uncited digits.',
    '',
    '## 3. Live Mode vs. Recorded Replay Mode',
    '',
    '- `mode: "live"` (default): Queries live Solana JSON-RPC (`getAccountInfo`, `getTokenLargestAccounts`, `getTokenSupply`), CoinGecko/GeckoTerminal (cascading Analyst -> Demo -> keyless GeckoTerminal), Jupiter Swap V2 `/order`, and Pyth Hermes v2 (for xStocks). Returns `dataMode: "LIVE_ANALYST"` or `"LIVE_DEMO"` with `recordedAt: null`.',
    '- `mode: "replay"`: Evaluates SHA-256 verified raw snapshots in `fixtures/replay/*.json` through the exact same `BigInt` math and deterministic policy rules with zero outbound network calls. Returns `dataMode: "RECORDED_REPLAY"` and a non-null `recordedAt` timestamp. Never represent `RECORDED_REPLAY` output as live market data.',
    '',
    '## 4. Safe-Route Policy Gate & HTTP 422 `POLICY_GATE_BLOCKED`',
    '',
    `\`POST ${base}/api/v1/swap/build\` re-checks the deterministic guard verdict before returning any swap transaction:`,
    '',
    '- **`mode: "swap_with_memo"` (default)**:',
    '  - `EXECUTE`: Returns HTTP 200 with an unsigned Jupiter Swap V2 `/build` v0 transaction and optional Solana Memo v2 receipt (`carapace:v1|{verdict}|{auditHash16}|{slot}`).',
    '  - `CAUTION` or `WAIT_STALE_NAV`: Returns **HTTP 422 `POLICY_GATE_BLOCKED`** unless `acknowledgeCaution: true` is explicitly passed.',
    '  - `BLOCK_RISK` or `NO_POOL`: Always returns **HTTP 422 `POLICY_GATE_BLOCKED`**, even when `acknowledgeCaution: true`.',
    '  - Critical upstream degradation (`SOLANA_RPC_DEGRADED` or `JUPITER_QUOTE_TIMEOUT`) without confirmed `BLOCK_RISK`/`NO_POOL`: Returns uncached **HTTP 503 `GUARD_UPSTREAM_DEGRADED`** (`retryable: true`, `Retry-After`) so callers retry cleanly.',
    `- **\`mode: "memo_only"\`**: Allowed on **any** verdict (including \`BLOCK_RISK\` and \`NO_POOL\`) so agents and operators can anchor an immutable unsigned Memo v2 (\`${MEMO_PROGRAM_ID}\`) audit proof on Solana without executing a swap.`,
    '',
    '## 5. Attribution & Licensing',
    '',
    `- Data provided by CoinGecko (${COINGECKO_ATTRIBUTION_URL})`,
    `- On-chain data provided by GeckoTerminal (${GECKOTERMINAL_ATTRIBUTION_URL})`,
    '- Open-core MIT license; zero custody; Hackathon Mode Safe-Route fee `0 bps`.',
    '',
  ].join('\n');
}

export function buildAgentRegistration(baseUrl: string): AgentRegistration {
  const base = normalizeBaseUrl(baseUrl);
  const tools = getMcpToolDefinitions();

  const registration: AgentRegistration = {
    schemaVersion: '1.0.0',
    name: 'Carapace',
    version: '0.1.0',
    description:
      'Non-custodial Solana pre-sign security firewall, bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route + Memo v2 builder.',
    chain: 'solana',
    license: 'MIT',
    openCore: true,
    custodyPosture: 'ZERO_CUSTODY',
    nonCustodial: true,
    activeModules: ['solana-guard'],
    supportedVerdicts: [...GuardVerdictSchema.options],
    baseUrl: base,
    openApiUrl: `${base}/openapi.json`,
    llmsTxtUrl: `${base}/llms.txt`,
    skillMdUrl: `${base}/SKILL.md`,
    registrationUrl: `${base}/.well-known/agent-registration.json`,
    mcp: {
      endpoint: `${base}/mcp`,
      transport: 'streamable-http',
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown>,
        annotations: tool.annotations,
      })),
    },
    attribution: [
      {
        provider: 'CoinGecko',
        label: 'Data provided by CoinGecko',
        url: COINGECKO_ATTRIBUTION_URL,
      },
      {
        provider: 'GeckoTerminal',
        label: 'On-chain data provided by GeckoTerminal',
        url: GECKOTERMINAL_ATTRIBUTION_URL,
      },
    ],
  };

  return AgentRegistrationSchema.parse(registration);
}

export function buildSecurityTxt(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  return [
    'Contact: https://github.com/nicky-ru/carapace/security/advisories',
    'Contact: https://github.com/nicky-ru/carapace/issues',
    `Canonical: ${base}/.well-known/security.txt`,
    'Policy: https://github.com/nicky-ru/carapace',
    'Preferred-Languages: en',
    'Expires: 2027-12-31T23:59:59.000Z',
    '',
  ].join('\n');
}
