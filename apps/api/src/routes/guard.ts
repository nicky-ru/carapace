import {
  AssetCatalogSchema,
  SolanaGuardRequestSchema,
} from '@carapace/schemas';
import {
  GuardUpstreamDegradedError,
  ReplayFixtureNotFoundError,
  type SolanaGuardService,
  UnsupportedInstrumentError,
  hasTransientUpstreamDegradation,
} from '@carapace/solana-intel';
import { type Response, Router } from 'express';
import { z } from 'zod';
import {
  sendGuardUpstreamDegraded,
  sendUnsupportedInstrument,
} from '../errors.js';

const GUARD_CACHE_CONTROL = 'public, max-age=15, stale-while-revalidate=45';
const ModeQuerySchema = z.enum(['live', 'replay']);

function readSingleQueryString(
  value: unknown,
):
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof value === 'string') {
    return { ok: true, value };
  }
  return { ok: false };
}

function hasModeQueryParam(
  rawUrl: string,
  parsedQuery: Record<string, unknown>,
): boolean {
  if (Object.keys(parsedQuery).some((key) => key.toLowerCase() === 'mode')) {
    return true;
  }
  const queryStart = rawUrl.indexOf('?');
  if (queryStart === -1) {
    return false;
  }
  const rawQuery = rawUrl.slice(queryStart + 1);
  for (const key of new URLSearchParams(rawQuery).keys()) {
    if (key.toLowerCase() === 'mode') {
      return true;
    }
  }
  return false;
}

function parseOptionalIntQuery(
  raw: unknown,
):
  | { readonly ok: true; readonly value: number | undefined }
  | { readonly ok: false } {
  const single = readSingleQueryString(raw);
  if (!single.ok) {
    return { ok: false };
  }
  if (single.value === undefined) {
    return { ok: true, value: undefined };
  }
  const trimmed = single.value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false };
  }
  return { ok: true, value: Number.parseInt(trimmed, 10) };
}

function parseOptionalBooleanQuery(
  raw: unknown,
):
  | { readonly ok: true; readonly value: boolean | undefined }
  | { readonly ok: false } {
  const single = readSingleQueryString(raw);
  if (!single.ok) {
    return { ok: false };
  }
  if (single.value === undefined) {
    return { ok: true, value: undefined };
  }
  if (single.value === 'true') {
    return { ok: true, value: true };
  }
  if (single.value === 'false') {
    return { ok: true, value: false };
  }
  return { ok: false };
}

function parseGuardGetQuery(
  mintParam: string | undefined,
  query: Record<string, unknown>,
):
  | { readonly ok: true; readonly payload: Record<string, unknown> }
  | { readonly ok: false; readonly details: Record<string, unknown> } {
  const inputMint = readSingleQueryString(query.inputMint);
  const amountAtomic = readSingleQueryString(query.amountAtomic);
  const mode = readSingleQueryString(query.mode);
  const maxSlippageBps = parseOptionalIntQuery(query.maxSlippageBps);
  const explain = parseOptionalBooleanQuery(query.explain);

  const invalidFields: string[] = [];
  if (!inputMint.ok) invalidFields.push('inputMint');
  if (!amountAtomic.ok) invalidFields.push('amountAtomic');
  if (!mode.ok) invalidFields.push('mode');
  if (!maxSlippageBps.ok) invalidFields.push('maxSlippageBps');
  if (!explain.ok) invalidFields.push('explain');

  if (invalidFields.length > 0) {
    return {
      ok: false,
      details: { invalidQueryFields: invalidFields },
    };
  }

  const payload: Record<string, unknown> = {
    mint: mintParam,
  };
  if (inputMint.ok && inputMint.value !== undefined) {
    payload.inputMint = inputMint.value;
  }
  if (amountAtomic.ok && amountAtomic.value !== undefined) {
    payload.amountAtomic = amountAtomic.value;
  }
  if (mode.ok && mode.value !== undefined) {
    payload.mode = mode.value;
  }
  if (maxSlippageBps.ok && maxSlippageBps.value !== undefined) {
    payload.maxSlippageBps = maxSlippageBps.value;
  }
  if (explain.ok && explain.value !== undefined) {
    payload.explain = explain.value;
  }

  return { ok: true, payload };
}

function handleGuardError(error: unknown, res: Response): boolean {
  if (error instanceof UnsupportedInstrumentError) {
    sendUnsupportedInstrument(res, error);
    return true;
  }
  if (error instanceof GuardUpstreamDegradedError) {
    sendGuardUpstreamDegraded(res, error);
    return true;
  }
  if (error instanceof ReplayFixtureNotFoundError) {
    res.status(404).json({
      error: 'REPLAY_FIXTURE_NOT_FOUND',
      message: error.message,
    });
    return true;
  }
  return false;
}

export function createGuardRouter(service: SolanaGuardService): Router {
  const router = Router();

  router.get('/assets', async (_req, res) => {
    const catalog = await service.listStocks();
    res.set(
      'X-Registry-Status',
      catalog.stale ? 'stale' : catalog.partial ? 'partial' : 'complete',
    );
    if (catalog.asOf) res.set('X-Registry-As-Of', catalog.asOf);
    const stocks = catalog.items.map(({ mint, symbol, aliases }) => ({
      mint,
      symbol,
      aliases: [
        ...aliases,
        ...(symbol === 'NVDAx'
          ? ['NVIDIA']
          : symbol === 'TSLAx'
            ? ['Tesla']
            : []),
      ],
    }));
    res
      .set(
        'Cache-Control',
        catalog.stale || catalog.partial ? 'no-store' : 'public, max-age=300',
      )
      .json(AssetCatalogSchema.parse(stocks));
  });

  router.get('/presets', async (req, res, next) => {
    try {
      const modeQuery = readSingleQueryString(req.query.mode);
      if (!modeQuery.ok) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid mode query parameter',
          details: { field: 'mode' },
        });
        return;
      }

      let resolvedMode: 'live' | 'replay' | undefined;
      if (modeQuery.value !== undefined) {
        const parsedMode = ModeQuerySchema.safeParse(modeQuery.value);
        if (!parsedMode.success) {
          res.status(400).json({
            error: 'INVALID_REQUEST',
            message: 'Invalid mode query parameter',
            details: z.flattenError(parsedMode.error),
          });
          return;
        }
        resolvedMode = parsedMode.data;
      }

      const presets = await service.listPresets(resolvedMode);
      res.setHeader('Cache-Control', GUARD_CACHE_CONTROL);
      res.status(200).json(presets);
    } catch (error) {
      next(error);
    }
  });

  router.post('/guard/solana', async (req, res, next) => {
    try {
      if (
        hasModeQueryParam(
          req.originalUrl || req.url,
          req.query as Record<string, unknown>,
        )
      ) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message:
            'POST /api/v1/guard/solana does not accept the mode query parameter; pass mode in the JSON request body (replay mode is deprecated)',
          details: { field: 'mode', location: 'query' },
        });
        return;
      }

      const inputMintDefaulted = !(
        typeof req.body === 'object' &&
        req.body !== null &&
        'inputMint' in req.body &&
        req.body.inputMint !== undefined
      );
      const parsed = SolanaGuardRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid Solana guard request payload',
          details: z.flattenError(parsed.error),
        });
        return;
      }

      const response = await service.evaluateSolanaGuard(parsed.data, {
        inputMintDefaulted,
      });
      res.status(200).json(response);
    } catch (error) {
      if (handleGuardError(error, res)) {
        return;
      }
      next(error);
    }
  });

  router.get('/guard/solana/:mint', async (req, res, next) => {
    try {
      const queryResult = parseGuardGetQuery(
        req.params.mint,
        req.query as Record<string, unknown>,
      );
      if (!queryResult.ok) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid Solana guard query parameters',
          details: queryResult.details,
        });
        return;
      }

      const inputMintDefaulted = queryResult.payload.inputMint === undefined;
      const parsed = SolanaGuardRequestSchema.safeParse(queryResult.payload);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Invalid Solana guard request parameters',
          details: z.flattenError(parsed.error),
        });
        return;
      }

      const response = await service.evaluateSolanaGuard(parsed.data, {
        inputMintDefaulted,
      });
      res.setHeader(
        'Cache-Control',
        hasTransientUpstreamDegradation(response.reasonCodes)
          ? 'no-store'
          : GUARD_CACHE_CONTROL,
      );
      res.status(200).json(response);
    } catch (error) {
      if (handleGuardError(error, res)) {
        return;
      }
      next(error);
    }
  });

  return router;
}
