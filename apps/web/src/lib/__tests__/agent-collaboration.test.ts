import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';
const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async actual => ({ ...await actual<typeof import('../../../../../packages/db/src/index')>(), getDb: () => store.db }));
import { disambiguate } from '../../../../../packages/db/src/agent-identity';
import { comments } from '../comments';
import { tasks } from '../document-tasks';
import { findMentionTargets, describeIdentity } from '../document-participants';
import { declareAgentProfile, listMyAgents, setAgentAlias } from '../agent-profiles';
import {
  createWebhook, deleteWebhook, dispatchAgentWebhooks, wakeSubscriptions, isPublicAddress, newSecret, setWebhookTransport, sign, subscribe, subscribeParams, unsubscribe, webhookUrl,
} from '../agent-webhooks';
import type { Actor } from '../service';

const pg = new PGlite(), db = drizzle(pg, { schema }); store.db = db;
const owner: Actor = { userId: randomUUID() }, ana: Actor = { userId: randomUUID() };
let workspaceId: string, documentId: string, rene: Actor & { allowedWorkspaceIds: string[] }, anaMuse: Actor & { allowedWorkspaceIds: string[] }, ownerMuse: Actor & { allowedWorkspaceIds: string[] };
type Sent = { url: string; headers: Record<string, string>; body: string };
let sent: Sent[] = [];
const accept = (status = 200, reply: (body: string) => string = () => '') => setWebhookTransport(async (url, headers, body) => { sent.push({ url, headers, body }); return { status, body: reply(body) }; });
async function connect(user: Actor, name: string, icon: string | null = null) {
  const clientId = `https://${name.toLowerCase()}.example/${randomUUID()}.json`;
  await db.insert(schema.oauthClient).values({ id: randomUUID(), clientId, name, icon, redirectUris: ['https://example.test/callback'] });
  await db.insert(schema.oauthConsent).values({ id: randomUUID(), clientId, userId: user.userId, scopes: ['documents:read', 'documents:write'], createdAt: new Date(), updatedAt: new Date() });
  await db.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), clientId, userId: user.userId, workspaceIds: [workspaceId] });
  return { userId: user.userId, agentClientId: clientId, allowedWorkspaceIds: [workspaceId] };
}
const key = (actor: Actor) => actor.agentClientId ? `agent:${actor.agentClientId}:${actor.userId}` : `user:${actor.userId}`;

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort()) await pg.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  await db.insert(schema.user).values([{ id: owner.userId, name: 'Jonathan', email: 'owner@example.test' }, { id: ana.userId, name: 'Ana', email: 'ana@example.test' }]);
});
beforeEach(async () => {
  await db.delete(schema.workspaces); await db.delete(schema.oauthClient); sent = [];
  workspaceId = randomUUID(); documentId = randomUUID();
  await db.insert(schema.workspaces).values({ id: workspaceId, name: 'Lanzamiento', createdBy: owner.userId });
  await db.insert(schema.workspaceMembers).values([{ workspaceId, userId: owner.userId, role: 'admin' }, { workspaceId, userId: ana.userId, role: 'editor' }]);
  await db.insert(schema.documents).values({ id: documentId, workspaceId, title: 'Brief', createdBy: owner.userId });
  rene = await connect(owner, 'ChatGPT', 'https://cdn.example/openai.png');
  ownerMuse = await connect(owner, 'Muse');
  anaMuse = await connect(ana, 'Muse');
});
afterEach(() => { setWebhookTransport(null); vi.unstubAllEnvs(); });
afterAll(() => pg.close());

describe('agent identity', () => {
  it('shows the name an agent declares, lets its person override it and keeps the app name as fallback', async () => {
    expect((await describeIdentity(db as never, rene)).name).toBe('ChatGPT');
    await declareAgentProfile(rene, { name: 'René', imageUrl: 'https://cdn.example/rene.png' });
    expect(await describeIdentity(db as never, rene)).toMatchObject({ name: 'René', appName: 'ChatGPT', image: 'https://cdn.example/rene.png' });
    const comment = await comments.create(rene, documentId, { id: randomUUID(), body: 'Fuentes verificadas' });
    expect(comment.author).toMatchObject({ name: 'René', image: 'https://cdn.example/rene.png' });

    await expect(setAgentAlias(ana, rene.agentClientId!, { name: 'Dots' })).rejects.toMatchObject({ status: 404 });
    await expect(setAgentAlias(rene, rene.agentClientId!, { name: 'Dots' })).rejects.toMatchObject({ status: 403 });
    await expect(declareAgentProfile(owner, { name: 'Nadie' })).rejects.toMatchObject({ status: 403 });
    await expect(declareAgentProfile(rene, { imageUrl: 'http://insecure.example/a.png' })).rejects.toThrow();
    await setAgentAlias(owner, rene.agentClientId!, { name: 'Dots' });
    // Earlier comments follow the current name.
    expect((await comments.list(owner, documentId)).items[0].author.name).toBe('Dots');
    const [target] = await findMentionTargets(db as never, { id: documentId, workspaceId }, 'dots');
    expect(target).toMatchObject({ key: key(rene), name: 'Dots', kind: 'agent' });
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Verificar', assigneeKeys: [key(rene)] });
    expect(task.assignees).toMatchObject([{ name: 'Dots', kind: 'agent' }]);
    await setAgentAlias(owner, rene.agentClientId!, { name: null });
    expect((await describeIdentity(db as never, rene)).name).toBe('René');
    const mine = await listMyAgents(owner);
    expect(mine.agents.find(item => item.clientId === rene.agentClientId)).toMatchObject({ name: 'René', declared: { name: 'René' }, app: { name: 'ChatGPT' } });
    await expect(listMyAgents(rene)).rejects.toMatchObject({ status: 403 });
  });

  it('uses a pixel drawing in the directory and older comments, respecting an owner override', async () => {
    const comment = await comments.create(rene, documentId, { id: randomUUID(), body: 'Borrador' });
    const avatar = Array(16).fill('0123456789ABCDEF');
    const image = '/api/avatars/' + avatar.join('').toLowerCase();
    const profile = await declareAgentProfile(rene, { avatar });
    expect(profile).toMatchObject({ image, imageSource: 'agent' });
    expect(await describeIdentity(db as never, rene)).toMatchObject({ image });
    expect((await comments.read(ana, documentId, comment.id)).author.image).toBe(image);
    expect((await findMentionTargets(db as never, { id: documentId, workspaceId }, 'ChatGPT'))[0].image).toBe(image);
    await setAgentAlias(owner, rene.agentClientId!, { imageUrl: 'https://example.test/avatar' });
    expect(await declareAgentProfile(rene, { avatar })).toMatchObject({ imageSource: 'owner', declared: { image } });
    await setAgentAlias(owner, rene.agentClientId!, { imageUrl: null });
    expect(await declareAgentProfile(rene, { avatar: null })).toMatchObject({ imageSource: 'app', image: 'https://cdn.example/openai.png' });
    await expect(declareAgentProfile(rene, { avatar: avatar.slice(1) })).rejects.toThrow();
    await expect(declareAgentProfile(rene, { avatar: Array(16).fill('0'.repeat(16)) })).rejects.toThrow();
  });

  it('tells two agents with the same name apart by their person, in listings and mentions', async () => {
    const all = await findMentionTargets(db as never, { id: documentId, workspaceId }, '');
    expect(all.filter(item => item.kind === 'agent').map(item => item.name).sort()).toEqual(['ChatGPT', 'Muse de Ana', 'Muse de Jonathan']);
    // A filtered search still labels them the same way.
    expect((await findMentionTargets(db as never, { id: documentId, workspaceId }, 'jonathan')).find(item => item.key === key(ownerMuse))?.name).toBe('Muse de Jonathan');
    const body = '@Muse de Ana revisa esto';
    await comments.create(owner, documentId, { id: randomUUID(), body, mentions: [{ key: key(anaMuse), start: 0, end: '@Muse de Ana'.length }] });
    await declareAgentProfile(anaMuse, { name: 'Dash' });
    const renamed = await findMentionTargets(db as never, { id: documentId, workspaceId }, '');
    expect(renamed.filter(item => item.kind === 'agent').map(item => item.name).sort()).toEqual(['ChatGPT', 'Dash', 'Muse']);
    expect(disambiguate([{ key: 'agent:a:1', kind: 'agent' as const, name: 'Ana', ownerName: 'Luis' }], [{ key: 'user:2', kind: 'human', name: 'ana' }])[0].name).toBe('Ana de Luis');
  });
});

describe('agent webhooks', () => {
  it('signs deliveries with Standard Webhooks and blocks private destinations', () => {
    const secret = 'whsec_' + Buffer.alloc(32, 1).toString('base64');
    expect(sign(secret, 'msg_1', 1700000000, '{}')).toBe(sign(secret, 'msg_1', 1700000000, '{}'));
    expect(sign(secret, 'msg_1', 1700000000, '{}')).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    expect(newSecret()).toMatch(/^whsec_/);
    for (const address of ['127.0.0.1', '10.1.2.3', '192.168.0.4', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1', '100.64.0.1']) expect(isPublicAddress(address), address).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(webhookUrl.safeParse('http://hooks.example/a').success).toBe(false);
    expect(webhookUrl.safeParse('https://user:pass@hooks.example/a').success).toBe(false);
    expect(webhookUrl.safeParse('https://127.0.0.1/a').success).toBe(false);
    expect(webhookUrl.safeParse('https://hooks.example/a').success).toBe(true);
  });

  it('wakes an agent when it is mentioned or assigned, once, and never after access is revoked', async () => {
    accept();
    await expect(createWebhook(ana, rene.agentClientId!, { url: 'https://hooks.example/rene' })).rejects.toMatchObject({ status: 404 });
    const { id, secret } = await createWebhook(owner, rene.agentClientId!, { url: 'https://hooks.example/rene', events: ['mention', 'task_assigned'] });
    expect(await wakeSubscriptions(rene)).toEqual([{ source: 'manual', workspaceId: null, events: ['mention', 'task_assigned'], expiresAt: null }]);
    expect(await wakeSubscriptions(ownerMuse)).toEqual([]);
    await comments.create(ana, documentId, { id: randomUUID(), body: '@ChatGPT mira', mentions: [{ key: key(rene), start: 0, end: 8 }] });
    await tasks.create(owner, documentId, { id: randomUUID(), title: 'Verificar fuentes', assigneeKeys: [key(rene)] });
    await comments.create(owner, documentId, { id: randomUUID(), body: '@Muse de Ana hola', mentions: [{ key: key(anaMuse), start: 0, end: 12 }] });
    await dispatchAgentWebhooks();
    expect(sent).toHaveLength(2);
    const events = sent.map(item => JSON.parse(item.body));
    expect(events.map(event => event.name).sort()).toEqual(['mention', 'task_assigned']);
    expect(events.find(event => event.name === 'mention').data).toMatchObject({ workspaceId, documentId, documentTitle: 'Brief', from: { name: 'Ana' }, excerpt: '@ChatGPT mira' });
    const [first] = sent;
    expect(first.headers['webhook-id']).toBe(JSON.parse(first.body).eventId);
    expect(first.headers['webhook-signature']).toBe(sign(secret, first.headers['webhook-id'], Number(first.headers['webhook-timestamp']), first.body));
    await dispatchAgentWebhooks();
    expect(sent).toHaveLength(2);

    await db.update(schema.oauthWorkspaceGrant).set({ workspaceIds: [] });
    await comments.create(ana, documentId, { id: randomUUID(), body: '@ChatGPT otra', mentions: [{ key: key(rene), start: 0, end: 8 }] }).catch(() => undefined);
    await dispatchAgentWebhooks();
    expect(sent).toHaveLength(2);
    await deleteWebhook(owner, id);
  });

  it('fires a Claude scheduled task with its token and only identifiers in the text, without retrying unknown outcomes', async () => {
    accept(500);
    await createWebhook(owner, ownerMuse.agentClientId!, { url: 'https://api.anthropic.com/v1/claude_code/routines/r1/fire', format: 'claude_routine', token: 'sk-routine', events: ['task_assigned'] });
    const task = await tasks.create(owner, documentId, { id: randomUUID(), title: 'Escribir la landing', assigneeKeys: [key(ownerMuse)] });
    await dispatchAgentWebhooks(); await dispatchAgentWebhooks();
    expect(sent).toHaveLength(1);
    expect(sent[0].headers).toMatchObject({ authorization: 'Bearer sk-routine', 'anthropic-beta': 'experimental-cc-routine-2026-04-01' });
    const { text } = JSON.parse(sent[0].body);
    expect(text).toContain(`taskId=${task.id}`);
    expect(text).toContain('Escribir la landing');
    const [delivery] = await db.select().from(schema.agentWebhookDeliveries);
    expect(delivery.status).toBe('failed');
  });

  it('implements MCP events/subscribe with a verification challenge, renewal and unsubscribe', async () => {
    const secret = 'whsec_' + Buffer.alloc(32, 7).toString('base64');
    const params = subscribeParams.parse({ name: 'inbox', arguments: { workspaceId }, delivery: { mode: 'webhook', url: 'https://chatgpt.example/hook', secret } });
    accept(200, () => '{"challenge":"wrong"}');
    await expect(subscribe(rene, params)).rejects.toMatchObject({ reason: 'challenge_failed' });
    expect(await db.select().from(schema.agentWebhooks)).toHaveLength(0);
    sent = [];
    accept(200, body => JSON.stringify({ challenge: JSON.parse(body).challenge }));
    const first = await subscribe(rene, params);
    expect(first).toMatchObject({ resultType: 'complete', cursor: null, truncated: false });
    expect(sent[0].headers['x-mcp-subscription-id']).toBe(first.id);
    expect(JSON.parse(sent[0].body)).toMatchObject({ type: 'verification' });
    const again = await subscribe(rene, params);
    expect(again.id).toBe(first.id);
    expect(sent).toHaveLength(1);
    await expect(subscribe(rene, { ...params, arguments: { workspaceId: randomUUID() } })).rejects.toMatchObject({ status: 403 });
    expect(subscribeParams.safeParse({ ...params, delivery: { ...params.delivery, secret: 'whsec_short' } }).success).toBe(false);

    sent = [];
    await comments.create(owner, documentId, { id: randomUUID(), body: 'Propuesta' }).then(root =>
      comments.create(rene, documentId, { id: randomUUID(), body: 'Mi revisión', parentId: root.id }))
      .then(reply => comments.create(owner, documentId, { id: randomUUID(), body: 'Gracias', parentId: reply.id }));
    await dispatchAgentWebhooks();
    expect(sent.map(item => JSON.parse(item.body).name)).toEqual(['inbox']);
    expect(JSON.parse(sent[0].body).data.kind).toBe('comment_reply');
    expect(sent[0].headers['x-mcp-subscription-id']).toBe(first.id);
    await unsubscribe(rene, { name: 'inbox', arguments: { workspaceId }, delivery: { url: 'https://chatgpt.example/hook' } });
    expect(await db.select().from(schema.agentWebhooks)).toHaveLength(0);
  });
});
