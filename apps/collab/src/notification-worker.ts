import { SignJWT } from 'jose';

/** The existing Render process wakes a durable web outbox; it never receives mail credentials. */
export function startNotificationWorker() {
  const internal = process.env.AMATE_INTERNAL_WEB_URL;
  const value = internal ?? process.env.WEB_URL ?? process.env.COLLABORATION_ALLOWED_ORIGINS?.split(',')[0]?.trim();
  const secret = process.env.COLLABORATION_SECRET;
  if (!value || !secret) return () => {};
  let endpoint: URL;
  try {
    const origin = new URL(value);
    if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && (internal || ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) return () => {};
    endpoint = new URL('/api/notifications/dispatch', origin.origin);
  } catch { return () => {}; }
  let stopped = false, running = false;
  const controller = new AbortController();
  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setIssuer('amate-collab')
        .setSubject('notification-dispatcher').setAudience('amate-notifications').setIssuedAt().setExpirationTime('60s')
        .sign(new TextEncoder().encode(secret));
      const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]), redirect: 'error' });
      await response.body?.cancel();
      if (!response.ok && response.status !== 404) console.warn(JSON.stringify({ event: 'notification_dispatch_deferred', status: response.status }));
    } catch { if (!stopped) console.warn(JSON.stringify({ event: 'notification_dispatch_deferred' })); }
    finally { running = false; }
  }
  const initial = setTimeout(() => void tick(), 30_000); initial.unref();
  const timer = setInterval(() => void tick(), 15 * 60_000); timer.unref();
  return () => { stopped = true; clearTimeout(initial); clearInterval(timer); controller.abort(); };
}
