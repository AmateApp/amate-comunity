import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderEmail, sendEmail } from '../email';

const message = { to: 'delivered@resend.dev', subject: 'Activa tu cuenta', title: 'Amate & tú', description: 'Te invitaron a <script>robar()</script>.', action: 'Crear contraseña', url: 'https://app.amate.example/activate?token=disposable&source=email', expiry: 'Vence en una hora.', idempotencyKey: 'account-activation/disposable' };
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });
describe('correo transaccional de Amate', () => {
  it('usa el remitente solicitado, incluye texto simple y escapa el contenido del espacio', () => {
    const rendered = renderEmail(message);
    expect(rendered.from).toBe('a·mate <noreply@amate.localhost>');
    expect(rendered.html).toContain('&lt;script&gt;robar()&lt;/script&gt;');
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.text).toContain(message.url);
    expect(rendered.html).toContain('lang="es"');
  });
  it('envía con el SDK real y usa la misma clave de idempotencia al reintentar un límite de Resend', async () => {
    vi.stubEnv('MAIL_FROM', 'sender@example.test'); vi.stubEnv('RESEND_API_KEY', 're_disposable_test_key'); vi.stubEnv('NODE_ENV', 'production');
    vi.useFakeTimers();
    const transport = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ name: 'rate_limit_exceeded', statusCode: 429, message: 'Limited' }), { status: 429 }))
      .mockResolvedValueOnce(Response.json({ id: 'accepted-email-id' }));
    vi.stubGlobal('fetch', transport);
    const sending = sendEmail(message); await vi.runAllTimersAsync(); await sending;
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [, options] of transport.mock.calls) {
      const headers = new Headers(options.headers);
      expect(headers.get('Idempotency-Key')).toBe(message.idempotencyKey);
      const { from, html, attachments } = JSON.parse(options.body);
      expect(from).toBe('sender@example.test');
      expect(attachments).toHaveLength(2);
      for (const attachment of attachments) {
        expect(html).toContain('src="cid:' + attachment.content_id + '"');
        expect(Buffer.from(attachment.content, 'base64').subarray(1, 4).toString()).toBe('PNG');
      }
    }
  });
  it('rechaza un error permanente sin exponer datos privados ni afirmar que el correo se envió', async () => {
    vi.stubEnv('MAIL_FROM', 'sender@example.test'); vi.stubEnv('RESEND_API_KEY', 're_disposable_test_key'); vi.stubEnv('NODE_ENV', 'production');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const transport = vi.fn().mockResolvedValue(new Response(JSON.stringify({ name: 'invalid_access', statusCode: 403, message: 'Private recipient@example.test' }), { status: 403 }));
    vi.stubGlobal('fetch', transport);
    await expect(sendEmail(message)).rejects.toMatchObject({ code: 'email_unavailable', status: 503 });
    expect(transport).toHaveBeenCalledTimes(1); expect(JSON.stringify(log.mock.calls)).not.toContain('recipient@example.test');
  });
});
