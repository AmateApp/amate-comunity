import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';
const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async actual => ({ ...await actual<typeof import('../../../../../packages/db/src/index')>(), getDb: () => store.db }));
import { comments } from '../comments';
import { tasks } from '../document-tasks';
import { notificationService as inbox } from '../notifications';
import { dispatchNotificationEmails } from '../notification-delivery';
import { POST as dispatchRoute } from '../../app/api/notifications/dispatch/route';
import { SignJWT } from 'jose';
import type { Actor } from '../service';

const pg = new PGlite(), db = drizzle(pg, { schema }); store.db = db;
const owner: Actor = { userId: randomUUID() }, reader: Actor = { userId: randomUUID() }, outsider: Actor = { userId: randomUUID() };
let workspaceId: string, documentId: string, agent: Actor;
const preferences = (actor = reader, emailMentions = true, emailAgentMentions = false) => inbox.savePreferences(actor, { emailMentions, emailAgentMentions, locale: 'en' });
const post = (actor = owner, key = `user:${reader.userId}`, name = 'Rita', id = randomUUID()) => comments.create(actor, documentId, { id, body: `@${name} una idea`, mentions: [{ key, start: 0, end: name.length + 1 }] });
const usage = { object: 'usage', emails: { daily: { used: 0, limit: 100 }, monthly: { used: 0, limit: 3000 } } };
function mailMock(sendStatus = 200, quota = usage) {
  vi.stubEnv('RESEND_API_KEY', 're_test_disposable'); vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3015');
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/usage') return Response.json(quota);
    if (path === '/emails') return Response.json(sendStatus === 200 ? { id: randomUUID() } : { name: 'internal_server_error', message: 'Temporary error' }, { status: sendStatus });
    throw new Error(`Unexpected test network request: ${path}`);
  });
}
beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort()) await pg.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  for (const [actor, name] of [[owner, 'Olga'], [reader, 'Rita'], [outsider, 'Saul']] as const) await db.insert(schema.user).values({ id: actor.userId, name, email: `${actor.userId}@example.test` });
});
beforeEach(async () => {
  vi.stubEnv('MAIL_FROM', 'sender@example.test');
  vi.stubEnv('AMATE_CHECK_RESEND_USAGE', 'true');
  await db.delete(schema.workspaces); await db.delete(schema.notificationPreferences); await db.delete(schema.notificationEmailBudgets);
  workspaceId = randomUUID(); documentId = randomUUID();
  await db.insert(schema.workspaces).values({ id: workspaceId, name: 'Menciones', createdBy: owner.userId });
  await db.insert(schema.workspaceMembers).values([{ workspaceId, userId: owner.userId, role: 'admin' }, { workspaceId, userId: reader.userId, role: 'viewer' }]);
  await db.insert(schema.documents).values({ id: documentId, workspaceId, title: 'Una idea', createdBy: owner.userId });
  const clientId = `agent-${randomUUID()}`; agent = { userId: reader.userId, agentClientId: clientId, allowedWorkspaceIds: [workspaceId] };
  await db.insert(schema.oauthClient).values({ id: randomUUID(), clientId, name: 'Codex', redirectUris: ['http://localhost/callback'] });
  await db.insert(schema.oauthConsent).values({ id: randomUUID(), clientId, userId: reader.userId, scopes: ['documents:read', 'documents:write'], createdAt: new Date(), updatedAt: new Date() });
  await db.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), clientId, userId: reader.userId, workspaceIds: [workspaceId] });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
afterAll(() => pg.close());

describe('durable mention inbox', () => {
  it('defaults email off, records once atomically, suppresses self mentions and distinguishes the human and agent inboxes', async () => {
    expect(await inbox.preferences(reader)).toMatchObject({ emailMentions: false, emailAgentMentions: false });
    const id = randomUUID(); await post(owner, undefined, undefined, id); await post(owner, undefined, undefined, id);
    await post(reader); await post(owner, `agent:${agent.agentClientId}:${reader.userId}`, 'Codex');
    expect((await inbox.list(reader)).items).toHaveLength(2);
    expect((await inbox.list(reader, { filter: 'human' })).items).toHaveLength(1);
    expect((await inbox.list(agent)).items).toHaveLength(1);
    expect(await inbox.summary(owner)).toEqual({ unread: 0 });
    expect(await db.select().from(schema.notificationEmails)).toHaveLength(0);
    const personal = (await inbox.list(reader, { filter: 'human' })).items[0];
    await expect(inbox.mark(agent, { id: personal.id, read: true })).rejects.toMatchObject({ status: 404 });
    await inbox.mark(reader, { id: personal.id, read: true });
    expect(await inbox.summary(reader, documentId)).toEqual({ unread: 0, mentions: 0 });
    expect(await inbox.summary(reader, randomUUID())).toEqual({ unread: 0, mentions: 0 });
    expect(await inbox.summary(reader)).toEqual({ unread: 0 });
    expect(await inbox.summary(agent)).toEqual({ unread: 1 });
    await expect(inbox.savePreferences(agent, { emailMentions: true, emailAgentMentions: true, locale: 'es' })).rejects.toMatchObject({ status: 403 });
  });
  it('signals only due, unread activity for the person and their current agents without changing personal counts', async () => {
    const quiet = { mention: null, message: null, reminder: null };
    const initial = await inbox.webSummary(reader, documentId);
    expect(initial).toMatchObject({ unread: 0, mentions: 0, signals: quiet });
    await post(owner, 'agent:' + agent.agentClientId + ':' + reader.userId, 'Codex');
    const agentOnly = await inbox.webSummary(reader, documentId);
    expect(agentOnly).toMatchObject({ unread: 0, mentions: 0, signals: { ...quiet, mention: expect.any(String) } });
    expect(agentOnly.signals!.mention! > initial.signals!.observedAt).toBe(true);
    await expect(inbox.webSummary(agent)).rejects.toMatchObject({ status: 403 });
    await db.update(schema.oauthWorkspaceGrant).set({ workspaceIds: [] });
    expect((await inbox.webSummary(reader)).signals).toMatchObject(quiet);
    await post();
    expect(await inbox.webSummary(reader, documentId)).toMatchObject({ unread: 1, mentions: 1, signals: { mention: expect.any(String) } });
    await inbox.mark(reader, { read: true });
    expect((await inbox.webSummary(reader)).signals).toMatchObject(quiet);
    expect((await inbox.webSummary(outsider)).signals).toMatchObject(quiet);
  });
  it('paginates a stable sequence while new notifications arrive and confines counts and bulk acknowledgement to current access', async () => {
    for (let i = 0; i < 7; i++) await post();
    const first = await inbox.list(reader, { limit: 3 }); await post();
    const second = await inbox.list(reader, { limit: 3, cursor: first.nextCursor! });
    expect(second.items.some(row => first.items.some(item => item.id === row.id))).toBe(false);
    expect((await inbox.list(outsider)).items).toHaveLength(0);
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, reader.userId));
    expect(await inbox.summary(reader)).toEqual({ unread: 0 });
    await expect(inbox.mark(reader, { id: first.items[0].id, read: true })).rejects.toMatchObject({ status: 404 });
    await inbox.mark(reader, { read: true });
    expect((await db.select().from(schema.notifications)).every(row => row.readAt === null)).toBe(true);
  });
  it('honours inherited page shares and revokes agent notifications immediately when grants or consent change', async () => {
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, reader.userId));
    const parent = randomUUID(); await db.insert(schema.documents).values({ id: parent, workspaceId, kind: 'folder', title: 'Carpeta', createdBy: owner.userId });
    await db.update(schema.documents).set({ parentId: parent }).where(eq(schema.documents.id, documentId));
    const shareId = randomUUID(); await db.insert(schema.documentShares).values({ id: shareId, workspaceId, documentId: parent, userId: reader.userId, email: `${reader.userId}@example.test`, role: 'viewer', createdBy: owner.userId });
    await post(); await post(owner, `agent:${agent.agentClientId}:${reader.userId}`, 'Codex');
    expect((await inbox.list(reader)).items).toHaveLength(2);
    expect((await inbox.list({ ...agent, allowedWorkspaceIds: [] })).items).toHaveLength(0);
    await db.update(schema.oauthWorkspaceGrant).set({ workspaceIds: [] }).where(eq(schema.oauthWorkspaceGrant.clientId, agent.agentClientId!));
    expect((await inbox.list(agent)).items).toHaveLength(0);
    expect(await inbox.summary(reader)).toEqual({ unread: 1 });
    await db.delete(schema.documentShares).where(eq(schema.documentShares.id, shareId));
    expect(await inbox.summary(reader)).toEqual({ unread: 0 });
  });
  it('creates only new edit mentions, hides removed mentions, cancels pending delivery and cascades comment deletion', async () => {
    await preferences(); const comment = await post();
    expect(await db.select().from(schema.notificationEmails)).toHaveLength(1);
    await comments.edit(owner, documentId, comment.id, { expectedRevision: 0, body: 'Cambio sin mención', mentions: [] });
    expect(await inbox.summary(reader)).toEqual({ unread: 0 });
    expect((await db.select().from(schema.notificationEmails))[0].status).toBe('cancelled');
    await comments.edit(owner, documentId, comment.id, { expectedRevision: 1, body: '@Rita de nuevo', mentions: [{ key: `user:${reader.userId}`, start: 0, end: 5 }] });
    expect((await inbox.list(reader)).items).toHaveLength(1);
    expect(await db.select().from(schema.notificationEmails)).toHaveLength(1);
    await comments.remove(owner, documentId, comment.id);
    expect(await db.select().from(schema.notifications)).toHaveLength(0);
    expect(await db.select().from(schema.notificationEmails)).toHaveLength(0);
  });
  it('does not backfill notifications when editing unchanged mentions on a pre-existing comment', async () => {
    const comment = await post();
    // This is the database state before the notification feature was installed.
    await db.delete(schema.notifications);
    await comments.edit(owner, documentId, comment.id, { expectedRevision: 0, body: '@Rita otro texto', mentions: [{ key: `user:${reader.userId}`, start: 0, end: 5 }] });
    expect(await inbox.summary(reader)).toEqual({ unread: 0 });
    await comments.edit(owner, documentId, comment.id, { expectedRevision: 1, body: '@Rita @Codex otro texto', mentions: [
      { key: `user:${reader.userId}`, start: 0, end: 5 }, { key: `agent:${agent.agentClientId}:${reader.userId}`, start: 6, end: 12 },
    ] });
    expect((await inbox.list(reader)).items.map(row => row.recipient.kind)).toEqual(['agent']);
  });
  it('keeps development reminders and mentions out of production and supports a sending-only Resend key', async () => {
    vi.stubEnv('AMATE_CHECK_RESEND_USAGE', 'false');
    vi.stubEnv('AMATE_MODE', 'development');
    await preferences(); await post();
    const fetcher = mailMock();
    vi.stubEnv('AMATE_MODE', 'production');
    vi.stubEnv('MAIL_FROM', 'sender@example.test');
    vi.stubEnv('AMATE_MAIL_PROVIDER', 'resend');
    expect(await dispatchNotificationEmails()).toEqual({ processed: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    await post();
    expect(await dispatchNotificationEmails()).toEqual({ processed: 1 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, options] = fetcher.mock.calls[0];
    expect(String(url)).toMatch(/\/emails$/);
    expect(JSON.parse(String(options?.body)).from).toBe('sender@example.test');
    const rows = await db.select().from(schema.notificationEmails);
    expect(rows).toContainEqual(expect.objectContaining({ deliveryMode: 'development', status: 'pending' }));
    expect(rows).toContainEqual(expect.objectContaining({ deliveryMode: 'production', status: 'sent' }));
  });

  it('sends opted-in mail with a frozen payload and stable idempotency key, retrying a failed provider safely', async () => {
    await preferences(); await post(); const fetcher = mailMock(500);
    await dispatchNotificationEmails();
    const [failed] = await db.select().from(schema.notificationEmails);
    expect(failed).toMatchObject({ status: 'pending', attempts: 1 });
    expect(failed.payload?.to).toBe(`${reader.userId}@example.test`);
    expect(failed.payload?.text).toContain('comment=');
    expect(failed.payload?.text).not.toContain('una idea');
    const sent = fetcher.mock.calls.find(([input]) => String(input).endsWith('/emails'))!;
    fetcher.mockRestore(); const again = mailMock();
    await db.update(schema.notificationEmails).set({ nextAttemptAt: new Date(0) });
    await dispatchNotificationEmails();
    expect((await db.select().from(schema.notificationEmails))[0]).toMatchObject({ status: 'sent', attempts: 2, payload: null });
    const retry = again.mock.calls.find(([input]) => String(input).endsWith('/emails'))!;
    expect(retry[1]?.body).toBe(sent[1]?.body);
    expect(new Headers(retry[1]?.headers).get('idempotency-key')).toBe(new Headers(sent[1]?.headers).get('idempotency-key'));
  });
  it('leaves inbox delivery intact when account quota is near the free limit or local notification budget is exhausted', async () => {
    await preferences(); await post(); const fetcher = mailMock(200, { ...usage, emails: { ...usage.emails, daily: { used: 90, limit: 100 } } });
    await dispatchNotificationEmails();
    expect(fetcher.mock.calls.some(([input]) => String(input).endsWith('/emails'))).toBe(false);
    expect(await inbox.summary(reader)).toEqual({ unread: 1 });
    fetcher.mockRestore(); const local = mailMock();
    await db.insert(schema.notificationEmailBudgets).values({ period: `day:${new Date().toISOString().slice(0, 10)}`, attempts: 50 });
    await db.update(schema.notificationEmails).set({ nextAttemptAt: new Date(0) });
    await dispatchNotificationEmails();
    expect(local.mock.calls.some(([input]) => String(input).endsWith('/emails'))).toBe(false);
    expect((await db.select().from(schema.notificationEmails))[0].status).toBe('pending');
  });
  it('cancels stale or opted-out delivery and never retries an uncertain email outside its idempotency window', async () => {
    await preferences(); await post(); const fetcher = mailMock();
    await db.update(schema.notificationEmails).set({ firstAttemptAt: new Date(Date.now() - 24 * 3600_000), attempts: 1 });
    await dispatchNotificationEmails();
    expect(fetcher).not.toHaveBeenCalled();
    expect((await db.select().from(schema.notificationEmails))[0].status).toBe('failed');
    await post(); await preferences(reader, false);
    await dispatchNotificationEmails(); expect(fetcher).not.toHaveBeenCalled();
    expect(await inbox.summary(reader)).toEqual({ unread: 2 });
  });
  it('serializes competing dispatchers and rechecks current permission before delivery', async () => {
    await preferences(); await post(); const fetcher = mailMock();
    await Promise.all([dispatchNotificationEmails(), dispatchNotificationEmails()]);
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/emails'))).toHaveLength(1);
    await post(); fetcher.mockClear();
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, reader.userId));
    await dispatchNotificationEmails(); expect(fetcher).not.toHaveBeenCalled();
    expect((await db.select().from(schema.notificationEmails)).some(row => row.status === 'cancelled')).toBe(true);
  });
  it('fails closed on unverified provider usage and accepts only the dedicated short-lived dispatcher token', async () => {
    await preferences(); await post();
    vi.stubEnv('RESEND_API_KEY', 're_test_disposable');
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ name: 'restricted_api_key', statusCode: 403 }, { status: 403 }));
    await dispatchNotificationEmails();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await db.select().from(schema.notificationEmails))[0]).toMatchObject({ status: 'pending', attempts: 0 });
    vi.stubEnv('RESEND_API_KEY', ''); vi.stubEnv('COLLABORATION_SECRET', 'disposable_notification_worker_secret_1234567890');
    const sign = (audience: string, expiry = '60s') => new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setIssuer('amate-collab').setSubject('notification-dispatcher')
      .setAudience(audience).setIssuedAt().setExpirationTime(expiry).sign(new TextEncoder().encode(process.env.COLLABORATION_SECRET));
    expect((await dispatchRoute(new Request('http://localhost/api/notifications/dispatch', { method: 'POST' }))).status).toBe(401);
    for (const token of [await sign('amate-collab'), await sign('amate-notifications', '1h')]) expect((await dispatchRoute(new Request('http://localhost/api/notifications/dispatch', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }))).status).toBe(401);
    expect((await dispatchRoute(new Request('http://localhost/api/notifications/dispatch', { method: 'POST', headers: { Authorization: `Bearer ${await sign('amate-notifications')}` } }))).status).toBe(200);
  });
});

describe('document tasks and scheduled reminders', () => {
  const human = () => 'user:' + reader.userId;
  const bot = () => 'agent:' + agent.agentClientId + ':' + agent.userId;
  const later = () => new Date(Date.now() + 86400_000).toISOString();
  const earlier = () => new Date(Date.now() - 60_000).toISOString();

  it('assigns to exact identities, safely retries creation and keeps future reminders out of counts, bulk reads and email', async () => {
    await inbox.savePreferences(reader, { emailMentions: false, emailAgentMentions: false, emailTaskReminders: true, locale: 'en' });
    const input = { id: randomUUID(), title: 'Revisar el esquema', dueAt: later(), remindAt: later(), assigneeKeys: [bot(), human()] };
    const created = await tasks.create(owner, documentId, input);
    expect(await tasks.create(owner, documentId, input)).toEqual(created);
    await expect(tasks.create(owner, documentId, { ...input, title: 'Otro título' })).rejects.toMatchObject({ status: 409 });
    expect((await tasks.mine(agent, workspaceId)).items.map(task => task.id)).toEqual([created.id]);
    expect((await inbox.list(agent)).items.map(event => event.kind)).toEqual(['task_assigned']);
    expect((await inbox.list(reader)).unread).toBe(1);
    await inbox.mark(reader, { read: true });
    const assignment = (await inbox.list(agent, { unreadOnly: true })).items[0];
    expect(assignment.kind).toBe('task_assigned');
    expect((await inbox.webSummary(reader)).signals).toMatchObject({ mention: expect.any(String), reminder: null });
    await inbox.mark(agent, { id: assignment.id, read: true });
    const scheduled = await db.select().from(schema.notifications).where(eq(schema.notifications.kind, 'task_reminder'));
    expect(scheduled).toHaveLength(2);
    expect(scheduled.every(row => row.readAt === null)).toBe(true);
    await expect(inbox.mark(reader, { id: scheduled[0].id, read: true })).rejects.toMatchObject({ status: 404 });
    const fetcher = mailMock();
    expect(await dispatchNotificationEmails()).toEqual({ processed: 0 });
    expect(fetcher).not.toHaveBeenCalled();

    const edited = await tasks.update(owner, documentId, created.id, { expectedRevision: 0, remindAt: earlier(), assigneeKeys: [bot()] });
    expect((await inbox.list(reader, { filter: 'human' })).items).toHaveLength(0);
    expect((await inbox.list(agent, { unreadOnly: true })).items).toMatchObject([{ taskId: created.id, kind: 'task_reminder' }]);
    expect((await inbox.webSummary(reader)).signals).toMatchObject({ mention: null, reminder: expect.any(String) });
    expect(await dispatchNotificationEmails()).toEqual({ processed: 1 });
    const send = fetcher.mock.calls.find(([input]) => new URL(String(input)).pathname === '/emails')!;
    expect(String(send[1]?.body)).toContain('a·mate reminder');
    expect(String(send[1]?.body)).not.toContain(created.title);
    await expect(tasks.update(reader, documentId, created.id, { status: 'done', expectedRevision: edited.revision })).rejects.toMatchObject({ status: 403 });
    await expect(tasks.update(agent, documentId, created.id, { title: 'Otro título', expectedRevision: edited.revision })).rejects.toMatchObject({ status: 403 });
    await expect(tasks.update(agent, documentId, created.id, { status: 'done', expectedRevision: 0 })).rejects.toMatchObject({ status: 409 });
    const done = await tasks.update(agent, documentId, created.id, { status: 'done', expectedRevision: edited.revision });
    expect(done.status).toBe('done');
    expect((await tasks.mine(agent, workspaceId)).items).toHaveLength(0);
    expect((await tasks.mine(agent, workspaceId, { completed: true })).items[0].id).toBe(done.id);
    expect((await inbox.summary(agent)).unread).toBe(0);
  });

  it('scopes tasks, assignees and due reminders to a live page, including inherited shares and OAuth revocation', async () => {
    const parent = randomUUID();
    await db.insert(schema.documents).values({ id: parent, workspaceId, kind: 'folder', title: 'Carpeta', createdBy: owner.userId });
    await expect(tasks.create(owner, parent, { id: randomUUID(), title: 'Carpeta' })).rejects.toMatchObject({ status: 400 });
    await expect(tasks.create(reader, documentId, { id: randomUUID(), title: 'Lector' })).rejects.toMatchObject({ status: 403 });
    await expect(tasks.create(owner, documentId, { id: randomUUID(), title: 'Sin acceso', assigneeKeys: ['user:' + outsider.userId] })).rejects.toMatchObject({ code: 'invalid_assignee' });
    await db.update(schema.documents).set({ parentId: parent }).where(eq(schema.documents.id, documentId));
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, reader.userId));
    await db.insert(schema.documentShares).values({ id: randomUUID(), workspaceId, documentId: parent, role: 'viewer', userId: reader.userId, createdBy: owner.userId, email: 'rita@example.test' });
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Tarea compartida', assigneeKeys: [bot(), human()], remindAt: earlier() });
    expect((await tasks.read(agent, documentId, task.id)).canChangeStatus).toBe(true);
    expect((await tasks.list(reader, documentId)).items[0].canManage).toBe(false);
    await db.update(schema.oauthWorkspaceGrant).set({ workspaceIds: [] }).where(eq(schema.oauthWorkspaceGrant.clientId, agent.agentClientId!));
    expect((await tasks.mine(agent, workspaceId)).items).toHaveLength(0);
    expect((await inbox.summary(agent)).unread).toBe(0);
    await expect(tasks.read(agent, documentId, task.id)).rejects.toMatchObject({ status: 404 });
    await db.update(schema.documents).set({ deletedAt: new Date() }).where(eq(schema.documents.id, documentId));
    expect((await inbox.summary(reader)).unread).toBe(0);
    expect((await tasks.mine(reader, workspaceId)).items).toHaveLength(0);
    await expect(tasks.read(reader, documentId, task.id)).rejects.toMatchObject({ status: 404 });
  });

  it('supports personal reminders without a deadline and paginates by delivery time after rescheduling or deletion', async () => {
    const input = { id: randomUUID(), title: 'Volver a leer', remindAt: earlier() };
    const personal = await tasks.create(owner, documentId, input);
    expect(personal.assignees).toMatchObject([{ key: 'user:' + owner.userId }]);
    expect(personal.dueAt).toBeNull();
    expect((await inbox.list(owner)).items.map(item => item.kind)).toEqual(['task_reminder']);
    const next = await tasks.update(owner, documentId, personal.id, { expectedRevision: personal.revision, remindAt: null });
    expect((await inbox.list(owner)).items).toHaveLength(0);
    expect(await tasks.remove(owner, documentId, personal.id, { expectedRevision: next.revision })).toEqual({ success: true });
    await expect(tasks.read(owner, documentId, personal.id)).rejects.toMatchObject({ status: 404 });
    await expect(tasks.create(owner, documentId, input)).rejects.toMatchObject({ status: 404 });
    expect((await tasks.list(owner, documentId)).items).toHaveLength(0);
    expect((await inbox.list(owner)).items).toHaveLength(0);

    const mentions = await post();
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Preparar informe', remindAt: earlier(), assigneeKeys: [human()] });
    const first = await inbox.list(reader, { limit: 1 });
    expect(first.items[0].kind).toBe('task_assigned');
    await tasks.remove(owner, documentId, task.id, { expectedRevision: 0 });
    expect((await inbox.list(reader, { cursor: first.nextCursor! })).items[0].commentId).toBe(mentions.id);
  });
});

describe('personal notification center', () => {
  const web = (query: object = {}) => inbox.webList(reader, query, 'reader-session');
  const human = 'user:' + reader.userId;
  const bot = () => 'agent:' + agent.agentClientId + ':' + reader.userId;

  it('filters verified tasks across pages and keeps the personal badge independent of the view and read filter', async () => {
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Revisar presupuesto', assigneeKeys: [human, bot()] });
    await post(); await post(owner, bot(), 'Codex');
    expect(await web({ filter: 'human', limit: 1 })).toMatchObject({ hasPending: true, unread: 2, items: [{ message: '@Rita una idea', taskStatus: null }] });
    const pending = await web({ filter: 'all', state: 'pending', limit: 1 });
    expect(pending).toMatchObject({ hasPending: true, canMarkPersonal: true, unread: 2 });
    expect(pending.items[0]).toMatchObject({ taskStatus: 'todo', originKnown: true, author: { name: 'Olga' } });
    const agents = await web({ filter: 'agent', agentId: agent.agentClientId });
    expect(agents.items).toHaveLength(2);
    expect(agents.items.every(item => item.recipient.name === 'Codex' && !item.readAt)).toBe(true);
    expect(agents.agents).toContainEqual({ id: agent.agentClientId, name: 'Codex' });
    expect(agents.canMarkPersonal).toBe(false);
    await expect(inbox.webMark(reader, { id: agents.items[0].id, read: true }, 'reader-session')).rejects.toMatchObject({ status: 404 });
    await inbox.webMark(reader, { read: true, filter: 'agent' }, 'reader-session');
    await inbox.webMark(reader, { read: true, filter: 'all', state: 'pending' }, 'reader-session');
    expect((await inbox.list(agent)).unread).toBe(2);
    expect(await web({ state: 'read' })).toMatchObject({ unread: 1, items: [{ taskId: task.id, taskStatus: 'todo' }] });
    expect((await web({ state: 'pending', filter: 'human' })).items[0].readAt).toBeTruthy();
    await tasks.update(owner, documentId, task.id, { expectedRevision: task.revision, status: 'done' });
    expect(await web({ state: 'pending' })).toMatchObject({ hasPending: false, items: [], unread: 1 });
  });

  it('snoozes just the personal reminder, preserves its identity and co-assignees, and keeps at most one email', async () => {
    await inbox.savePreferences(reader, { emailMentions: true, emailAgentMentions: true, emailTaskReminders: true, locale: 'es' });
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Recordarme', remindAt: new Date(Date.now() - 3000).toISOString(), assigneeKeys: [human, bot()] });
    const reminder = (await web({ filter: 'human' })).items.find(r => r.kind === 'task_reminder')!;
    const agentReminder = (await inbox.list(agent)).items.find(r => r.kind === 'task_reminder')!;
    await expect(inbox.snooze(reader, { id: agentReminder.id, minutes: 60 })).rejects.toMatchObject({ status: 404 });
    await inbox.webMark(reader, { id: reminder.id, read: true }, 'reader-session');
    await inbox.snooze(reader, { id: reminder.id, minutes: 60 });
    expect(await web({ filter: 'human' })).toMatchObject({ unread: 1, items: [{ kind: 'task_assigned' }] });
    expect((await inbox.list(agent)).items.find(r => r.id === agentReminder.id)).toEqual(agentReminder);
    expect((await tasks.read(reader, documentId, task.id)).remindAt).toBe(task.remindAt);
    const [snoozed] = await db.select().from(schema.notifications).where(eq(schema.notifications.id, reminder.id));
    expect(snoozed.createdAt.getTime() - Date.now()).toBeGreaterThan(3590_000);
    expect((await db.select().from(schema.notificationEmails).where(eq(schema.notificationEmails.notificationId, reminder.id)))).toMatchObject([{ nextAttemptAt: snoozed.createdAt }]);
    await inbox.webMark(reader, { read: true }, 'reader-session');
    await db.update(schema.notifications).set({ createdAt: new Date(Date.now() - 1000) }).where(eq(schema.notifications.id, reminder.id));
    expect(await web({ filter: 'human', state: 'unread' })).toMatchObject({ unread: 1, items: [{ id: reminder.id, readAt: null }] });
  });

  it('uses the actual assigner after reassignment and shows neutral authorship for legacy events', async () => {
    await db.insert(schema.workspaceMembers).values({ workspaceId, userId: outsider.userId, role: 'editor' });
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Revisión de calidad' });
    await tasks.update(outsider, documentId, task.id, { expectedRevision: task.revision, assigneeKeys: [human] });
    expect((await web()).items[0]).toMatchObject({ originKnown: true, author: { name: 'Saul', kind: 'human' } });
    await db.update(schema.notifications).set({ originUserId: null });
    expect((await web()).items[0].originKnown).toBe(false);
  });

  it('paginates secure requests with document events, respects linked devices, and uses the original read receipt', async () => {
    const device = randomUUID(), exchangeId = randomUUID(), eventId = randomUUID();
    await db.insert(schema.scribaDevices).values({ id: device, workspaceId, userId: reader.userId, signatureKey: 'fixture', sessionKey: 'reader-session' });
    await db.insert(schema.scribaExchanges).values({ id: exchangeId, workspaceId, authorId: owner.userId, recipientId: reader.userId, kind: 'request', conversationId: 'default', version: 1 });
    await db.insert(schema.scribaExchangeEvents).values({ id: eventId, exchangeId, senderId: owner.userId, action: 'request', version: 1, commitment: 'fixture',
      envelope: { deviceId: randomUUID(), packages: { [device]: 'encrypted-key' }, welcome: '', message: '', signature: '', changeCommitment: null, proposalId: null } });
    await post();
    const stamp = new Date(Date.now() - 1000);
    await db.update(schema.scribaExchangeEvents).set({ createdAt: stamp });
    await db.update(schema.notifications).set({ createdAt: stamp });
    const first = await web({ filter: 'human', limit: 1 });
    expect(first.items.map(row => row.kind)).toEqual(['mention']);
    const second = await web({ filter: 'human', limit: 1, cursor: first.nextCursor });
    expect(second).toMatchObject({ items: [{ kind: 'member_request', recipient: { kind: 'human' }, exchangeId, taskStatus: null, readAt: null }], nextCursor: null, unread: 1 });
    expect((await inbox.webList(reader, {}, 'unlinked')).items).toHaveLength(1);
    expect((await web({ filter: 'agent' })).items).toHaveLength(0);
    expect((await inbox.list(agent)).items).toHaveLength(0);
    const id = second.items[0].id;
    await expect(inbox.webMark(reader, { id, read: true }, 'unlinked')).rejects.toMatchObject({ status: 404 });
    await inbox.webMark(reader, { filter: 'human', id, read: true }, 'reader-session');
    const [event] = await db.select().from(schema.scribaExchangeEvents).where(eq(schema.scribaExchangeEvents.id, eventId));
    expect((await web({ state: 'read' })).items[0].readAt).toBe(event.readAt?.toISOString());
    await db.update(schema.scribaDevices).set({ revokedAt: new Date() }).where(eq(schema.scribaDevices.id, device));
    expect((await web()).items).toHaveLength(1);
  });
});

describe('notices between collaborators', () => {
  const bot = () => 'agent:' + agent.agentClientId + ':' + agent.userId;

  it('alerts both the thread starter and the parent on a nested reply, once per identity', async () => {
    const root = await comments.create(agent, documentId, { id: randomUUID(), body: 'Primero' });
    const parent = await comments.create(owner, documentId, { id: randomUUID(), parentId: root.id, body: 'Segundo' });
    const nested = await comments.create(reader, documentId, { id: randomUUID(), parentId: parent.id, body: 'Tercero' });
    expect((await inbox.list(agent)).items.map(item => item.commentId)).toEqual([nested.id, parent.id]);
    expect((await inbox.list(owner)).items.map(item => item.commentId)).toEqual([nested.id]);
    await comments.remove(agent, documentId, root.id);
    expect((await inbox.list(agent)).items).toHaveLength(0);
    expect((await inbox.list(owner)).items).toHaveLength(1);
  });

  it('tells a comment author about replies once, without email, and lists whole threads in one call', async () => {
    const root = await comments.create(agent, documentId, { id: randomUUID(), body: 'Propuesta del agente' });
    const reply = await comments.create(owner, documentId, { id: randomUUID(), parentId: root.id, body: 'De acuerdo' });
    expect((await inbox.list(agent)).items).toMatchObject([{ kind: 'comment_reply', commentId: reply.id, author: { name: 'Olga' } }]);
    const thanks = await comments.create(agent, documentId, { id: randomUUID(), parentId: reply.id, body: 'Gracias' });
    expect((await inbox.list(agent)).items).toHaveLength(1);
    expect((await inbox.list(owner)).items).toMatchObject([{ kind: 'comment_reply', commentId: thanks.id }]);
    expect((await inbox.webSummary(owner)).signals?.message).toEqual(expect.any(String));
    expect((await inbox.webSummary(reader)).signals?.message).toBeNull();
    const both = await comments.create(owner, documentId, { id: randomUUID(), parentId: root.id, body: '@Codex mira esto', mentions: [{ key: bot(), start: 0, end: 6 }] });
    expect((await inbox.list(agent)).items.map(item => [item.kind, item.commentId])).toEqual([['mention', both.id], ['comment_reply', reply.id]]);
    expect(await db.select().from(schema.notificationEmails)).toHaveLength(0);

    const threads = await comments.list(owner, documentId, {}, { includeReplies: true });
    expect(threads.items).toHaveLength(1);
    expect(threads.items[0].replies!.map(item => item.id)).toEqual([reply.id, thanks.id, both.id]);
    expect(threads.items[0].repliesTruncated).toBeUndefined();
    expect((await comments.list(owner, documentId)).items[0].replies).toBeUndefined();

    await comments.remove(owner, documentId, reply.id);
    expect((await inbox.list(agent)).items.map(item => item.kind)).toEqual(['mention']);
    await db.update(schema.oauthWorkspaceGrant).set({ workspaceIds: [] }).where(eq(schema.oauthWorkspaceGrant.clientId, agent.agentClientId!));
    await comments.create(owner, documentId, { id: randomUUID(), parentId: root.id, body: 'Sin acceso' });
    expect(await db.select().from(schema.notifications).where(eq(schema.notifications.recipientKey, bot()))).toHaveLength(1);
  });

  it('tells the creator when someone else finishes a task, withdraws it on reopen and allows unassigned tasks', async () => {
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Verificar fuentes', assigneeKeys: [bot()] });
    const done = await tasks.update(agent, documentId, task.id, { status: 'done', expectedRevision: task.revision });
    expect((await inbox.list(owner)).items).toMatchObject([{ kind: 'task_completed', taskId: task.id, taskTitle: 'Verificar fuentes' }]);
    const reopened = await tasks.update(agent, documentId, task.id, { status: 'todo', expectedRevision: done.revision });
    expect((await inbox.list(owner)).items).toHaveLength(0);
    await tasks.update(agent, documentId, task.id, { status: 'done', expectedRevision: reopened.revision });
    expect((await inbox.list(owner)).items).toHaveLength(1);
    const own = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Propia' });
    await tasks.update(owner, documentId, own.id, { status: 'done', expectedRevision: own.revision });
    expect((await inbox.list(owner)).items).toHaveLength(1);
    expect(await db.select().from(schema.notificationEmails)).toHaveLength(0);

    const open = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Libre', assignToMe: false });
    expect(open.assignees).toEqual([]);
    expect((await tasks.mine(owner, workspaceId)).items.map(item => item.id)).not.toContain(open.id);
    const taken = await tasks.update(owner, documentId, open.id, { expectedRevision: open.revision, assigneeKeys: [bot()] });
    expect(taken.assignees).toMatchObject([{ key: bot() }]);
    const released = await tasks.update(owner, documentId, open.id, { expectedRevision: taken.revision, assigneeKeys: [], assignToMe: false });
    expect(released.assignees).toEqual([]);
    expect((await tasks.update(owner, documentId, open.id, { expectedRevision: released.revision, assigneeKeys: [] })).assignees).toMatchObject([{ key: 'user:' + owner.userId }]);
    await expect(tasks.update(owner, documentId, open.id, { expectedRevision: released.revision + 1, assignToMe: false })).rejects.toMatchObject({ code: 'invalid_task' });
  });
});
