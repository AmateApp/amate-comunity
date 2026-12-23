import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { closeDb, getDb, user, workspaceMembers, workspaces } from '@amate/db';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { authenticatorCode } from '../support/authenticator';

const origin = 'https://account-test.example.test';
const destination = `/help/${randomUUID()}/docs/${randomUUID()}#comentarios`;
const ids: string[] = [];
let address = 20;
let auth: ReturnType<typeof import('../../apps/web/src/lib/auth')['getAuth']>;

beforeAll(async () => {
  const db = process.env.DATABASE_URL;
  if (!db || !['localhost', '127.0.0.1'].includes(new URL(db).hostname)) {
    throw new Error('Social authentication tests require a disposable local PostgreSQL database.');
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  vi.stubEnv('BETTER_AUTH_URL', origin);
  vi.stubEnv('AUTH_APPLE_ENABLED', 'true');
  vi.stubEnv('AUTH_GOOGLE_CLIENT_ID', 'amate-google-test');
  vi.stubEnv('AUTH_GOOGLE_CLIENT_SECRET', 'disposable-secret');
  vi.stubEnv('AUTH_APPLE_CLIENT_ID', 'amate-apple-test');
  vi.stubEnv('AUTH_APPLE_TEAM_ID', 'DISPOSABLE');
  vi.stubEnv('AUTH_APPLE_KEY_ID', 'TESTKEY');
  vi.stubEnv('AUTH_APPLE_PRIVATE_KEY', privateKey.replaceAll('\n', '\\n'));
  const { getAuth } = await import('../../apps/web/src/lib/auth');
  auth = getAuth();
});

afterAll(async () => {
  if (ids.length) {
    await getDb().delete(workspaces).where(inArray(workspaces.createdBy, ids));
    await getDb().delete(user).where(inArray(user.id, ids));
  }
  await closeDb();
  vi.unstubAllEnvs();
});

function browser() {
  const cookies = new Map<string, string>();
  function store(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(';');
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!value || header.includes('Max-Age=0')) cookies.delete(name);
      else cookies.set(name, value);
    }
  }
  function request(path: string, method = 'GET', body?: object | URLSearchParams, requestOrigin = origin) {
    const headers = new Headers({ Origin: requestOrigin, Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      'X-Forwarded-For': `192.0.2.${address++}`, 'Accept-Language': 'es' });
    if (body && !(body instanceof URLSearchParams)) headers.set('Content-Type', 'application/json');
    return new Request(new URL(path, origin), {
      method, headers, body: body instanceof URLSearchParams ? body : body && JSON.stringify(body),
    });
  }
  return {
    request, store,
    async auth(path: string, body?: object | URLSearchParams, requestOrigin?: string) {
      const response = await auth.handler(request(`/api/auth/${path}`, body ? 'POST' : 'GET', body, requestOrigin));
      store(response);
      return response;
    },
  };
}

it('omits Apple from sign-in and Better Auth even with valid credentials when disabled', async () => {
  const { signInProviders, socialProviders } = await import('../../apps/web/src/lib/social-auth');
  vi.stubEnv('AUTH_APPLE_ENABLED', 'false');
  try {
    expect(signInProviders()).toEqual({ google: true });
    expect(Object.keys(socialProviders())).toEqual(['google']);
  } finally {
    vi.stubEnv('AUTH_APPLE_ENABLED', 'true');
  }
});

it.each(['google', 'apple'] as const)('%s registration creates a verified account and subsequent login requires MFA', async providerId => {
  const context = await auth.$context;
  const provider = context.socialProviders.find(provider => provider.id === providerId)!;
  expect(provider).toBeDefined();
  if (providerId === 'apple') {
    const secret = provider.options!.clientSecret!;
    expect(decodeProtectedHeader(secret)).toMatchObject({ alg: 'ES256', kid: 'TESTKEY' });
    expect(decodeJwt(secret)).toMatchObject({ sub: 'amate-apple-test', iss: 'DISPOSABLE', aud: 'https://appleid.apple.com' });
  }
  const subject = randomUUID();
  const email = `${providerId}-${subject}@example.test`;
  const exchange = vi.spyOn(provider, 'validateAuthorizationCode').mockResolvedValue({ accessToken: 'disposable-access' });
  const profile = vi.spyOn(provider, 'getUserInfo').mockResolvedValue({
    user: { name: 'Persona temporal', email, emailVerified: true },
    data: { sub: subject, email, email_verified: true },
  });
  async function signIn(client: ReturnType<typeof browser>) {
    const start = await client.auth('sign-in/social', { provider: providerId, callbackURL: destination });
    expect(start.status).toBe(200);
    const target = new URL((await start.json()).url);
    expect(target.hostname).toBe(providerId === 'google' ? 'accounts.google.com' : 'appleid.apple.com');
    const params = new URLSearchParams({ state: target.searchParams.get('state')!, code: 'disposable-code' });
    if (providerId === 'apple') {
      const post = await client.auth('callback/apple', params, 'https://appleid.apple.com');
      expect(post.status).toBe(302);
      const callback = new URL(post.headers.get('location')!, origin);
      expect(callback.origin).toBe(origin);
      return client.auth(`callback/apple${callback.search}`);
    }
    return client.auth(`callback/google?${params}`);
  }
  try {
    const first = browser();
    const denied = await signIn(browser());
    expect(new URL(denied.headers.get('location')!, origin).pathname).toBe('/api/auth/error');
    // Bootstrap locally before using an existing account over HTTPS.
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3180');
    const registration = await signIn(first);
    vi.stubEnv('BETTER_AUTH_URL', origin);
    expect(registration.status).toBe(302);
    const target = new URL(registration.headers.get('location')!, origin);
    expect(target.pathname + target.hash).toBe(destination);
    const [identity] = await getDb().select().from(user).where(eq(user.email, email));
    expect(identity.emailVerified).toBe(true);
    ids.push(identity.id);
    const memberships = await getDb().select().from(workspaceMembers)
      .where(and(eq(workspaceMembers.userId, identity.id), eq(workspaceMembers.role, 'admin')));
    expect(memberships).toHaveLength(1);

    const setup = await first.auth('two-factor/enable', {});
    expect(setup.status).toBe(200);
    const { totpURI, backupCodes } = await setup.json();
    const secret = new URL(totpURI).searchParams.get('secret')!;
    expect((await first.auth('two-factor/verify-totp', { code: authenticatorCode(secret) })).status).toBe(200);

    const returning = browser();
    const callback = await signIn(returning);
    expect(callback.status).toBe(302);
    const challenge = new URL(callback.headers.get('location')!, origin);
    expect(challenge.pathname).toBe('/two-factor');
    expect(challenge.searchParams.get('returnTo')).toBe(destination);
    expect(await (await returning.auth('get-session')).json()).toBeNull();
    expect((await returning.auth('two-factor/verify-backup-code', { code: backupCodes[0] })).status).toBe(200);
    expect(await (await returning.auth('get-session')).json()).toMatchObject({ user: { id: identity.id, twoFactorEnabled: true } });

    const { DELETE } = await import('../../apps/web/src/app/api/account/mfa/route');
    expect((await returning.auth('two-factor/disable', {})).status).toBe(404);
    expect((await DELETE(returning.request('/api/account/mfa', 'DELETE', { code: backupCodes[0] }))).status).toBe(400);
    const disabled = await DELETE(returning.request('/api/account/mfa', 'DELETE', { code: backupCodes[1] }));
    expect(disabled.status).toBe(204);
    returning.store(disabled);
    expect(await (await returning.auth('get-session')).json()).toMatchObject({ user: { id: identity.id, twoFactorEnabled: false } });
  } finally {
    exchange.mockRestore();
    profile.mockRestore();
  }
});
