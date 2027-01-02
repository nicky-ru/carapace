import { z } from 'zod';
import {
  AssetCatalogSchema,
  AtomicAmountSchema,
  CoinGeckoAttributionSchema,
  EquityMarketSessionSchema,
  EquityReferenceSourceSchema,
  NonNegativeAtomicAmountSchema,
  PresetItemSchema,
  PresetsResponseSchema,
  SolanaGuardRequestSchema,
  SolanaGuardResponseSchema,
  SolanaMintSchema,
  Token2022ExtensionSummarySchema,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
} from './guard-solana.js';
import {
  ReplayCategorySchema,
  ReplayManifestEntrySchema,
  ReplayManifestSchema,
} from './replay.js';
import {
  EquityPriceCheckReasonSchema,
  MEMO_PROGRAM_ID,
  PreSignSimulationFailedSchema,
  RpcBroadcastRejectedSchema,
  SAFE_ROUTE_TX_VALID_FOR_SECONDS,
  SafeRouteBroadcastRequestSchema,
  SafeRouteBroadcastResponseSchema,
  SafeRouteBuildRequestSchema,
  SafeRouteBuildResponseSchema,
  SafeRouteFeeConfigSchema,
  SafeRoutePreflightSchema,
  SafeRouteStatusResponseSchema,
  SafeRouteTierSchema,
  SolanaTransactionVersionSchema,
  SolanaTxSignatureSchema,
  SwapConfirmationStateSchema,
  SwapFundingErrorSchema,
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
const DIA_LUMINA_ATTRIBUTION_URL = 'https://api.diadata.org/v2/assets';

const ApiErrorResponseSchema = z.object({
  error: ReasonCodeSchema,
  message: z.string().min(1),
  details: z.unknown().optional(),
});

export const UnsupportedInstrumentReasonCodeSchema = z.enum([
  'SAME_MINT_PAIR',
  'SETTLEMENT_TO_SETTLEMENT_PAIR',
  'UNSUPPORTED_SETTLEMENT_ASSET',
  'UNSUPPORTED_INSTRUMENT',
]);
export type UnsupportedInstrumentReasonCode = z.infer<
  typeof UnsupportedInstrumentReasonCodeSchema
>;

export const UnsupportedInstrumentErrorSchema = z
  .object({
    error: z.literal('UNSUPPORTED_INSTRUMENT'),
    reasonCode: UnsupportedInstrumentReasonCodeSchema,
    reasonCodes: z.array(UnsupportedInstrumentReasonCodeSchema).min(1),
    message: z.string().min(1),
    mint: z.string().min(1),
    inputMint: z.string().min(1),
    tradeDirection: z.enum(['BUY', 'SELL']).nullable(),
    securityMint: z.string().nullable(),
    settlementMint: z.string().nullable(),
    supportedSettlementAssets: z.tuple([
      z.literal('USDC'),
      z.literal('USDT'),
      z.literal('SOL'),
    ]),
    supportedSettlementMints: z.tuple([
      z.literal(USDC_MINT),
      z.literal(USDT_MINT),
      z.literal(WSOL_MINT),
    ]),
    supportedIssuers: z.array(z.string().min(1)).min(1),
    retryable: z.literal(false),
    requiresCautionAck: z.literal(false),
  })
  .strict();
export type UnsupportedInstrumentErrorPayload = z.infer<
  typeof UnsupportedInstrumentErrorSchema
>;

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

// Zod compacts primitive unions after its override hook. Normalize only
// schema nodes so property names and literal defaults stay untouched.
function normalizeSchema(
  node: boolean | z.core.JSONSchema.JSONSchema,
): JsonSchemaObject {
  if (typeof node === 'boolean') return node ? {} : { anyOf: [] };
  const {
    $schema,
    propertyNames,
    oneOf,
    anyOf,
    type,
    properties,
    items,
    additionalProperties,
    ...rest
  } = node;
  const result = rest as JsonSchemaObject;
  if (Array.isArray(type)) result.anyOf = type.map((type) => ({ type }));
  else if (type) result.type = type;
  const branches = oneOf ?? anyOf;
  if (branches) result.anyOf = branches.map(normalizeSchema);
  if (properties) {
    result.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [
        key,
        normalizeSchema(value),
      ]),
    );
    result.additionalProperties = false;
  } else if (typeof additionalProperties === 'object') {
    result.additionalProperties = normalizeSchema(additionalProperties);
  }
  if (items !== undefined && !Array.isArray(items))
    result.items = normalizeSchema(items);
  if (result.format === 'uuid' || result.format === 'date-time')
    Reflect.deleteProperty(result, 'pattern');
  if (result.minimum === Number.MIN_SAFE_INTEGER)
    Reflect.deleteProperty(result, 'minimum');
  if (result.maximum === Number.MAX_SAFE_INTEGER)
    Reflect.deleteProperty(result, 'maximum');
  return result;
}

export function zodToJsonSchema(schema: z.ZodType): JsonSchemaObject {
  return normalizeSchema(z.toJSONSchema(schema, { io: 'input' }));
}

function normalizeBaseUrl(baseUrl: string): string {
  const value = baseUrl.trim();
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end--;
  const trimmed = value.slice(0, end);
  return trimmed.length > 0 ? trimmed : 'http://localhost:3001';
}

const MARKET_POLICY =
  'Disabled optional market coverage emits MARKET_UNAVAILABLE (INFO) and alone does not prevent EXECUTE on verified equities.';
const SWAP_EVIDENCE_POLICY =
  'Swaps require live guard evidence for the requested input mint, output mint and atomic amount. Replay requests and replay-configured servers return REPLAY_SWAP_BLOCKED even with caution acknowledgement. Mismatched evidence returns GUARD_EVIDENCE_MISMATCH. Both errors block signing. Replay remains available for inspection and memo_only receipts. Inspect safeRoute.allowed before a swap. Confirmed halts block swaps. Only acknowledge when safeRoute.requiresCautionAck is true. Acknowledgment permits an attempt and cannot override final pricing. For a fresh equity reference, missing USDT or WSOL conversion pricing blocks swaps. Use USDC until pricing is available. When the reviewed guard reports FRESH, pass requireFreshReference: true to swap_with_memo (default false, ignored for memo_only). A build that starts with fresh pricing always requires it on retry. If required freshness is lost, rerun the guard and review the new terms. Requested slippage (default 150 bps) is a ceiling. With fresh pricing Jupiter receives at most 70 bps, the final quote must be within 75 bps of reference and the minimum fill within 150 bps. An improved final quote can clear an initial peg warning. On POLICY_GATE_BLOCKED with requiresCautionAck: false, address the cause and run a new check. Fresh-priced swap_with_memo builds return equityPriceChecked: true and simulationSummary.effectiveSlippageBps (at most 70 bps). Acknowledged non-fresh builds check structure and slippage without verifying the equity price, returning equityPriceChecked: false with equityPriceCheckReason, equityPriceCheckMessage, and simulationSummary.effectiveSlippageBps (70 bps cap inactive).';

export function getMcpToolDefinitions(): readonly McpToolDefinition[] {
  return [
    {
      name: 'carapace_guard_solana',
      description: `Pre-sign security for Solana tokenized stocks and ETFs, scoped strictly to verified tokenized stock/ETF pairs against approved settlement assets: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). Non-stock tokens, same-mint pairs, settlement-to-settlement pairs, stock-to-stock pairs, and unsupported settlement assets are rejected with HTTP 422 UNSUPPORTED_INSTRUMENT / MCP isError: true (retryable: false, requiresCautionAck: false). Runs deterministic RPC inspection, independent Backed xStocks issuer checks, optional market evidence, Jupiter Swap V2 read-only round-trip exit simulation, and keyless Option A xStocks equity peg checks (DIA Lumina v2 during US regular trading hours; Backed xStocks Public API v2 /price-data gated on /system/status/{symbol} during extended/overnight 24/5 and DIA fallback, emitting UNVERIFIED_AGE / ISSUER_QUOTE_UNVERIFIED_AGE and capping at CAUTION while still escalating > 150 bps dislocations to WAIT_STALE_NAV; Token-2022 scaledUiAmountConfig per-share normalization; weekend/holiday CLOSED short-circuit). Optional inputMint defaults to USDC (${USDC_MINT}, 6 decimals) when omitted; pass WSOL (${WSOL_MINT}, 9 decimals) or USDT (${USDT_MINT}, 6 decimals) explicitly when quoting or paying in SOL or USDT so amountAtomic is not read as USDC base units. For sell/exit flows, pass the verified tokenized stock/ETF as inputMint (amountAtomic in held token base units) and an approved settlement mint (USDC ${USDC_MINT}, USDT ${USDT_MINT}, or WSOL ${WSOL_MINT}) as mint; native SOL (WSOL) and pinned majors (USDC/USDT) are exempt from ZERO_SUPPLY_MINT, and selling an xStock runs equity peg, 24/5 market-session, and scaledUiAmountConfig checks on inputMint. Responses echo telemetry.jupiterSimulation.{inputMint, inputMintSymbol, inputMintDecimals, inputMintDefaulted}. Unverified identity (UNVERIFIED_INSTRUMENT_IDENTITY, ISSUER_AUTHORITY_MISMATCH) is non-overridable and cannot be bypassed by acknowledgeCaution: true. Returns an HTTP 200 domain verdict (EXECUTE, CAUTION, WAIT_STALE_NAV, BLOCK_RISK, NO_POOL) and SHA-256 auditHash, with zero-LLM short-circuiting on hard blocks or explain=false. Transient critical upstream timeouts or verification outages (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT, ISSUER_VERIFICATION_UNAVAILABLE) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED (retryable: true, Retry-After) instead of a cached BLOCK_RISK (confirmed on-chain BLOCK_RISK/NO_POOL still take precedence; EQUITY_REFERENCE_UNAVAILABLE and ISSUER_QUOTE_UNVERIFIED_AGE alone still return HTTP 200 CAUTION). ${MARKET_POLICY} Note: mode: "replay" is deprecated and scheduled for removal.`,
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
      description: `Non-custodial Safe-Route unsigned Solana transaction builder for tokenized stocks and ETFs (v0 default, optional v1) wrapping Jupiter Swap V2 /build and optional Solana Memo v2 audit receipt anchoring, scoped strictly to verified tokenized stock/ETF pairs against approved settlement assets: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). Non-stock tokens, same-mint pairs, settlement-to-settlement pairs, stock-to-stock pairs, and unsupported settlement assets return HTTP 422 UNSUPPORTED_INSTRUMENT / MCP isError: true across all modes including memo_only (retryable: false, requiresCautionAck: false). ${SWAP_EVIDENCE_POLICY} Pass optional transactionVersion (0 default, or 1 for wallets advertising version 1 in solana:signTransaction.supportedTransactionVersions; v1 uses a 4096-byte envelope without ALTs and sets computeUnitLimit, loadedAccountsDataSizeLimit, and clamped priorityFeeLamports on message config). Responses echo transactionVersion. Requires inputMint explicitly (no default; returns InvalidParams / HTTP 400 if omitted) — pass USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals) matching amountAtomic base units. For sell/exit swaps, pass the verified tokenized stock/ETF as inputMint (amountAtomic in held token base units) and USDC (${USDC_MINT}), USDT (${USDT_MINT}), or WSOL (${WSOL_MINT}) as mint; Jupiter Swap V2 unwraps WSOL to native SOL on exit. Responses echo inputMint, inputMintSymbol, inputMintDecimals, and preflight checks both SOL rent/fees (hasSufficientSol) and taker input token balance (walletInputBalanceAtomic, requiredInputAmountAtomic, hasSufficientInputBalance). v0 transactions reserve byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse) inside Solana's 1232-byte v0 limit. All transactions expire after ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s (Solana blockhash lifetime; check expiresAt, validForSeconds, lastValidBlockHeight, and signingGuidance) — obtain human approval first and rebuild immediately before wallet signing. Live swap_with_memo builds enforce wallet funding before simulation: INSUFFICIENT_USDC_BALANCE, INSUFFICIENT_INPUT_BALANCE, INSUFFICIENT_SOL, and INPUT_ACCOUNT_FROZEN return HTTP 422 / isError without unsignedTransactionBase64, and unverified RPC balances return HTTP 503 / isError BALANCE_UNAVAILABLE (Cache-Control: no-store); all funding errors return structured balance and preflight fields (walletInputBalanceAtomic, requiredInputAmountAtomic, walletSolLamports, minimumRequiredLamports, inputMint, verdict, auditHash, preflight). For eligible verified tokenized stock/ETF pairs, mode: "memo_only" stays allowed regardless of input token balance. Final unsigned transactions are simulated with sigVerify: false; failures return HTTP 422 / isError PRE_SIGN_SIMULATION_FAILED with pass (initial or final) before requesting a signature. When simulating unsignedTransactionBase64 via Phantom MCP simulate, omit the url parameter (Carapace is a stateless API/MCP builder; passing an unreviewed origin URL can trigger RELIABLE_SIMULATION_NOT_POSSIBLE). Enforces the deterministic policy gate (HTTP 422 POLICY_GATE_BLOCKED on confirmed BLOCK_RISK/NO_POOL, unverified identity UNVERIFIED_INSTRUMENT_IDENTITY/ISSUER_AUTHORITY_MISMATCH which is never bypassed by acknowledgeCaution: true, or unacknowledged CAUTION/WAIT_STALE_NAV for swap_with_memo; memo_only is allowed on any verdict for eligible verified tokenized stock/ETF pairs). Transient critical upstream timeouts or verification outages (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT, ISSUER_VERIFICATION_UNAVAILABLE) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED (retryable: true, Retry-After) instead of 422 POLICY_GATE_BLOCKED. Never holds keys, never signs, and never sets integrator payer. Note: POST /api/v1/swap/broadcast is a pass-through RPC relay only; it does not independently verify transaction provenance, mints, or instructions, and must not be treated or advertised as a stocks-only transaction verification service.`,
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
      description:
        mintSchema.description ??
        'Target Solana SPL or Token-2022 base58 mint address.',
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
    EquityMarketSession: zodToJsonSchema(EquityMarketSessionSchema),
    EquityReferenceSource: zodToJsonSchema(EquityReferenceSourceSchema),
    SolanaGuardRequest: zodToJsonSchema(SolanaGuardRequestSchema),
    SolanaGuardResponse: zodToJsonSchema(SolanaGuardResponseSchema),
    PresetItem: zodToJsonSchema(PresetItemSchema),
    PresetsResponse: zodToJsonSchema(PresetsResponseSchema),
    SafeRouteTier: zodToJsonSchema(SafeRouteTierSchema),
    SolanaTransactionVersion: zodToJsonSchema(SolanaTransactionVersionSchema),
    SolanaTxSignature: zodToJsonSchema(SolanaTxSignatureSchema),
    SafeRouteBuildRequest: zodToJsonSchema(SafeRouteBuildRequestSchema),
    SafeRouteBuildResponse: zodToJsonSchema(SafeRouteBuildResponseSchema),
    EquityPriceCheckReason: zodToJsonSchema(EquityPriceCheckReasonSchema),
    SafeRoutePreflight: zodToJsonSchema(SafeRoutePreflightSchema),
    SafeRouteBroadcastRequest: zodToJsonSchema(SafeRouteBroadcastRequestSchema),
    SafeRouteBroadcastResponse: zodToJsonSchema(
      SafeRouteBroadcastResponseSchema,
    ),
    SwapConfirmationState: zodToJsonSchema(SwapConfirmationStateSchema),
    SafeRouteStatusResponse: zodToJsonSchema(SafeRouteStatusResponseSchema),
    RpcBroadcastRejected: zodToJsonSchema(RpcBroadcastRejectedSchema),
    PreSignSimulationFailedError: zodToJsonSchema(
      PreSignSimulationFailedSchema,
    ),
    SwapFundingError: zodToJsonSchema(SwapFundingErrorSchema),
    SafeRouteFeeConfig: zodToJsonSchema(SafeRouteFeeConfigSchema),
    ReplayCategory: zodToJsonSchema(ReplayCategorySchema),
    ReplayManifestEntry: zodToJsonSchema(ReplayManifestEntrySchema),
    ReplayManifest: zodToJsonSchema(ReplayManifestSchema),
    ApiErrorResponse: zodToJsonSchema(ApiErrorResponseSchema),
    UnsupportedInstrumentError: zodToJsonSchema(
      UnsupportedInstrumentErrorSchema,
    ),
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
      'Transient critical upstream telemetry or verification degraded/timed out (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT, or ISSUER_VERIFICATION_UNAVAILABLE); uncached and retryable.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/GuardUpstreamDegradedError' },
      },
    },
  };
  const unsupportedInstrumentResponse: OpenApiResponse = {
    description:
      'Unsupported pair or instrument (SAME_MINT_PAIR, SETTLEMENT_TO_SETTLEMENT_PAIR, UNSUPPORTED_SETTLEMENT_ASSET, or UNSUPPORTED_INSTRUMENT). Carapace evaluates verified tokenized stock/ETF pairs against approved settlement assets (USDC, USDT, WSOL) only. Never cached; retryable: false; requiresCautionAck: false.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/UnsupportedInstrumentError' },
      },
    },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'Carapace — Pre-Sign Security API for Tokenized Stocks and ETFs',
      version: '0.4.0',
      description:
        'Non-custodial pre-sign security for tokenized stocks and ETFs on Solana, scoped to verified tokenized stock/ETF pairs against approved settlement assets (USDC, USDT, WSOL), bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route + Memo v2 receipt builder. Single-sourced from @carapace/schemas.',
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
        description:
          'Deterministic Solana equity checks and example presets for verified tokenized stock/ETF pairs',
      },
      {
        name: 'Swap',
        description:
          'Unsigned Safe-Route v0/v1 swap, Memo v2 builder, and confirmation status',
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
          summary:
            'List curated verified tokenized stock/ETF mints and search aliases',
          tags: ['Guard'],
          description:
            'Match a verified tokenized stock/ETF asset by name and confirm its exact mint. Inclusion does not indicate trade safety or substitute for live Backed xStocks issuer verification.',
          responses: {
            '429': {
              description:
                'Rate limit exceeded (30 shared across other API routes per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '200': {
              description: 'Curated verified tokenized stock/ETF assets',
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
          summary: 'List curated tokenized stock/ETF example presets',
          description:
            'Returns curated tokenized stock/ETF example presets paired against approved settlement assets (USDC, USDT, or WSOL) for live or recorded replay inspection. Listing a preset does not substitute for live Backed xStocks issuer verification, which runs on guard and swap build evaluation.',
          tags: ['Guard'],
          parameters: [
            {
              name: 'mode',
              in: 'query',
              required: false,
              schema: zodToJsonSchema(SolanaGuardRequestSchema.shape.mode),
              description:
                'Telemetry source mode for preset prices ("live" default; "replay" is deprecated and scheduled for removal).',
            },
          ],
          responses: {
            '429': {
              description:
                'Rate limit exceeded (30 shared with guard per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '200': {
              description:
                'Curated tokenized stock/ETF example presets with optional market attribution',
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
          summary: 'Evaluate a tokenized stock or ETF trade on Solana',
          description: `Scoped strictly to verified tokenized stock/ETF pairs against approved settlement assets: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). Unsupported pairs or non-stock tokens return uncached HTTP 422 UNSUPPORTED_INSTRUMENT (retryable: false, requiresCautionAck: false). Evaluates SPL/Token-2022 state, independent Backed xStocks issuer checks, optional market evidence, Jupiter Swap V2 round-trip exit simulation, and keyless Option A xStocks equity peg checks (DIA Lumina v2 during US regular trading hours; Backed xStocks Public API v2 /price-data gated on /system/status/{symbol} during extended/overnight 24/5 and DIA fallback, emitting UNVERIFIED_AGE / ISSUER_QUOTE_UNVERIFIED_AGE capped at CAUTION while still escalating > 150 bps dislocations to WAIT_STALE_NAV; Token-2022 scaledUiAmountConfig per-share normalization; weekend/holiday CLOSED short-circuit). Optional inputMint defaults to USDC (${USDC_MINT}, 6 decimals); pass WSOL (${WSOL_MINT}, 9 decimals) or USDT (${USDT_MINT}, 6 decimals) when quoting or paying in SOL or USDT. For sell/exit flows, pass the verified tokenized stock/ETF as inputMint (amountAtomic in held token base units) and USDC (${USDC_MINT}), USDT (${USDT_MINT}), or WSOL (${WSOL_MINT}) as mint; native SOL (WSOL) and pinned majors (USDC/USDT) are exempt from ZERO_SUPPLY_MINT, and selling an xStock runs equity peg, 24/5 market-session, and scaledUiAmountConfig checks on inputMint. Responses echo telemetry.jupiterSimulation.{inputMint, inputMintSymbol, inputMintDecimals, inputMintDefaulted}. Unverified identity (UNVERIFIED_INSTRUMENT_IDENTITY, ISSUER_AUTHORITY_MISMATCH) is non-overridable and cannot be bypassed by acknowledgeCaution: true. Returns HTTP 200 for all 5 GuardVerdict states. Transient critical upstream timeouts or verification outages (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT, ISSUER_VERIFICATION_UNAVAILABLE) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED instead of a cached BLOCK_RISK (confirmed on-chain BLOCK_RISK/NO_POOL still take precedence; EQUITY_REFERENCE_UNAVAILABLE and ISSUER_QUOTE_UNVERIFIED_AGE alone still return HTTP 200 CAUTION). ${MARKET_POLICY} POST /api/v1/guard/solana takes mode ("live" default, or deprecated "replay" scheduled for removal) in the JSON request body only and rejects ?mode= query parameters with HTTP 400 INVALID_REQUEST so replay requests never silently execute live checks.`,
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
            '429': {
              description:
                'Rate limit exceeded (30 shared with presets and guard per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '200': {
              description:
                'Equity verdict with issuer, session, reference and route evidence',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/SolanaGuardResponse' },
                },
              },
            },
            '400': {
              description:
                'Invalid request payload or unsupported mode query parameter',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '422': unsupportedInstrumentResponse,
            '503': upstreamDegradedResponse,
          },
        },
      },
      '/api/v1/guard/solana/{mint}': {
        get: {
          operationId: 'guardSolanaGet',
          summary: 'Evaluate a tokenized stock or ETF trade on Solana by mint',
          description:
            'GET convenience endpoint mirroring POST /api/v1/guard/solana for cacheable mint lookups of verified tokenized stock/ETF pairs against approved settlement assets (USDC, USDT, WSOL). Accepts optional ?mode=live|replay ("replay" is deprecated and scheduled for removal), whereas POST /api/v1/guard/solana takes mode in the JSON body only. Unsupported pairs or non-stock tokens return uncached HTTP 422 UNSUPPORTED_INSTRUMENT. Unverified identity (UNVERIFIED_INSTRUMENT_IDENTITY, ISSUER_AUTHORITY_MISMATCH) is non-overridable. Transient critical upstream timeouts or verification outages (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT, ISSUER_VERIFICATION_UNAVAILABLE) return uncached HTTP 503 GUARD_UPSTREAM_DEGRADED with Cache-Control: no-store and Retry-After.',
          tags: ['Guard'],
          parameters: buildGuardGetParameters(),
          responses: {
            '429': {
              description:
                'Rate limit exceeded (30 shared with presets and guard per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '200': {
              description:
                'Equity verdict with issuer, session, reference and route evidence',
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
            '422': unsupportedInstrumentResponse,
            '503': upstreamDegradedResponse,
          },
        },
      },
      '/api/v1/swap/usdc-balance': {
        post: {
          operationId: 'getUsdcBalance',
          description:
            'Returns the confirmed USDC balance for a Solana wallet. A missing associated account returns zero. An unavailable RPC returns 503.',
          summary: 'Read the wallet’s Solana USDC associated account balance',
          tags: ['Swap'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['wallet'],
                  properties: { wallet: { type: 'string' } },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'USDC atomic amount (six decimals) and frozen state',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['amountAtomic', 'frozen'],
                    properties: {
                      amountAtomic: { type: 'string' },
                      frozen: { type: 'boolean' },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid wallet' },
            '503': { description: 'Balance unavailable' },
          },
        },
      },
      '/api/v1/swap/build': {
        post: {
          operationId: 'buildSafeRouteSwap',
          summary:
            'Build unsigned Safe-Route v0/v1 swap and/or Memo v2 receipt',
          description: `Constructs an unsigned Solana transaction (v0 default, optional v1 via transactionVersion) via Jupiter Swap V2 /build with optional Memo v2 audit receipt, scoped strictly to verified tokenized stock/ETF pairs against approved settlement assets: USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals, native SOL). Non-stock tokens, same-mint pairs, settlement-to-settlement pairs, stock-to-stock pairs, and unsupported settlement assets return uncached HTTP 422 UNSUPPORTED_INSTRUMENT across all modes including memo_only (retryable: false, requiresCautionAck: false). ${SWAP_EVIDENCE_POLICY} Pass transactionVersion: 1 only for wallets advertising version 1 in solana:signTransaction.supportedTransactionVersions; v1 uses a 4096-byte envelope without ALTs and sets computeUnitLimit, loadedAccountsDataSizeLimit (64 MiB), and clamped priorityFeeLamports on message config. Responses echo transactionVersion. Requires inputMint explicitly (HTTP 400 INVALID_REQUEST when omitted) — pass USDC (${USDC_MINT}, 6 decimals), USDT (${USDT_MINT}, 6 decimals), or WSOL (${WSOL_MINT}, 9 decimals) matching amountAtomic base units. For sell/exit swaps, pass the verified tokenized stock/ETF as inputMint (amountAtomic in held token base units) and USDC (${USDC_MINT}), USDT (${USDT_MINT}), or WSOL (${WSOL_MINT}) as mint; Jupiter Swap V2 unwraps WSOL to native SOL on exit. Responses echo inputMint, inputMintSymbol, inputMintDecimals, and preflight validates both SOL rent/fees (hasSufficientSol) and taker SPL/SOL input token balance (walletInputBalanceAtomic, requiredInputAmountAtomic, hasSufficientInputBalance). v0 transactions reserve byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse) inside Solana's 1232-byte v0 limit. Transactions expire after ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s (Solana blockhash lifetime; check expiresAt, validForSeconds, lastValidBlockHeight, and signingGuidance) — obtain approval first and rebuild immediately before signing. Live swap_with_memo builds enforce wallet funding before simulation: INSUFFICIENT_USDC_BALANCE, INSUFFICIENT_INPUT_BALANCE, INSUFFICIENT_SOL, and INPUT_ACCOUNT_FROZEN return HTTP 422 SwapFundingError (never unsignedTransactionBase64), and unavailable RPC balances return HTTP 503 SwapFundingError (BALANCE_UNAVAILABLE, Cache-Control: no-store), each carrying structured walletInputBalanceAtomic, requiredInputAmountAtomic, walletSolLamports, minimumRequiredLamports, inputMint, verdict, auditHash, and preflight. For eligible verified tokenized stock/ETF pairs, mode: "memo_only" stays allowed regardless of input token balance. Final unsigned transactions are simulated with sigVerify: false; permanent simulation failures halt with HTTP 422 PRE_SIGN_SIMULATION_FAILED with pass (initial or final), blockhashRefreshed, and blockhashRefreshAttempts before requesting a signature. Exhausted stale-blockhash (BlockhashNotFound) failures after RPC refresh return retryable HTTP 503 PRE_SIGN_SIMULATION_FAILED (Cache-Control: no-store, Retry-After, retryable: true, blockhashRefreshed, blockhashRefreshAttempts). When simulating unsignedTransactionBase64 via Phantom MCP simulate, omit the url parameter (Carapace is a stateless API/MCP builder; passing an unreviewed origin URL can trigger RELIABLE_SIMULATION_NOT_POSSIBLE). Returns HTTP 422 POLICY_GATE_BLOCKED for swap_with_memo when verdict is confirmed BLOCK_RISK/NO_POOL, when identity is unverified (UNVERIFIED_INSTRUMENT_IDENTITY or ISSUER_AUTHORITY_MISMATCH — never bypassed by acknowledgeCaution: true), or when CAUTION/WAIT_STALE_NAV is unacknowledged; memo_only is allowed on any verdict for eligible verified tokenized stock/ETF pairs. Transient critical upstream timeouts or verification outages (SOLANA_RPC_DEGRADED, JUPITER_QUOTE_TIMEOUT, ISSUER_VERIFICATION_UNAVAILABLE) are never cached and return retryable HTTP 503 GUARD_UPSTREAM_DEGRADED (retryable: true, Retry-After) instead of HTTP 422 POLICY_GATE_BLOCKED.`,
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
            '429': {
              description:
                'Rate limit exceeded (10 shared with broadcast per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '200': {
              description:
                'Unsigned v0 or v1 transaction payload ready for user wallet signing',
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
              description:
                'Blocked by unsupported pair or instrument (UNSUPPORTED_INSTRUMENT / UnsupportedInstrumentError, including memo_only), replay (REPLAY_SWAP_BLOCKED), mismatched trade evidence (GUARD_EVIDENCE_MISMATCH), insufficient USDC, input tokens, or SOL, a frozen input account (SwapFundingError), deterministic pre-sign policy gate (POLICY_GATE_BLOCKED, including non-overridable UNVERIFIED_INSTRUMENT_IDENTITY and ISSUER_AUTHORITY_MISMATCH), pre-sign simulation failure (PRE_SIGN_SIMULATION_FAILED), or transaction size limit (TX_SIZE_LIMIT_EXCEEDED). Never returns unsignedTransactionBase64.',
              content: {
                'application/json': {
                  schema: {
                    anyOf: [
                      {
                        $ref: '#/components/schemas/UnsupportedInstrumentError',
                      },
                      { $ref: '#/components/schemas/SwapFundingError' },
                      { $ref: '#/components/schemas/PolicyGateBlockedError' },
                      {
                        $ref: '#/components/schemas/PreSignSimulationFailedError',
                      },
                      jsonErrorRef,
                    ],
                  },
                },
              },
            },
            '503': {
              description:
                'Temporary upstream degradation (GUARD_UPSTREAM_DEGRADED, including ISSUER_VERIFICATION_UNAVAILABLE), BALANCE_UNAVAILABLE (SwapFundingError), or exhausted stale-blockhash simulation failure (PRE_SIGN_SIMULATION_FAILED with retryable: true, Retry-After, blockhashRefreshed, blockhashRefreshAttempts). All set Cache-Control: no-store.',
              content: {
                'application/json': {
                  schema: {
                    anyOf: [
                      {
                        $ref: '#/components/schemas/GuardUpstreamDegradedError',
                      },
                      { $ref: '#/components/schemas/SwapFundingError' },
                      {
                        $ref: '#/components/schemas/PreSignSimulationFailedError',
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/swap/broadcast': {
        post: {
          operationId: 'broadcastSafeRouteSwap',
          summary:
            'Relay a wallet-signed transaction (pass-through RPC relay only)',
          description:
            'Pass-through RPC relay only; does not independently verify transaction provenance, mints, or instructions, and must not be treated or advertised as a stocks-only transaction verification service. Relays a user-signed Solana v0 or v1 transaction (up to 4096 raw bytes / 5464 base64 chars) to JSON-RPC sendTransaction using the server-side RPC endpoint. The browser never calls the RPC host, and the response never includes the RPC URL. Carapace does not sign or custody keys.',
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
            '429': {
              description:
                'Rate limit exceeded (10 shared with build per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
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
            '502': {
              description:
                'Upstream Solana RPC rejected the transaction. code stays RPC_BROADCAST_REJECTED. reason is set for known Jupiter/Solana simulation errors (TOKEN_ACCOUNT_NOT_INITIALIZED, INVALID_TOKEN_ACCOUNT, SLIPPAGE_TOLERANCE_EXCEEDED, INSUFFICIENT_FUNDS, INSUFFICIENT_SOL_FOR_RENT). message is human-readable when reason is set; detail is the sanitized RPC text and never includes the RPC URL.',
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
      '/api/v1/swap/status/{signature}': {
        get: {
          operationId: 'getSafeRouteSwapStatus',
          summary:
            'Check confirmation status and transaction version for a submitted signature',
          description:
            'Queries server-side Solana RPC getSignatureStatuses (searchTransactionHistory: true) and getTransaction with maxSupportedTransactionVersion: 1. Never exposes the RPC URL.',
          tags: ['Swap'],
          parameters: [
            {
              name: 'signature',
              in: 'path',
              required: true,
              schema: { $ref: '#/components/schemas/SolanaTxSignature' },
              description: 'Base58 Solana transaction signature.',
            },
            {
              name: 'lastValidBlockHeight',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0 },
              description:
                'Use the height from this exact build. Returns finalizedBlockHeight and reports expired only when finalized height exceeds validity and history has no signature.',
            },
          ],
          responses: {
            '429': {
              description:
                'Rate limit exceeded (60 per IP per minute per instance on status reads). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '200': {
              description:
                'Confirmation state and version read from Solana RPC',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/SafeRouteStatusResponse',
                  },
                },
              },
            },
            '400': {
              description: 'Invalid transaction signature',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
            '502': {
              description: 'Upstream Solana RPC status lookup unavailable',
              content: { 'application/json': { schema: jsonErrorRef } },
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
            '429': {
              description:
                'Rate limit exceeded (30 MCP POSTs per IP per minute per instance). See Retry-After for seconds to wait.',
              content: { 'application/json': { schema: jsonErrorRef } },
            },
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
    '> Non-custodial pre-sign security for tokenized stocks and ETFs on Solana, scoped to verified tokenized stock/ETF pairs against approved settlement assets (USDC, USDT, WSOL), bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route builder (v0.4, MIT Open Core).',
    '',
    `Base URL: ${base}`,
    '',
    '## HTTP Endpoints',
    '',
    `- \`GET ${base}/api/v1/assets\` — Curated verified tokenized stock/ETF mints and search aliases`,
    `- \`GET ${base}/api/v1/presets\` — Curated tokenized stock/ETF example presets (live issuer verification runs on guard/build)`,
    `- \`POST ${base}/api/v1/guard/solana\` — Evaluate Solana equity trades for verified tokenized stock/ETF pairs (HTTP 200 for domain verdicts; HTTP 422 \`UNSUPPORTED_INSTRUMENT\` for unsupported pairs/instruments; retryable HTTP 503 \`GUARD_UPSTREAM_DEGRADED\` on uncached critical upstream timeout or \`ISSUER_VERIFICATION_UNAVAILABLE\`; takes \`mode\` in the JSON body only — \`?mode=\` query parameters return HTTP 400 \`INVALID_REQUEST\`; \`mode: "replay"\` is deprecated and scheduled for removal)`,
    `- \`GET ${base}/api/v1/guard/solana/{mint}\` — GET lookup for a tokenized stock or ETF trade on Solana`,
    `- \`POST ${base}/api/v1/swap/usdc-balance\` — Read the confirmed USDC balance and frozen state for a wallet.`,
    `- \`POST ${base}/api/v1/swap/build\` — Build unsigned Solana v0/v1 Safe-Route swap and/or Memo v2 audit receipt for verified tokenized stock/ETF pairs (HTTP 422 \`UNSUPPORTED_INSTRUMENT\` for unsupported pairs including \`memo_only\`)`,
    `- \`POST ${base}/api/v1/swap/broadcast\` — Pass-through RPC relay only for a wallet-signed transaction; does not independently verify transaction provenance, mints, or instructions, and must not be treated or advertised as a stocks-only transaction verification service`,
    `- \`GET ${base}/api/v1/swap/status/{signature}\` — Check confirmation status and version (with maxSupportedTransactionVersion: 1) for a submitted transaction signature. Pass lastValidBlockHeight from the signed build to distinguish expired from not_found. Never retry on not_found alone.`,
    `- \`GET ${base}/llms.txt\` — LLM-readable service directory`,
    `- \`GET ${base}/openapi.json\` — OpenAPI 3.1.0 JSON specification`,
    `- \`GET ${base}/SKILL.md\` — Machine-readable agent skill workflow guide`,
    `- \`GET ${base}/.well-known/agent-registration.json\` — Agent service registration metadata`,
    `- \`POST ${base}/mcp\` — MCP Streamable HTTP endpoint`,
    '',
    '## GuardVerdict States (HTTP 200), Scope Rejections (HTTP 422) & Transient Failures (HTTP 503)',
    '',
    `- \`${verdicts[0]}\`: All deterministic RPC, liquidity, round-trip exit, and xStock peg checks passed.`,
    `- \`${verdicts[1]}\`: Review equity pricing, trading restrictions and execution warnings (\`EQUITY_REFERENCE_UNAVAILABLE\`, un-timestamped issuer quote \`ISSUER_QUOTE_UNVERIFIED_AGE\`, or non-halted \`EQUITY_MARKET_CLOSED\`). Check \`safeRoute.allowed\` before acknowledging.`,
    `- \`${verdicts[2]}\`: Tokenized equity (xStock) with stale DIA Lumina v2 reference (\`EQUITY_REFERENCE_STALE\`), peg dislocation > 150 bps (\`XSTOCK_PEG_DISLOCATION\`), or halted xStock trading (\`EQUITY_MARKET_CLOSED\`). Active 24/5 extended/overnight sessions emit \`EQUITY_OFF_HOURS\` (\`INFO\`) and fall back to Backed xStocks Public API v2 \`/price-data\` (gated on unhalted \`/system/status/{symbol}\`), emitting \`UNVERIFIED_AGE\` / \`ISSUER_QUOTE_UNVERIFIED_AGE\` (capped at \`CAUTION\`). Weekend/holiday \`CLOSED\` sessions short-circuit off-chain quotes to \`CAUTION\` (\`EQUITY_MARKET_CLOSED\`). Short-circuits LLM ($0.00) and requires a new check in the web app.`,
    `- \`${verdicts[3]}\`: Critical deterministic risk (non-mint account \`NOT_A_TOKEN_MINT\`, missing exit route \`NO_EXIT_ROUTE\`, active Token-2022 \`permanentDelegate\`/\`transferHook\`/\`nonTransferable\`, \`TOKEN2022_MINT_PAUSED\`, excessive transfer fee or abnormal activity). Critical on-chain Token-2022 and authority risks still yield \`BLOCK_RISK\` even when no DEX pool exists. Verified Backed xStocks deployments with matching on-chain issuer roles can report \`REGULATED_RWA_AUTHORITY\` (INFO) instead. Unverified identity (\`UNVERIFIED_INSTRUMENT_IDENTITY\`, \`ISSUER_AUTHORITY_MISMATCH\`) is non-overridable and can never be bypassed with \`acknowledgeCaution: true\`. Short-circuits LLM ($0.00) and blocks swaps with HTTP 422 \`POLICY_GATE_BLOCKED\`.`,
    `- \`${verdicts[4]}\`: Verified tokenized stock/ETF mint lacks active DEX pools and Jupiter routes; short-circuits LLM ($0.00) and blocks swaps with HTTP 422 \`POLICY_GATE_BLOCKED\`.`,
    '- HTTP 422 `UNSUPPORTED_INSTRUMENT` (`retryable: false`, `requiresCautionAck: false`): Pair is outside stock-only scope (`SAME_MINT_PAIR`, `SETTLEMENT_TO_SETTLEMENT_PAIR`, `UNSUPPORTED_SETTLEMENT_ASSET`, or `UNSUPPORTED_INSTRUMENT`). Applies consistently to Guard and `POST /api/v1/swap/build` including `memo_only`, and returns MCP `isError: true`.',
    '- HTTP 503 `GUARD_UPSTREAM_DEGRADED` (`retryable: true`, `Retry-After`, `Cache-Control: no-store`): Critical upstream telemetry or issuer verification timed out or degraded (`SOLANA_RPC_DEGRADED`, `JUPITER_QUOTE_TIMEOUT`, or `ISSUER_VERIFICATION_UNAVAILABLE`) without a confirmed on-chain `BLOCK_RISK`/`NO_POOL`. Never cached — retry after `retryAfterSeconds` instead of treating the instrument as risky.',
    '',
    '## Zero-Custody Swap & Memo v2 Model',
    '',
    '- Carapace never holds private keys, never signs transactions, and never acts as gas or ATA rent `payer`.',
    `- On read-only guard requests (\`POST/GET /api/v1/guard/solana\`), optional \`inputMint\` defaults to USDC (\`${USDC_MINT}\`, 6 decimals); pass WSOL (\`${WSOL_MINT}\`, 9 decimals) or USDT (\`${USDT_MINT}\`, 6 decimals) explicitly when quoting in SOL or USDT so \`amountAtomic\` is not interpreted as USDC base units. Guard responses echo \`inputMint\`, \`inputMintSymbol\`, \`inputMintDecimals\`, and \`inputMintDefaulted\`.`,
    `- ${MARKET_POLICY}`,
    `- ${SWAP_EVIDENCE_POLICY}`,
    '- `POST /api/v1/swap/build` **requires `inputMint` explicitly** (HTTP 400 `INVALID_REQUEST` when omitted — pass USDC, USDT, or WSOL matching `amountAtomic`), enforces verified tokenized stock/ETF + approved settlement pair scope (`HTTP 422 UNSUPPORTED_INSTRUMENT` across all modes including `memo_only`), blocks unverified identity (`UNVERIFIED_INSTRUMENT_IDENTITY`, `ISSUER_AUTHORITY_MISMATCH`) regardless of `acknowledgeCaution: true`, supports optional `transactionVersion` (`0` default, `1` for wallets advertising version 1 in `solana:signTransaction.supportedTransactionVersions`; v1 uses a 4096-byte envelope without ALTs and sets compute budget/priority fee on message config), returns an unsigned transaction (`unsignedTransactionBase64`, `transactionVersion`) built via Jupiter Swap V2 `/build` (`0 bps` default fee), simulates the final unsigned tx with `sigVerify: false` (HTTP 422 `PRE_SIGN_SIMULATION_FAILED` on permanent error, or retryable HTTP 503 `PRE_SIGN_SIMULATION_FAILED` with `Cache-Control: no-store`, `Retry-After`, `retryable: true`, `blockhashRefreshed`, and `blockhashRefreshAttempts` on exhausted `BlockhashNotFound`), reserves byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse) inside the 1232-byte v0 limit, and checks both SOL rent/fees (`preflight.hasSufficientSol`) and taker SPL/SOL input balance (`preflight.walletInputBalanceAtomic`, `preflight.requiredInputAmountAtomic`, `preflight.hasSufficientInputBalance`). Live `swap_with_memo` builds refuse underfunded wallets before simulation with HTTP 422 (`INSUFFICIENT_USDC_BALANCE`, `INSUFFICIENT_INPUT_BALANCE`, `INSUFFICIENT_SOL`, `INPUT_ACCOUNT_FROZEN`) or HTTP 503 (`BALANCE_UNAVAILABLE`, `Cache-Control: no-store`), returning structured balance fields (`walletInputBalanceAtomic`, `requiredInputAmountAtomic`, `walletSolLamports`, `minimumRequiredLamports`, `preflight`) and never returning `unsignedTransactionBase64`; for eligible verified tokenized stock/ETF pairs, `mode: "memo_only"` stays allowed regardless of input token balance.',
    `- Sell/exit flows: pass the verified tokenized stock/ETF as \`inputMint\` (\`amountAtomic\` in held token base units) and an approved settlement mint — USDC (\`${USDC_MINT}\`), USDT (\`${USDT_MINT}\`), or WSOL (\`${WSOL_MINT}\`) — as \`mint\`. Native SOL (\`WSOL\`) and pinned majors (\`USDC\`/\`USDT\`) are exempt from \`ZERO_SUPPLY_MINT\`, selling an xStock runs DIA Lumina v2 / xStocks Issuer v2 peg, 24/5 market-session, and \`scaledUiAmountConfig\` per-share normalization checks on \`inputMint\`, and Jupiter Swap V2 unwraps WSOL to native SOL on exit.`,
    '- When simulating `unsignedTransactionBase64` with Phantom MCP `simulate`, omit the `url` parameter (Carapace is a stateless API/MCP builder; passing an unreviewed origin URL can trigger `RELIABLE_SIMULATION_NOT_POSSIBLE`).',
    `- Unsigned transactions expire after ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s (Solana blockhash lifetime; check \`expiresAt\`, \`validForSeconds\`, \`lastValidBlockHeight\`, and \`signingGuidance\`). Wait for user approval first, then rebuild immediately before wallet signing and broadcast.`,
    `- Optional Solana Memo v2 instruction (\`${MEMO_PROGRAM_ID}\`) anchors \`carapace:v1|{verdict}|{auditHash16}|{slot}\`. For eligible verified tokenized stock/ETF pairs, \`mode: "memo_only"\` is allowed on every verdict, including \`BLOCK_RISK\` and \`NO_POOL\`; unsupported pairs still return HTTP 422 \`UNSUPPORTED_INSTRUMENT\`.`,
    '- `POST /api/v1/swap/broadcast` is a pass-through RPC relay only; it does not independently verify transaction provenance, mints, or instructions, and must not be treated or advertised as a stocks-only transaction verification service. It submits the wallet-signed v0 or v1 transaction (up to 5464 base64 chars) with JSON-RPC `sendTransaction`. `GET /api/v1/swap/status/{signature}` accepts optional lastValidBlockHeight from the signed build for expiry checks and confirms landing using `getSignatureStatuses` and `getTransaction` with `maxSupportedTransactionVersion: 1`. The RPC URL stays on the server and is never returned to the client.',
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
    '## Recorded replay data attribution',
    '',
    `- Data provided by CoinGecko: ${COINGECKO_ATTRIBUTION_URL}`,
    `- On-chain data provided by GeckoTerminal: ${GECKOTERMINAL_ATTRIBUTION_URL}`,
    `- Equity reference data provided by DIA Lumina: ${DIA_LUMINA_ATTRIBUTION_URL}`,
    '',
  ].join('\n');
}

export function buildSkillMd(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  const tools = getMcpToolDefinitions();

  return [
    '---',
    'name: carapace-solana-guard',
    'version: 0.4.0',
    'license: MIT',
    'description: Non-custodial pre-sign security for tokenized stocks and ETFs on Solana, scoped to verified tokenized stock/ETF pairs (USDC, USDT, WSOL), citation middleware, and unsigned Jupiter Swap V2 Safe-Route builder.',
    '---',
    '',
    '# Carapace Solana Pre-Sign Guard for Tokenized Stocks and ETFs',
    '',
    `Service Origin: \`${base}\``,
    `Discovery: [OpenAPI 3.1.0](${base}/openapi.json) | [llms.txt](${base}/llms.txt) | [Agent Registration](${base}/.well-known/agent-registration.json)`,
    '',
    '## 1. Stock and ETF Trade Workflow',
    '',
    `Use GET ${base}/api/v1/assets to discover tokenized stock/ETF mints. Presets are examples. Check issuer evidence on the output for buys and on telemetry.heldToken for sells. Confirm the exact mint with the user. Never authorize a trade from recorded data. Carapace evaluates verified tokenized stock/ETF pairs against approved settlement assets only: USDC (\`${USDC_MINT}\`), USDT (\`${USDT_MINT}\`), or WSOL (\`${WSOL_MINT}\`). Non-stock tokens, same-mint pairs, settlement-to-settlement pairs, stock-to-stock pairs, and unsupported settlement assets return HTTP 422 \`UNSUPPORTED_INSTRUMENT\` / MCP \`isError: true\` (including \`memo_only\`).`,
    `1. **Inspect before signing**: Call \`POST ${base}/api/v1/guard/solana\` (or \`GET ${base}/api/v1/guard/solana/{mint}\` or MCP tool \`${tools[0]?.name ?? 'carapace_guard_solana'}\`) with target \`mint\`, \`inputMint\` (optional; defaults to USDC \`${USDC_MINT}\`, 6 decimals — pass WSOL \`${WSOL_MINT}\`, 9 decimals or USDT \`${USDT_MINT}\`, 6 decimals explicitly when quoting or paying in SOL or USDT so lamport/USDT amounts are not read as USDC base units), \`amountAtomic\` (BigInt integer string in \`inputMint\` base units, default \`"100000000"\`), \`maxSlippageBps\` (\`1\`-\`1000\`, default \`150\`), \`mode\` (\`"live"\` | deprecated \`"replay"\`; \`POST /api/v1/guard/solana\` takes \`mode\` in the JSON body only and returns HTTP 400 \`INVALID_REQUEST\` for \`?mode=\`, while \`GET /api/v1/guard/solana/{mint}\` accepts \`?mode=\`), and \`explain\` (default \`false\`).`,
    '2. **Read the HTTP 200 GuardVerdict**: Inspect `verdict` (`EXECUTE`, `CAUTION`, `WAIT_STALE_NAV`, `BLOCK_RISK`, `NO_POOL`), `riskScore` (`0`-`100`), `SCREAMING_SNAKE_CASE` `reasonCodes`, cited `flags[]`, deterministic `telemetry` (including `telemetry.jupiterSimulation.inputMint`, `inputMintSymbol`, `inputMintDecimals`, and `inputMintDefaulted` to confirm which payment asset and decimals were simulated), and SHA-256 `auditHash`. Unsupported pairs return HTTP 422 `UNSUPPORTED_INSTRUMENT` (`retryable: false`, `requiresCautionAck: false`). Unverified identity (`UNVERIFIED_INSTRUMENT_IDENTITY`, `ISSUER_AUTHORITY_MISMATCH`) is non-overridable and can never be bypassed with `acknowledgeCaution: true`. If `SOLANA_RPC_DEGRADED`, `JUPITER_QUOTE_TIMEOUT`, or `ISSUER_VERIFICATION_UNAVAILABLE` occurs without a confirmed on-chain `BLOCK_RISK`/`NO_POOL`, Carapace does **not** cache the result and returns **HTTP 503 `GUARD_UPSTREAM_DEGRADED`** (`retryable: true`, `retryAfterSeconds`, `Retry-After`) — retry after `retryAfterSeconds` instead of treating the instrument as risky. (`EQUITY_REFERENCE_UNAVAILABLE` and `ISSUER_QUOTE_UNVERIFIED_AGE` alone still return HTTP 200 `CAUTION`.)',
    `3. **Build unsigned transaction (optional, ~${SAFE_ROUTE_TX_VALID_FOR_SECONDS}s lifetime)**: Obtain explicit user approval **before** calling \`POST ${base}/api/v1/swap/build\` (or MCP tool \`${tools[1]?.name ?? 'carapace_build_safe_swap'}\`) with \`mint\`, **required \`inputMint\`** (no default; HTTP 400 \`INVALID_REQUEST\` if omitted — pass USDC \`${USDC_MINT}\`, 6 decimals, USDT \`${USDT_MINT}\`, 6 decimals, or WSOL \`${WSOL_MINT}\`, 9 decimals matching \`amountAtomic\`), \`amountAtomic\`, \`takerPublicKey\`, and optional \`transactionVersion\` (\`0\` default, or \`1\` when the wallet advertises version 1 support in \`solana:signTransaction.supportedTransactionVersions\`), because unsigned Solana transactions expire after **~${SAFE_ROUTE_TX_VALID_FOR_SECONDS} seconds** (Solana blockhash lifetime; check \`expiresAt\`, \`validForSeconds\`, \`lastValidBlockHeight\`, and \`signingGuidance\`). Rebuild immediately before wallet signing if approval took longer. Unsupported pairs/instruments return HTTP 422 \`UNSUPPORTED_INSTRUMENT\` / MCP \`isError: true\` across all modes including \`memo_only\`. Unverified identity (\`UNVERIFIED_INSTRUMENT_IDENTITY\`, \`ISSUER_AUTHORITY_MISMATCH\`) is never bypassed by \`acknowledgeCaution: true\`. Transient verification outages (\`ISSUER_VERIFICATION_UNAVAILABLE\`) return uncached HTTP 503 \`GUARD_UPSTREAM_DEGRADED\`. Live \`swap_with_memo\` builds check wallet balances before simulation and refuse underfunded wallets without \`unsignedTransactionBase64\`: \`INSUFFICIENT_USDC_BALANCE\`, \`INSUFFICIENT_INPUT_BALANCE\`, \`INSUFFICIENT_SOL\`, and \`INPUT_ACCOUNT_FROZEN\` return HTTP 422, while unverified RPC balances return HTTP 503 \`BALANCE_UNAVAILABLE\` (\`Cache-Control: no-store\`); every funding error includes \`walletInputBalanceAtomic\`, \`requiredInputAmountAtomic\`, \`walletSolLamports\`, \`minimumRequiredLamports\`, \`inputMint\`, \`verdict\`, \`auditHash\`, and \`preflight\`. For eligible verified tokenized stock/ETF pairs, \`mode: "memo_only"\` stays allowed regardless of input token balance. Carapace runs a final \`sigVerify: false\` pre-sign simulation and returns HTTP 422 \`PRE_SIGN_SIMULATION_FAILED\` (never prompt for signature) on permanent errors, or retryable HTTP 503 \`PRE_SIGN_SIMULATION_FAILED\` (\`Cache-Control: no-store\`, \`Retry-After\`, \`retryable: true\`, \`blockhashRefreshed\`, \`blockhashRefreshAttempts\`) if stale-blockhash (\`BlockhashNotFound\`) simulation persists after RPC refresh. On successful live swap builds, verify both \`preflight.hasSufficientSol !== false\` and \`preflight.hasSufficientInputBalance !== false\` (checking \`preflight.walletInputBalanceAtomic\` vs. \`preflight.requiredInputAmountAtomic\`), plus echoed \`inputMint\`, \`inputMintSymbol\`, \`inputMintDecimals\`, and \`transactionVersion\`. Unsigned v0 swaps reserve byte and compute-unit headroom for wallet runtime guardrails (such as Phantom Lighthouse). When previewing \`unsignedTransactionBase64\` via Phantom MCP \`simulate\`, **omit \`url\`** (passing an unreviewed origin URL can trigger \`RELIABLE_SIMULATION_NOT_POSSIBLE\`). Present \`unsignedTransactionBase64\` to the user wallet for client-side signing. Carapace holds zero custody and never sets an integrator \`payer\`. After the wallet signs, relay the signed bytes unchanged with \`POST ${base}/api/v1/swap/broadcast\` (pass-through RPC relay only; does not independently verify transaction provenance, mints, or instructions, and must not be treated or advertised as a stocks-only transaction verification service), then poll \`GET ${base}/api/v1/swap/status/{signature}\` (which reads with \`maxSupportedTransactionVersion: 1\`) and show success only at \`confirmed\` or \`finalized\` with no error. Pass lastValidBlockHeight from this build as a query parameter. If broadcast or confirmation is uncertain, check the existing signature before retrying. Only expired establishes non-landing, while not_found alone remains uncertain. A rejected relay is HTTP 502 \`RPC_BROADCAST_REJECTED\`. Known Jupiter/Solana simulation failures also set \`reason\` to \`TOKEN_ACCOUNT_NOT_INITIALIZED\`, \`INVALID_TOKEN_ACCOUNT\`, \`SLIPPAGE_TOLERANCE_EXCEEDED\`, \`INSUFFICIENT_FUNDS\`, or \`INSUFFICIENT_SOL_FOR_RENT\`, with a short \`message\` and a sanitized \`detail\`. The RPC URL is never returned.`,
    `4. **Sell / exit flows**: Pass the verified tokenized stock/ETF as \`inputMint\` (with \`amountAtomic\` in held token base units) and an approved settlement output mint — USDC (\`${USDC_MINT}\`), USDT (\`${USDT_MINT}\`), or WSOL (\`${WSOL_MINT}\`) — as \`mint\`. Native SOL's zero on-chain mint supply and pinned majors (\`USDC\`/\`USDT\`) are exempt from \`ZERO_SUPPLY_MINT\`. When selling an xStock back to USDC, USDT, or SOL, equity peg (DIA Lumina v2 / xStocks Issuer v2), 24/5 market-session, and \`scaledUiAmountConfig\` per-share normalization checks run against \`inputMint\`, so inspect \`safeRoute\` before building. Jupiter Swap V2 unwraps WSOL to native SOL on exit.`,
    '',
    '## 2. `explain` Flag & Zero-LLM Short-Circuit',
    '',
    '- `explain: false` (default): Skips LLM synthesis completely (`narrative.status: "SHORT_CIRCUITED"`, `model: null`, `$0.00` LLM cost).',
    '- Hard-gate verdicts (`BLOCK_RISK`, `NO_POOL`, `WAIT_STALE_NAV`): Always short-circuit at `$0.00` LLM cost even when `explain: true`.',
    '- `explain: true` on `EXECUTE` or `CAUTION`: Invokes bounded citation synthesis after stripping unvetted metadata (`gtVerified !== true`, `metadataQuarantined: true`) and enforces zero uncited digits.',
    '',
    '## 3. Live Mode vs. Recorded Replay Mode',
    '',
    '- `mode: "live"` (default): Queries live Solana JSON-RPC (`getAccountInfo`, `getTokenLargestAccounts`, `getTokenSupply`), independent issuer verification, Jupiter Swap V2 `/order`, and for xStocks the keyless Option A cascade (DIA Lumina v2 during US regular trading hours; Backed xStocks Public API v2 `/price-data` gated on `/system/status/{symbol}` during extended/overnight 24/5 and DIA fallback, emitting `UNVERIFIED_AGE` / `ISSUER_QUOTE_UNVERIFIED_AGE`). Hosted HTTP and MCP return `dataMode: "LIVE"` with `recordedAt: null`. By default `telemetry.market.status: "DISABLED"` produces an informational flag. For USDC pairs, a Jupiter execution price can still support a per-share comparison. A missing spread is unknown.',
    '- `mode: "replay"` (deprecated, scheduled for removal): Evaluates SHA-256 verified raw snapshots in `fixtures/replay/*.json` through the exact same `BigInt` math and deterministic policy rules with zero outbound network calls. Returns `dataMode: "RECORDED_REPLAY"` and a non-null `recordedAt` timestamp. `POST /api/v1/guard/solana` rejects `?mode=` query parameters with HTTP `400 INVALID_REQUEST` rather than falling back to live; pass `mode` in the JSON body only. Never represent `RECORDED_REPLAY` output as live market data.',
    '',
    '## 4. Safe-Route Policy Gate & HTTP 422 `POLICY_GATE_BLOCKED`',
    '',
    `- ${MARKET_POLICY}`,
    `- ${SWAP_EVIDENCE_POLICY}`,
    '',
    `\`POST ${base}/api/v1/swap/build\` re-checks scope and the deterministic guard verdict before returning any swap transaction:`,
    '',
    '- **Unsupported pairs/instruments (`SAME_MINT_PAIR`, `SETTLEMENT_TO_SETTLEMENT_PAIR`, `UNSUPPORTED_SETTLEMENT_ASSET`, `UNSUPPORTED_INSTRUMENT`)**: Always return **HTTP 422 `UNSUPPORTED_INSTRUMENT`** (`retryable: false`, `requiresCautionAck: false`) across all modes including `memo_only` (MCP `isError: true`).',
    '- **`mode: "swap_with_memo"` (default)**:',
    '  - `EXECUTE`: Successful builds return HTTP 200 with an unsigned Jupiter Swap V2 `/build` v0 transaction and optional Solana Memo v2 receipt (`carapace:v1|{verdict}|{auditHash16}|{slot}`).',
    '  - `CAUTION` or `WAIT_STALE_NAV`: If `safeRoute.allowed` is true, pass `acknowledgeCaution: true` after reviewing the warnings. Blocked swaps return **HTTP 422 `POLICY_GATE_BLOCKED`** even with acknowledgment.',
    '  - `BLOCK_RISK`, `NO_POOL`, or unverified identity (`UNVERIFIED_INSTRUMENT_IDENTITY`, `ISSUER_AUTHORITY_MISMATCH`): Always return **HTTP 422 `POLICY_GATE_BLOCKED`**, even when `acknowledgeCaution: true`.',
    '  - Critical upstream degradation or verification outage (`SOLANA_RPC_DEGRADED`, `JUPITER_QUOTE_TIMEOUT`, or `ISSUER_VERIFICATION_UNAVAILABLE`) without confirmed `BLOCK_RISK`/`NO_POOL`: Returns uncached **HTTP 503 `GUARD_UPSTREAM_DEGRADED`** (`retryable: true`, `Retry-After`) so callers retry cleanly.',
    `- **\`mode: "memo_only"\`**: Allowed on **any** verdict (including \`BLOCK_RISK\` and \`NO_POOL\`) for **eligible verified tokenized stock/ETF pairs** so agents and operators can anchor an immutable unsigned Memo v2 (\`${MEMO_PROGRAM_ID}\`) audit proof on Solana without executing a swap. Unsupported pairs still return HTTP 422 \`UNSUPPORTED_INSTRUMENT\`.`,
    '',
    '## 5. Replay attribution & Licensing',
    '',
    `- Data provided by CoinGecko (${COINGECKO_ATTRIBUTION_URL})`,
    `- On-chain data provided by GeckoTerminal (${GECKOTERMINAL_ATTRIBUTION_URL})`,
    `- Equity reference data provided by DIA Lumina (${DIA_LUMINA_ATTRIBUTION_URL})`,
    '- Open-core MIT license; zero custody; default Safe-Route fee `0 bps`.',
    '',
  ].join('\n');
}

export function buildAgentRegistration(baseUrl: string): AgentRegistration {
  const base = normalizeBaseUrl(baseUrl);
  const tools = getMcpToolDefinitions();

  const registration: AgentRegistration = {
    schemaVersion: '1.0.0',
    name: 'Carapace',
    version: '0.4.0',
    description:
      'Non-custodial pre-sign security for tokenized stocks and ETFs on Solana, scoped to verified tokenized stock/ETF pairs (USDC, USDT, WSOL), bounded citation middleware, and unsigned Jupiter Swap V2 Safe-Route + Memo v2 builder.',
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
