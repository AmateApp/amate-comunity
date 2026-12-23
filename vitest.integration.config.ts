import { defineConfig, mergeConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
const base = defineConfig({
  resolve: { alias: { '@amate/db/avatar': fileURLToPath(new URL('./packages/db/src/avatar.ts', import.meta.url)), '@amate/db/roles': fileURLToPath(new URL('./packages/db/src/roles.ts', import.meta.url)), '@amate/db': fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)), '@amate/editor/application': fileURLToPath(new URL('./packages/editor/src/application.ts', import.meta.url)), '@amate/editor': fileURLToPath(new URL('./packages/editor/src/index.ts', import.meta.url)), '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)) } },
  test: { include: ['tests/integration/**/*.test.ts'], fileParallelism: false, testTimeout: 30000, hookTimeout: 30000, environment: 'node' },
});

export const isolatedIntegration = mergeConfig(base, {
  test: {
    globalSetup: ['./tests/support/local-postgres.ts'],
    env: {
      DATABASE_URL: 'postgresql://amate:test_local_only@127.0.0.1:55433/amate_test',
      DATABASE_DIRECT_URL: 'postgresql://amate:test_local_only@127.0.0.1:55433/amate_test',
      DATABASE_MIGRATION_URL: '',
      REDIS_URL: '',
      BETTER_AUTH_URL: 'http://localhost:3000',
      BETTER_AUTH_SECRET: 'disposable_local_auth_secret_123456789012345678901234567890',
      COLLABORATION_SECRET: 'disposable_local_test_secret_123456789012345678901234567890',
    },
  },
});

// CI and explicitly supplied test databases use the real PostgreSQL suite.
export default process.env.DATABASE_URL ? base : isolatedIntegration;
