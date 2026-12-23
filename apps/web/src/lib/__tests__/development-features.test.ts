import { afterEach, expect, it, vi } from 'vitest';
import { appleSignInEnabled, scribaSubscriptionsEnabled } from '../development-features';

afterEach(() => vi.unstubAllEnvs());

it.each(['development', 'production'] as const)('uses the %s defaults and applies each override independently', env => {
  vi.stubEnv('NODE_ENV', env);
  vi.stubEnv('AUTH_APPLE_ENABLED', undefined);
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', undefined);
  expect(appleSignInEnabled()).toBe(env === 'development');
  expect(scribaSubscriptionsEnabled()).toBe(true);
  vi.stubEnv('AUTH_APPLE_ENABLED', 'false');
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'true');
  expect(appleSignInEnabled()).toBe(false);
  expect(scribaSubscriptionsEnabled()).toBe(true);
  vi.stubEnv('AUTH_APPLE_ENABLED', 'true');
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'false');
  expect(appleSignInEnabled()).toBe(true);
  expect(scribaSubscriptionsEnabled()).toBe(false);
});
