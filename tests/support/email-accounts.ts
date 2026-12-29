import { createHash, randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { companionProfiles, documents, documentShares, getDb, user } from '../../packages/db/src';

const appUrl = process.env.WEB_URL ?? 'http://localhost:3000';
const origin = new URL(appUrl).origin;
export async function emailLink(request: APIRequestContext, email: string, pathname = '/activate') {
  const mailUrl = process.env.MAIL_TEST_URL;
  if (!mailUrl || !['localhost', '127.0.0.1'].includes(new URL(mailUrl).hostname)) throw new Error('Browser email tests require an owned loopback mail service, never a production inbox.');
  const response = await request.get(`${mailUrl}/messages?to=${encodeURIComponent(email)}`);
  expect(response.ok()).toBeTruthy();
  const messages = await response.json() as { text: string; from: string }[];
  const links = messages.flatMap(message => {
    expect(message.from).toBe('a·mate <noreply@amate.localhost>');
    return message.text.match(/https?:\/\/[^\s]+/g) ?? [];
  });
  const link = links.filter(link => new URL(link).pathname === pathname).at(-1);
  expect(link, `Expected ${pathname} email for the disposable recipient`).toBeTruthy();
  return new URL(link!);
}

export async function registerTestAccount(request: APIRequestContext, identity: { email: string; name: string; password: string }, state: 'returning' | 'new' = 'returning') {
  if (!['localhost', '127.0.0.1'].includes(new URL(appUrl).hostname)) throw new Error('Disposable email registration tests must not target production.');
  const headers = { Origin: origin, 'X-Forwarded-For': `198.51.100.${1 + createHash('sha256').update(identity.email).digest()[0] % 250}` };
  const registration = await request.post(`${origin}/api/account/register`, { headers, data: { email: identity.email } });
  expect(registration.ok(), await registration.text()).toBeTruthy();
  const link = await emailLink(request, identity.email);
  const activation = await request.post(`${origin}/api/account/activate`, { headers, data: { token: link.searchParams.get('token'), ...identity, confirmPassword: identity.password } });
  expect(activation.ok(), await activation.text()).toBeTruthy();
  expect(activation.headers()['set-cookie']).toBeUndefined();
  const login = await request.post(`${origin}/api/auth/sign-in/email`, { headers, data: { email: identity.email, password: identity.password } });
  expect(login.ok(), await login.text()).toBeTruthy();
  const session = await login.json() as { user: { id: string; email: string; name: string } };
  if (state === 'returning') {
    // Existing-member fixtures predate companion setup and keep the workspace's inference settings.
    if (!['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error('Returning-member fixtures require a local test database.');
    await getDb().update(companionProfiles).set({ setupWorkspaceId: null }).where(eq(companionProfiles.userId, session.user.id));
  }
  return session;
}

export async function acceptTestInvitation(request: APIRequestContext, email: string) {
  const link = await emailLink(request, email, '/invitation');
  const response = await request.post(`${origin}/api/account/accept-invitation`, { headers: { Origin: origin }, data: { token: link.searchParams.get('token') } });
  expect(response.ok(), await response.text()).toBeTruthy();
}

export async function joinTestWorkspace(owner: APIRequestContext, recipient: APIRequestContext, workspaceId: string) {
  const headers = { Origin: origin };
  const issued = await owner.post(origin + '/api/workspaces/' + workspaceId + '/pair', { headers, data: {} });
  expect(issued.ok(), await issued.text()).toBeTruthy();
  const { url, pin } = await issued.json();
  const session = await recipient.get(origin + '/api/auth/get-session');
  expect(session.ok()).toBeTruthy();
  const { user } = await session.json();
  const joined = await recipient.post(origin + '/api/account/pair', { headers, data: { userId: user.id, token: new URL(url).hash.slice(1), pin } });
  expect(joined.ok(), await joined.text()).toBeTruthy();
}

// Recreate an already accepted grant from before node sharing became member-only.
export async function seedLegacyDocumentShare(documentId: string, email: string, role: 'editor' | 'reader' | 'viewer') {
  if (!['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error('Historical grants require a local test database.');
  const db = getDb();
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
  const [person] = await db.select().from(user).where(eq(user.email, email));
  await db.insert(documentShares).values({ id: randomUUID(), documentId, workspaceId: doc.workspaceId, email, userId: person.id, role, createdBy: doc.createdBy });
}
