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
  extractClientIp,
} from './rate-limit.js';
import { createDiscoveryRouter } from './routes/discovery.js';
import { createGuardRouter } from './routes/guard.js';
import { createSwapRouter } from './routes/swap.js';

const GUARD_RATE_LIMIT_PER_MIN = 30;
const SWAP_RATE_LIMIT_PER_MIN = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;

export interface CarapaceRateLimiters {
  readonly default?: IpRateLimiter;
  readonly mcp?: IpRateLimiter;
  readonly guard: IpRateLimiter;
  readonly swap: IpRateLimiter;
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

function resolveRateLimiters(
  rateLimiter: IpRateLimiter | Partial<CarapaceRateLimiters> | undefined,
  now: () => number,
): Required<CarapaceRateLimiters> {
  if (isIpRateLimiter(rateLimiter)) {
    return {
      guard: rateLimiter,
      swap: rateLimiter,
      default: rateLimiter,
      mcp: rateLimiter,
    };
  }

  const create = (maxRequests: number) =>
    createIpRateLimiter({ windowMs: RATE_LIMIT_WINDOW_MS, maxRequests, now });
  return {
    guard: rateLimiter?.guard ?? create(GUARD_RATE_LIMIT_PER_MIN),
    swap: rateLimiter?.swap ?? create(SWAP_RATE_LIMIT_PER_MIN),
    default: rateLimiter?.default ?? create(60),
    mcp: rateLimiter?.mcp ?? create(30),
  };
}

function createApiRateLimit(
  limiters: Required<CarapaceRateLimiters>,
): RequestHandler {
  const guard = limiters.guard.middleware();
  const swap = limiters.swap.middleware();
  const fallback = limiters.default.middleware();
  return (req, res, next) => {
    // Match Express's case-insensitive mount paths, excluding the query string.
    const [, group, action] = req.path.toLowerCase().split('/');
    if (group === 'guard' || group === 'presets') return guard(req, res, next);
    if (group === 'swap' && (action === 'build' || action === 'broadcast')) {
      return swap(req, res, next);
    }
    return fallback(req, res, next);
  };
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
  const limiters = resolveRateLimiters(options.rateLimiter, now);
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
      version: '0.1.0',
      chain: 'solana',
      dataMode: resolveApiDataMode(env),
      timestamp: new Date(now()).toISOString(),
    });
  });

  app.use('/', createDiscoveryRouter(env.PUBLIC_BASE_URL));

  app.use(
    '/api/v1',
    createApiRateLimit(limiters),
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

  app.post(
    '/mcp',
    limiters.mcp.middleware(),
    parseJson,
    async (req, res, next) => {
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
    },
  );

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
