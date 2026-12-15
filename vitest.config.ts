import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['vitest', 'development', 'import', 'node', 'default'],
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.integration.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
  },
});
