import js from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config(
  { ignores: ['apps/mobile/src-tauri/target/**', 'apps/mobile/src-tauri/gen/**', '.local/**', 'infra/aws/cdk.out/**', '**/node_modules/**', '**/.next/**', '**/dist/**', '**/*.d.ts', '**/migrations/**', 'playwright-report/**', 'test-results/**', 'apps/web/public/application-engine/**', 'apps/web/public/offline/reader.js', 'apps/web/public/offline/storage.js', 'apps/web/public/sw.js'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  { languageOptions: { globals: { process: 'readonly', Buffer: 'readonly', console: 'readonly', crypto: 'readonly', window: 'readonly', document: 'readonly', fetch: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', Headers: 'readonly', Request: 'readonly', Response: 'readonly', AbortSignal: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly', navigator: 'readonly', localStorage: 'readonly', indexedDB: 'readonly', HTMLElement: 'readonly', File: 'readonly', FileReader: 'readonly', Blob: 'readonly', alert: 'readonly', confirm: 'readonly' } }, rules: { '@typescript-eslint/no-explicit-any': 'error', '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }], 'no-undef': 'off' } },
);
