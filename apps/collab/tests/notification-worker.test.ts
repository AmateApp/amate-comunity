import { afterEach, describe, expect, it, vi } from 'vitest';
import { jwtVerify } from 'jose';
import { startNotificationWorker } from '../src/notification-worker';
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
describe('notification outbox wakeup in the existing collaboration process', () => {
  it('signs a dedicated short-lived token, targets the configured web origin and stops timers on shutdown', async () => {
    vi.useFakeTimers(); vi.stubEnv('WEB_URL', 'http://localhost:3015/app');
    const secret = 'disposable_worker_test_secret_12345678901234567890'; vi.stubEnv('COLLABORATION_SECRET', secret);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ processed: 0 }));
    const stop = startNotificationWorker();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const [endpoint, init] = fetcher.mock.calls[0];
    expect(String(endpoint)).toBe('http://localhost:3015/api/notifications/dispatch');
    const token = new Headers(init?.headers).get('authorization')!.slice(7);
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { algorithms: ['HS256'], audience: 'amate-notifications', issuer: 'amate-collab', subject: 'notification-dispatcher' });
    expect(payload.exp! - payload.iat!).toBe(60);
    await expect(jwtVerify(token, new TextEncoder().encode(secret), { audience: 'amate-collab' })).rejects.toThrow();
    stop(); await vi.advanceTimersByTimeAsync(30 * 60_000); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects plaintext external origins and does no work without a configured endpoint', async () => {
    vi.useFakeTimers(); const fetcher = vi.spyOn(globalThis, 'fetch');
    vi.stubEnv('WEB_URL', 'http://external.example'); vi.stubEnv('COLLABORATION_SECRET', 'disposable_secret');
    const stop = startNotificationWorker(); await vi.advanceTimersByTimeAsync(3600_000); stop(); expect(fetcher).not.toHaveBeenCalled();
  });
});
