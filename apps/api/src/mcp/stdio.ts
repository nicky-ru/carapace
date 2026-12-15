import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createSolanaGuardServiceFromEnv, parseApiEnv } from '../env.js';
import { createCarapaceMcpServer } from './server.js';

async function main(): Promise<void> {
  const env = parseApiEnv(process.env);
  const service = createSolanaGuardServiceFromEnv(env);
  const server = createCarapaceMcpServer(service);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Carapace MCP stdio server failed: ${message}\n`);
  process.exit(1);
});
