import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountActivations, closeDb, getDb, getPool, serverMail } from '../../packages/db/src/index';
import { mailConfiguration, mailSetupState, serverMailStatus } from '../../apps/web/src/lib/server-mail';
import { requestRegistration } from '../../apps/web/src/lib/account-emails';
import { appUrl } from '../../apps/web/src/lib/app-url';
import { POST } from '../../apps/web/src/app/api/setup/mail/route';

const native = vi.hoisted(() => vi.fn());
vi.mock('../../apps/web/src/lib/mail-transport', () => ({ sendNativeMail: native }));

const send = vi.fn();
const origin = new URL(appUrl).origin;
let recipient: string;
const from = 'sender@example.test';
const smtp = { provider: 'smtp', host: 'smtp.example.test', port: 587, secure: false, from, user: 'operator', password: 'temporary_password' };
const resend = { provider: 'resend', key: 're_disposable_secret', from };
const call = (code: string, connection: unknown = resend, source = origin) => POST(new Request(origin + '/api/setup/mail', {
  method: 'POST', headers: { origin: source, 'content-type': 'application/json', 'x-forwarded-for': randomUUID() },
  body: JSON.stringify({ connection, code, recipient }),
}));
async function issue() {
  const sql = await readFile('deploy/server/mail-code.sql', 'utf8');
  return (await getPool().query<{ code: string }>(sql)).rows[0].code;
}

beforeAll(async () => {
  const connection = process.env.DATABASE_URL;
  if (!connection || !['localhost', '127.0.0.1'].includes(new URL(connection).hostname)
    || (await getDb().select({ id: serverMail.id }).from(serverMail)).length) {
    throw new Error('Email setup tests require an isolated local PostgreSQL database with empty settings.');
  }
});
beforeEach(() => {
  recipient = 'setup-' + randomUUID() + '@example.test';
  for (const key of ['MAIL_FROM', 'AMATE_MAIL_PROVIDER', 'SMTP_URL', 'RESEND_API_KEY']) vi.stubEnv(key, '');
  vi.stubEnv('AMATE_EDITION', 'community');
  vi.stubEnv('AMATE_MODE', 'production');
  vi.stubEnv('BETTER_AUTH_SECRET', 'temporary_isolated_test_secret_' + randomUUID());
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000');
  send.mockReset().mockImplementation(async () => Response.json({ id: randomUUID() }));
  native.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('fetch', send);
});
afterEach(async () => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  await getDb().delete(serverMail).where(eq(serverMail.id, 1));
  await getDb().delete(accountActivations).where(eq(accountActivations.email, recipient));
});
afterAll(closeDb);

describe('Amate Server mail setup', () => {
  it('routes development to Mailpit even with real provider options and refuses configuration', async () => {
    vi.stubEnv('AMATE_MODE', 'development'); vi.stubEnv('MAIL_FROM', from);
    vi.stubEnv('RESEND_API_KEY', resend.key); vi.stubEnv('SMTP_URL', 'smtps://smtp.example.test');
    expect(await mailSetupState()).toBe('development');
    expect(await serverMailStatus()).toEqual({ state: 'development', provider: null, from: null });
    expect((await call(await issue())).status).toBe(409);
    await requestRegistration(recipient);
    expect(native).toHaveBeenCalledWith(expect.objectContaining({ to: recipient }), expect.objectContaining({ smtp: 'smtp://mail:1025' }));
    expect(send).not.toHaveBeenCalled();
  });

  it('requires configuration by default and rejects implicit Mailpit, foreign origins and expired or superseded codes', async () => {
    vi.stubEnv('AMATE_MODE', undefined); vi.stubEnv('MAIL_FROM', from); vi.stubEnv('SMTP_URL', 'smtp://mail:1025');
    expect(await mailSetupState()).toBe('missing');
    expect(await serverMailStatus()).toEqual({ state: 'missing', provider: null, from: null });
    await expect(requestRegistration(recipient)).rejects.toMatchObject({ status: 503 });
    expect(await getDb().select().from(accountActivations).where(eq(accountActivations.email, recipient))).toHaveLength(0);
    const old = await issue(), code = await issue();
    expect((await call(old)).status).toBe(403);
    expect((await call(code, smtp, 'https://foreign.example')).status).toBe(403);
    expect((await call(code, { ...smtp, host: 'mail' })).status).toBe(400);
    expect((await call(code, { ...smtp, password: '' })).status).toBe(400);
    await getDb().update(serverMail).set({ expiresAt: new Date(0) }).where(eq(serverMail.id, 1));
    expect((await call(code, smtp)).status).toBe(403);
    expect(send).not.toHaveBeenCalled(); expect(native).not.toHaveBeenCalled();
  });

  it('allows a single concurrent claim, encrypts the key and uses the selected sender for activation', async () => {
    const code = await issue();
    const responses = await Promise.all([call(code), call(code)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 403]);
    expect(await responses.find(r => r.ok)!.json()).toEqual({ success: true });
    expect(send).toHaveBeenCalledOnce();
    const [saved] = await getDb().select().from(serverMail);
    expect(saved).toMatchObject({ setupHash: null, expiresAt: null });
    expect(saved.credentials).toBeTruthy();
    expect(saved.credentials).not.toContain(resend.key);
    expect(await mailSetupState()).toBe('configured');
    await requestRegistration(recipient);
    expect(send).toHaveBeenCalledTimes(2);
    const options = send.mock.calls[1][1];
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer ' + resend.key);
    expect(JSON.parse(options.body)).toMatchObject({ from, to: recipient, text: expect.stringContaining('/activate?token=') });
    vi.stubEnv('AMATE_MODE', 'development');
    expect(await mailConfiguration()).toMatchObject({ provider: 'smtp', smtp: 'smtp://mail:1025' });
  });

  it('preserves a working configuration if a test fails and accepts a corrected SMTP setup with the same code', async () => {
    expect((await call(await issue())).status).toBe(200);
    const code = await issue();
    native.mockRejectedValueOnce(new Error(smtp.password));
    const error = await call(code, smtp);
    expect(error.status).toBe(422);
    expect(await error.text()).not.toContain(smtp.password);
    expect(await mailConfiguration()).toEqual(resend);
    expect(await serverMailStatus()).toEqual({ state: 'configured', provider: 'resend', from });
    expect((await call(code, smtp)).status).toBe(200);
    expect(await serverMailStatus()).toEqual({ state: 'configured', provider: 'smtp', from });
    expect((await call(code, smtp)).status).toBe(403);
    await requestRegistration(recipient);
    expect(native).toHaveBeenLastCalledWith(expect.objectContaining({ from, to: recipient }), expect.objectContaining({
      provider: 'smtp', smtp: expect.objectContaining({ host: smtp.host, port: 587, requireTLS: true, secure: false, auth: { user: smtp.user, pass: smtp.password } }),
    }));
    const [saved] = await getDb().select().from(serverMail);
    expect(saved.credentials).not.toContain(smtp.password);
  });

  it('uses a valid environment configuration ahead of the database and rejects insecure SMTP overrides', async () => {
    vi.stubEnv('AMATE_MAIL_PROVIDER', 'smtp');
    vi.stubEnv('MAIL_FROM', 'Amate <' + from + '>');
    vi.stubEnv('SMTP_URL', 'smtp://smtp.example.test:587?ignoreTLS=true');
    expect(await mailConfiguration()).toBeNull();
    vi.stubEnv('SMTP_URL', 'smtps://operator:secret%40example@smtp.example.test:465');
    expect(await mailSetupState()).toBe('environment');
    expect(await serverMailStatus()).toEqual({ state: 'environment', provider: 'smtp', from: 'Amate <' + from + '>' });
    expect(await mailConfiguration()).toMatchObject({ smtp: { port: 465, secure: true, auth: { user: 'operator', pass: 'secret@example' } } });
    expect((await call(await issue())).status).toBe(409);
    vi.stubEnv('AMATE_MAIL_PROVIDER', 'resend'); vi.stubEnv('RESEND_API_KEY', resend.key);
    expect(await mailConfiguration()).toMatchObject({ provider: 'resend', key: resend.key });
    expect(send).not.toHaveBeenCalled();
  });
});
