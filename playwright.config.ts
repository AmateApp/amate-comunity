import { defineConfig, devices } from '@playwright/test';
import { configureBlobTestEnv } from './tests/support/blob-api';
const useIsolatedDatabase = process.env.AMATE_E2E_ISOLATED === '1' || (!process.env.DATABASE_URL && !process.env.E2E_EXTERNAL_SERVER);
const url = process.env.WEB_URL ?? 'http://localhost:3000';
process.env.WEB_URL = url;
process.env.SCRIBA_SUBSCRIPTIONS_ENABLED ??= 'true';
process.env.AUTH_APPLE_ENABLED ??= 'true';
const appRuntime = 'http://127.0.0.1:13081';
Object.assign(process.env, { AMATE_APP_LOCAL: '1', AMATE_APP_ORIGIN: appRuntime, AMATE_APP_PORT: '13081', AMATE_APP_HOSTS: url });
if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Email E2E tests require disposable local services.');
const unconfiguredWeb = new URL(url);
unconfiguredWeb.port = '13083';
process.env.COLLABORATION_ALLOWED_ORIGINS = [url, unconfiguredWeb.origin].join(',');
process.env.MAIL_TEST_URL ??= 'http://127.0.0.1:8029';
process.env.RESEND_BASE_URL = process.env.MAIL_TEST_URL;
process.env.RESEND_API_KEY = 're_test_disposable';
configureBlobTestEnv('http://127.0.0.1:8030');
const base = defineConfig({
  testDir: './tests/e2e', timeout: 60000, expect: { timeout: 15000 },
  fullyParallel: false, retries: process.env.CI ? 1 : 0, workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { locale: 'es-ES', baseURL: url, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) } }],
  webServer: process.env.E2E_EXTERNAL_SERVER ? undefined : [
    { command: 'node apps/app-runtime/server.mjs', url: appRuntime + '/health', reuseExistingServer: false },
    { command: 'pnpm exec tsx tests/support/run-mail-api.ts', url: `${process.env.MAIL_TEST_URL}/health`, reuseExistingServer: false, timeout: 30000 },
    { command: process.env.CI ? 'pnpm --filter @amate/web start' : 'pnpm --filter @amate/web dev', env: { PORT: new URL(url).port || '3000' }, url: `${url}/api/health`, reuseExistingServer: !process.env.CI, timeout: 120000 },
    { command: 'pnpm --filter @amate/collab start', env: { PORT: '1234' }, url: 'http://localhost:1234/health', reuseExistingServer: !process.env.CI, timeout: 60000 },
  ],
});

export function isolatedBrowserConfig() {
  // Playwright reloads this config in workers after globalSetup has exported its temporary URL.
  process.env.AMATE_E2E_ISOLATED = '1';
  process.env.WEB_URL = 'http://localhost:3015';
  return defineConfig({
    ...base,
    globalSetup: './tests/support/e2e-environment.ts',
    webServer: undefined,
    use: { ...base.use, baseURL: process.env.WEB_URL, channel: 'chrome' },
  });
}
export default useIsolatedDatabase ? isolatedBrowserConfig() : base;
