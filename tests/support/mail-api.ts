import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

type Mail = { id: string; from: string; to: string | string[]; subject: string; text: string; html: string };
// Owned, loopback-only replacement for the external Resend HTTP service. The app
// uses the real SDK and its standard RESEND_BASE_URL option; no test delivery
// transport, mailbox endpoint, or auth bypass is included in the application.
export async function createMailApi(port = 8029) {
  const messages: Mail[] = [];
  const idempotency = new Map<string, { body: string; id: string }>();
  const server = createServer(async (request, response) => {
    const reply = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); };
    try {
      const url = new URL(request.url!, 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/health') return reply(200, { ready: true });
      if (request.method === 'GET' && url.pathname === '/usage') {
        if (request.headers.authorization !== 'Bearer re_test_disposable') return reply(401, { name: 'invalid_api_key', statusCode: 401 });
        // The disposable service has no provider quota; quota failures are exercised in unit tests.
        return reply(200, { object: 'usage', emails: { daily: { used: 0, limit: 100 }, monthly: { used: 0, limit: 3000 } } });
      }
      if (request.method === 'GET' && url.pathname === '/messages') {
        const to = url.searchParams.get('to');
        return reply(200, messages.filter(message => (Array.isArray(message.to) ? message.to : [message.to]).includes(to ?? '')));
      }
      if (request.method !== 'POST' || url.pathname !== '/emails') return reply(404, { message: 'Not found' });
      if (request.headers.authorization !== 'Bearer re_test_disposable') return reply(401, { name: 'invalid_api_key', statusCode: 401, message: 'Expected disposable test key' });
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString('utf8');
      const mail = JSON.parse(body) as Omit<Mail, 'id'>;
      const recipients = Array.isArray(mail.to) ? mail.to : [mail.to];
      if (mail.from !== 'a·mate <noreply@amate.localhost>' || recipients.some(email => !email.endsWith('@example.test'))) return reply(422, { name: 'validation_error', statusCode: 422, message: 'Only Amate disposable emails are allowed' });
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string') return reply(422, { name: 'invalid_idempotency_key', statusCode: 422, message: 'Missing idempotency key' });
      const previous = idempotency.get(key);
      if (previous) return previous.body === body ? reply(200, { id: previous.id }) : reply(409, { name: 'invalid_idempotent_request', statusCode: 409, message: 'Different payload' });
      const id = randomUUID(); messages.push({ ...mail, id }); idempotency.set(key, { id, body });
      reply(200, { id });
    } catch { reply(500, { name: 'application_error', statusCode: 500, message: 'Test mail service failed' }); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing local mail address');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
