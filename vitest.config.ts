import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: { '@amate/db/avatar': fileURLToPath(new URL('./packages/db/src/avatar.ts', import.meta.url)), '@amate/db/roles': fileURLToPath(new URL('./packages/db/src/roles.ts', import.meta.url)), '@amate/db': fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)), '@amate/editor/application': fileURLToPath(new URL('./packages/editor/src/application.ts', import.meta.url)), '@amate/editor': fileURLToPath(new URL('./packages/editor/src/index.ts', import.meta.url)), '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)) } },
  test: { include: ['packages/**/*.test.ts', 'tests/unit/**/*.test.ts', 'apps/web/src/lib/__tests__/*.test.ts', 'apps/collab/tests/**/*.test.ts'], exclude: ['**/node_modules/**'], environment: 'node' },
});
