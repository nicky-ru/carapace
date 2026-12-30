import {
  INPUT_MINT_DESCRIPTION,
  SafeRouteBuildRequestSchema,
  SolanaGuardRequestSchema,
  SolanaMintSchema,
  getMcpToolDefinitions,
} from '@carapace/schemas';
import {
  GuardEvidenceMismatchError,
  GuardUpstreamDegradedError,
  PolicyGateBlockedError,
  PreSignSimulationFailedError,
  ReplayFixtureNotFoundError,
  ReplaySwapBlockedError,
  type SolanaGuardService,
  SwapFundingError,
  UnsupportedInstrumentError,
} from '@carapace/solana-intel';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  formatGuardUpstreamDegradedPayload,
  formatPolicyGateBlockedPayload,
  formatPreSignSimulationFailedPayload,
  formatSwapFundingErrorPayload,
  formatUnsupportedInstrumentPayload,
} from '../errors.js';

const McpGuardInputSchema = SolanaGuardRequestSchema.extend({
  inputMint: SolanaMintSchema.optional().describe(INPUT_MINT_DESCRIPTION),
});

function toJsonToolError(payload: Record<string, unknown>) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: payload,
  };
}

export function createCarapaceMcpServer(
  service: SolanaGuardService,
): McpServer {
  const server = new McpServer({
    name: 'carapace',
    version: '0.3.0',
  });

  const tools = getMcpToolDefinitions();
  const guardToolDef = tools.find(
    (tool) => tool.name === 'carapace_guard_solana',
  );
  const swapToolDef = tools.find(
    (tool) => tool.name === 'carapace_build_safe_swap',
  );

  server.registerTool(
    'carapace_guard_solana',
    {
      title: 'Carapace Guard for Solana Stocks and ETFs',
      description:
        guardToolDef?.description ??
        'Evaluate a tokenized stock or ETF trade on Solana.',
      inputSchema: McpGuardInputSchema,
      annotations: guardToolDef?.annotations ?? {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const result = await service.evaluateSolanaGuard(args);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(result),
            },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (error) {
        if (error instanceof UnsupportedInstrumentError) {
          return toJsonToolError(
            formatUnsupportedInstrumentPayload(error) as unknown as Record<
              string,
              unknown
            >,
          );
        }
        if (error instanceof GuardUpstreamDegradedError) {
          return toJsonToolError(formatGuardUpstreamDegradedPayload(error));
        }
        if (error instanceof ReplayFixtureNotFoundError) {
          return toJsonToolError({
            error: 'REPLAY_FIXTURE_NOT_FOUND',
            message: error.message,
          });
        }
        const message = error instanceof Error ? error.message : String(error);
        return toJsonToolError({
          error: 'GUARD_EVALUATION_FAILED',
          message,
        });
      }
    },
  );

  server.registerTool(
    'carapace_build_safe_swap',
    {
      title: 'Carapace Safe-Route for Solana Stocks and ETFs',
      description:
        swapToolDef?.description ??
        'Build unsigned Solana v0 or v1 Safe-Route swap or Memo v2 receipt for verified tokenized stocks and ETFs.',
      inputSchema: SafeRouteBuildRequestSchema,
      annotations: swapToolDef?.annotations ?? {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const result = await service.buildSafeRouteSwap(args);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(result),
            },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (error) {
        if (error instanceof UnsupportedInstrumentError) {
          return toJsonToolError(
            formatUnsupportedInstrumentPayload(error) as unknown as Record<
              string,
              unknown
            >,
          );
        }
        if (error instanceof GuardUpstreamDegradedError) {
          return toJsonToolError(formatGuardUpstreamDegradedPayload(error));
        }
        if (
          error instanceof ReplaySwapBlockedError ||
          error instanceof GuardEvidenceMismatchError
        ) {
          return toJsonToolError({ error: error.code, message: error.message });
        }
        if (error instanceof PolicyGateBlockedError) {
          return toJsonToolError(formatPolicyGateBlockedPayload(error));
        }
        if (error instanceof SwapFundingError) {
          return toJsonToolError(
            formatSwapFundingErrorPayload(error) as unknown as Record<
              string,
              unknown
            >,
          );
        }
        if (error instanceof PreSignSimulationFailedError) {
          return toJsonToolError(
            formatPreSignSimulationFailedPayload(error) as unknown as Record<
              string,
              unknown
            >,
          );
        }
        if (error instanceof ReplayFixtureNotFoundError) {
          return toJsonToolError({
            error: 'REPLAY_FIXTURE_NOT_FOUND',
            message: error.message,
          });
        }
        const message = error instanceof Error ? error.message : String(error);
        return toJsonToolError({
          error: 'SAFE_ROUTE_BUILD_FAILED',
          message,
        });
      }
    },
  );

  return server;
}
