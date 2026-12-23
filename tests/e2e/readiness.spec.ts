import { expect, test } from '@playwright/test';

test('the release probe returns the serving commit after checking the database', async ({ request }) => {
  const response = await request.get('/api/ready');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  const ready = await response.json();
  expect(ready.status).toBe('ready');
  expect(ready.deploymentCommit).toBe(process.env.VERCEL_GIT_COMMIT_SHA);
});
