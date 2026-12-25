import {
  FREE_PASS_PAYMENT_GATE,
  type PaymentGatePort,
} from '@carapace/agent-core';
import type { SolanaGuardService } from '@carapace/solana-intel';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from 'express';
import { type RateLimitInfo, rateLimit } from 'express-rate-limit';
import {
  type ApiEnv,
  createSolanaGuardServiceFromEnv,
  parseApiEnv,
  resolveApiDataMode,
} from './env.js';
import { createCarapaceMcpServer } from './mcp/server.js';
import {
  type IpRateLimiter,
  createIpRateLimiter,
  createWindowStore,
  extractClientIp,
} from './rate-limit.js';
import { createDiscoveryRouter } from './routes/discovery.js';
import { createGuardRouter } from './routes/guard.js';
import { createSwapRouter } from './routes/swap.js';

const GUARD_RATE_LIMIT_PER_MIN = 30;
const SWAP_RATE_LIMIT_PER_MIN = 10;
const STATUS_RATE_LIMIT_PER_MIN = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;

export interface CarapaceRateLimiters {
  readonly default?: IpRateLimiter;
  readonly mcp?: IpRateLimiter;
  readonly guard: IpRateLimiter;
  readonly swap: IpRateLimiter;
  readonly status?: IpRateLimiter;
}

export interface CreateCarapaceAppOptions {
  readonly env?: ApiEnv;
  readonly service?: SolanaGuardService;
  readonly rateLimiter?: IpRateLimiter | Partial<CarapaceRateLimiters>;
  readonly paymentGate?: PaymentGatePort;
  readonly now?: () => number;
}

function isIpRateLimiter(value: unknown): value is IpRateLimiter {
  return (
    value !== null &&
    typeof value === 'object' &&
    'consume' in value &&
    typeof value.consume === 'function' &&
    'middleware' in value &&
    typeof value.middleware === 'function'
  );
}

const quotas = {
  guard: GUARD_RATE_LIMIT_PER_MIN,
  swap: SWAP_RATE_LIMIT_PER_MIN,
  status: STATUS_RATE_LIMIT_PER_MIN,
  default: 30,
};

function quotaGroup(path: string): keyof typeof quotas {
  const [, group, action] = path.toLowerCase().split('/');
  if (group === 'guard' || group === 'presets') return 'guard';
  if (group === 'swap' && (action === 'build' || action === 'broadcast'))
    return 'swap';
  if (group === 'swap' && action === 'status') return 'status';
  return 'default';
}

function createCorsMiddleware(): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After',
    );

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

function createErrorHandler(): ErrorRequestHandler {
  return (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const errMeta = err as { type?: unknown; status?: unknown };
    if (errMeta.type === 'entity.too.large' || errMeta.status === 413) {
      res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds 64kb limit',
      });
      return;
    }

    if (err instanceof SyntaxError && errMeta.status === 400) {
      res.status(400).json({
        error: 'INVALID_JSON',
        message: 'Malformed JSON request body',
      });
      return;
    }

    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
  };
}

export function createCarapaceApp(
  options: CreateCarapaceAppOptions = {},
): Express {
  const env = options.env ?? parseApiEnv(process.env);
  const service = options.service ?? createSolanaGuardServiceFromEnv(env);
  const now = options.now ?? (() => Date.now());
  const custom = options.rateLimiter;
  const overrides = isIpRateLimiter(custom)
    ? {
        guard: custom,
        swap: custom,
        status: custom,
        default: custom,
        mcp: custom,
      }
    : custom;
  const mcp = overrides?.mcp ?? createIpRateLimiter({ maxRequests: 30, now });
  const injected = {
    guard: overrides?.guard?.middleware(),
    swap: overrides?.swap?.middleware(),
    status: overrides?.status?.middleware(),
    default: overrides?.default?.middleware(),
  };
  const applyOverride: RequestHandler = (req, res, next) => {
    const middleware = injected[quotaGroup(req.path)];
    if (middleware) return middleware(req, res, next);
    next();
  };
  const paymentGate = options.paymentGate ?? FREE_PASS_PAYMENT_GATE;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  app.use(createCorsMiddleware());
  const parseJson = express.json({ limit: '64kb' });

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'carapace-api',
      version: '0.2.0',
      chain: 'solana',
      dataMode: resolveApiDataMode(env),
      timestamp: new Date(now()).toISOString(),
    });
  });

  app.use('/', createDiscoveryRouter(env.PUBLIC_BASE_URL));

  app.use(
    '/api/v1',
    applyOverride,
    rateLimit({
      windowMs: RATE_LIMIT_WINDOW_MS,
      store: createWindowStore(now, RATE_LIMIT_WINDOW_MS),
      skip: (req) => Boolean(injected[quotaGroup(req.path)]),
      keyGenerator: (req) => `${quotaGroup(req.path)}:${extractClientIp(req)}`,
      limit: (req) => quotas[quotaGroup(req.path)],
      legacyHeaders: true,
      standardHeaders: false,
      handler(req, res) {
        const { resetTime } = (req as typeof req & { rateLimit: RateLimitInfo })
          .rateLimit;
        const retryAfterSeconds = resetTime
          ? Math.max(1, Math.ceil((resetTime.getTime() - now()) / 1000))
          : 60;
        res.setHeader('Retry-After', String(retryAfterSeconds));
        res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message: `Rate limit exceeded. Retry after ${retryAfterSeconds}s.`,
          retryAfterSeconds,
        });
      },
    }),
    parseJson,
    async (req, res, next) => {
      try {
        const gateDecision = await paymentGate.authorize({
          route: req.originalUrl,
          clientIp: extractClientIp(req),
        });
        if (!gateDecision.allowed) {
          res.status(403).json({
            error: 'ACCESS_DENIED',
            message: 'Access denied by policy gate',
          });
          return;
        }
        next();
      } catch (error) {
        next(error);
      }
    },
  );

  app.use('/api/v1', createGuardRouter(service));
  app.use(
    '/api/v1/swap',
    createSwapRouter(service, { rpcUrl: env.SOLANA_RPC_URL }),
  );

  app.post('/mcp', mcp.middleware(), parseJson, async (req, res, next) => {
    const mcpServer = createCarapaceMcpServer(service);
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        next(error);
      }
    }
  });

  app.all('/mcp', (_req, res) => {
    res.setHeader('Allow', 'POST');
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed.',
      },
      id: null,
    });
  });

  app.use((_req, res) => {
    res.status(404).json({
      error: 'NOT_FOUND',
      message: 'Route not found',
    });
  });

  app.use(createErrorHandler());

  return app;
}
