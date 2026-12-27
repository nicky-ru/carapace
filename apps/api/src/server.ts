import { createCarapaceApp } from './app.js';
import {
  createSolanaGuardServiceFromEnv,
  parseApiEnv,
  resolveApiDataMode,
} from './env.js';

const env = parseApiEnv(process.env);
const service = createSolanaGuardServiceFromEnv(env);
const app = createCarapaceApp({ env, service });

const server = app.listen(env.PORT, () => {
  process.stdout.write(
    `Carapace API listening on ${env.PUBLIC_BASE_URL} (port ${env.PORT}, dataMode=${resolveApiDataMode(env)})\n`,
  );
});

function shutdown(signal: string): void {
  process.stdout.write(`Received ${signal}; closing Carapace API...\n`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
