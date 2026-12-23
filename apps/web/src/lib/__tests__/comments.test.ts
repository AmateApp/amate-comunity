import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => ({ ...await importActual<typeof import('../../../../../packages/db/src/index')>(), getDb: () => store.db }));
vi.mock('../collaboration', async importActual => ({ ...await importActual<typeof import('../collaboration')>(), invalidatePermissions: vi.fn(async () => undefined) }));
import { comments } from '../comments';
import { service, type Actor } from '../service';
import { requestedToolScope } from '../mcp-policy';

const postgres = new PGlite();
const database = drizzle(postgres, { schema }); store.db = database;
const owner: Actor = { userId: randomUUID() };
const reader: Actor = { userId: randomUUID() };
const guest: Actor = { userId: randomUUID() };
const outsider: Actor = { userId: randomUUID() };
let workspaceId: string; let documentId: string; let otherDocument: string; let agent: Actor;
const post = (actor: Actor, body: string, parentId?: string) => comments.create(actor, documentId, { id: randomUUID(), body, ...(parentId ? { parentId } : {}) });

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort()) await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  for (const [actor, name] of [[owner, 'Olga'], [reader, 'Rita'], [guest, 'Gael'], [outsider, 'Saul']] as const) await database.insert(schema.user).values({ id: actor.userId, name, email: `${actor.userId}@example.test` });
});
beforeEach(async () => {
  workspaceId = randomUUID(); documentId = randomUUID(); otherDocument = randomUUID();
  await database.insert(schema.workspaces).values({ id: workspaceId, name: 'Comentarios', createdBy: owner.userId });
  await database.insert(schema.workspaceMembers).values([{ workspaceId, userId: owner.userId, role: 'admin' }, { workspaceId, userId: reader.userId, role: 'viewer' }]);
  await database.insert(schema.documents).values([{ id: documentId, workspaceId, title: 'Compartido', createdBy: owner.userId }, { id: otherDocument, workspaceId, title: 'Privado', createdBy: owner.userId }]);
  await database.insert(schema.documentShares).values({ id: randomUUID(), documentId, workspaceId, email: `${guest.userId}@example.test`, userId: guest.userId, role: 'viewer', createdBy: owner.userId });
  const clientId = `agent-${randomUUID()}`;
  agent = { userId: owner.userId, agentClientId: clientId, allowedWorkspaceIds: [workspaceId] };
  await database.insert(schema.oauthClient).values({ id: randomUUID(), clientId, name: 'Codex', redirectUris: ['http://localhost/callback'] });
  await database.insert(schema.oauthConsent).values({ id: randomUUID(), clientId, userId: owner.userId, scopes: ['documents:read', 'documents:write'], createdAt: new Date(), updatedAt: new Date() });
  await database.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), clientId, userId: owner.userId, workspaceIds: [workspaceId] });
});
afterAll(async () => { await postgres.close(); });

describe('page conversations with authenticated people and agents', () => {
  it('lets readers and shared guests comment without changing page content, and confines all endpoints to current access', async () => {
    const root = await post(reader, 'Una pregunta');
    const reply = await post(guest, 'Una respuesta', root.id);
    const nested = await post(owner, 'Seguimiento', reply.id);
    expect(nested).toMatchObject({ rootId: root.id, parentId: reply.id, depth: 2 });
    expect((await comments.read(owner, documentId, root.id)).replyCount).toBe(2);
    expect((await database.select().from(schema.documents).where(eq(schema.documents.id, documentId)))[0]).toMatchObject({ searchText: '', revision: 0 });
    for (const operation of [() => comments.list(outsider, documentId), () => comments.read(outsider, documentId, root.id), () => comments.mentionTargets(outsider, documentId), () => post(outsider, 'Intruso'), () => comments.react(outsider, documentId, root.id, { emoji: '👍', active: true })]) await expect(operation()).rejects.toMatchObject({ status: 404 });
    await expect(comments.create(owner, otherDocument, { id: randomUUID(), parentId: root.id, body: 'Cruzar documentos' })).rejects.toMatchObject({ status: 404 });
    await expect(comments.list(guest, otherDocument)).rejects.toMatchObject({ status: 404 });
    await expect(comments.list({ ...owner, allowedWorkspaceIds: [] }, documentId)).rejects.toMatchObject({ status: 404 });
    await database.update(schema.documents).set({ deletedAt: new Date() }).where(eq(schema.documents.id, documentId));
    await expect(comments.list(owner, documentId)).rejects.toMatchObject({ status: 404 });
    await expect(post(owner, 'En papelera')).rejects.toMatchObject({ status: 404 });
  });

  it('keeps agent and human authors distinct, rejects impersonation, and checks live consent on every mutation', async () => {
    const human = await post(owner, 'Humano');
    const automated = await post(agent, 'Agente');
    expect(automated.author).toMatchObject({ kind: 'agent', name: 'Codex', key: `agent:${agent.agentClientId}:${owner.userId}` });
    expect(automated.author.key).not.toBe(human.author.key);
    expect((await comments.read(owner, documentId, automated.id)).canEdit).toBe(false);
    await expect(comments.edit(agent, documentId, human.id, { body: 'Suplantar', expectedRevision: 0 })).rejects.toMatchObject({ status: 403 });
    await expect(comments.create(owner, documentId, { id: randomUUID(), body: 'Suplantar', actorKind: 'agent' })).rejects.toThrow();
    await database.update(schema.oauthConsent).set({ scopes: ['documents:read'] }).where(eq(schema.oauthConsent.clientId, agent.agentClientId!));
    await expect(post(agent, 'Revocado')).rejects.toMatchObject({ status: 403 });
    await database.update(schema.oauthWorkspaceGrant).set({ workspaceIds: [] }).where(eq(schema.oauthWorkspaceGrant.clientId, agent.agentClientId!));
    expect((await comments.mentionTargets(owner, documentId)).items.some(target => target.key === automated.author.key)).toBe(false);
    await expect(comments.react(agent, documentId, human.id, { emoji: '👀', active: true })).rejects.toMatchObject({ status: 403 });
    for (const name of ['list_comments', 'read_comment', 'list_comment_mention_targets']) expect(requestedToolScope({ method: 'tools/call', params: { name } })).toBe('documents:read');
    for (const name of ['create_comment', 'edit_comment', 'delete_comment', 'set_comment_reaction']) expect(requestedToolScope({ method: 'tools/call', params: { name } })).toBe('documents:write');
  });

  it('validates structured mentions against exact page access and UTF-16 text offsets', async () => {
    const directory = await comments.mentionTargets(owner, documentId);
    expect(directory.items.filter(target => target.kind === 'human').map(target => target.name).sort()).toEqual(['Gael', 'Olga', 'Rita']);
    const target = directory.items.find(target => target.kind === 'agent' && target.clientId === agent.agentClientId)!;
    expect(target).toMatchObject({ name: 'Codex', ownerName: 'Olga' });
    expect((await comments.mentionTargets(owner, documentId, 'Olg')).items[0]).toMatchObject({ name: 'Olga', kind: 'human' });
    const body = '💡 @Codex ¿Puedes revisarlo?';
    const start = body.indexOf('@');
    const root = await comments.create(owner, documentId, { id: randomUUID(), body, mentions: [{ key: target.key, start, end: start + 6 }] });
    expect(root.mentions).toEqual([expect.objectContaining({ key: target.key, name: 'Codex', kind: 'agent', userId: owner.userId, clientId: agent.agentClientId, start: 3, end: 9 })]);
    await expect(comments.create(owner, documentId, { id: randomUUID(), body: '@Saul', mentions: [{ key: `user:${outsider.userId}`, start: 0, end: 5 }] })).rejects.toMatchObject({ code: 'invalid_mention' });
    await expect(comments.create(owner, documentId, { id: randomUUID(), body, mentions: [{ key: target.key, start: 2, end: 8 }] })).rejects.toMatchObject({ code: 'invalid_mention' });
    await expect(comments.create(owner, documentId, { id: randomUUID(), body, mentions: [{ key: target.key, start, end: start + 6 }, { key: target.key, start, end: start + 6 }] })).rejects.toMatchObject({ code: 'invalid_mention' });
    expect((await comments.mentionTargets(owner, otherDocument)).items.some(item => item.userId === guest.userId)).toBe(false);
  });

  it('uses cursor pagination without skipping equal timestamps and bounds both threads and replies', async () => {
    const roots = [];
    for (let index = 0; index < 7; index++) roots.push(await post(owner, `Hilo ${index}`));
    await database.update(schema.documentComments).set({ createdAt: new Date('2026-01-01T00:00:00Z') }).where(eq(schema.documentComments.documentId, documentId));
    const first = await comments.list(owner, documentId, { limit: 3 });
    await post(owner, 'Nuevo durante el scroll');
    const second = await comments.list(owner, documentId, { limit: 3, cursor: first.nextCursor });
    const third = await comments.list(owner, documentId, { limit: 3, cursor: second.nextCursor });
    expect([...first.items, ...second.items, ...third.items].map(item => item.id)).toEqual(roots.toReversed().map(item => item.id));
    expect(third.nextCursor).toBeNull();
    const replies = [];
    for (let index = 0; index < 5; index++) replies.push(await post(guest, `Respuesta ${index}`, roots[0].id));
    const page = await comments.list(owner, documentId, { rootId: roots[0].id, limit: 2 });
    const later = await comments.list(owner, documentId, { rootId: roots[0].id, cursor: page.nextCursor, limit: 3 });
    expect([...page.items, ...later.items].map(item => item.id)).toEqual(replies.map(item => item.id));
    expect(later.nextCursor).toBeNull();
    await expect(comments.list(owner, documentId, { limit: 51 })).rejects.toThrow();
    await expect(comments.list(owner, documentId, { cursor: '9223372036854775808' })).rejects.toThrow();
    await expect(comments.list(owner, documentId, { rootId: replies[0].id })).rejects.toMatchObject({ status: 404 });
  });

  it('makes retries safe and preserves reply context when authors or moderators delete comments', async () => {
    const input = { id: randomUUID(), body: 'Original' };
    const root = await comments.create(reader, documentId, input);
    expect((await comments.create(reader, documentId, input)).id).toBe(root.id);
    expect((await comments.list(owner, documentId)).total).toBe(1);
    await expect(comments.create(owner, documentId, input)).rejects.toMatchObject({ status: 409 });
    await expect(comments.create(reader, documentId, { ...input, body: 'Cambio' })).rejects.toMatchObject({ status: 409 });
    const updated = await comments.edit(reader, documentId, root.id, { body: 'Editado', expectedRevision: 0 });
    expect(updated).toMatchObject({ body: 'Editado', revision: 1 });
    await expect(comments.edit(reader, documentId, root.id, { body: 'Edición obsoleta', expectedRevision: 0 })).rejects.toMatchObject({ status: 409 });
    await expect(comments.edit(owner, documentId, root.id, { body: 'Editar a otros', expectedRevision: 1 })).rejects.toMatchObject({ status: 403 });
    await post(guest, 'Contexto conservado', root.id);
    await expect(comments.remove(guest, documentId, root.id)).rejects.toMatchObject({ status: 403 });
    expect(await comments.remove(owner, documentId, root.id)).toMatchObject({ deleted: true, body: '', mentions: [], replyCount: 1, canEdit: false });
    expect((await comments.list(owner, documentId, { rootId: root.id })).items[0].body).toBe('Contexto conservado');
    await expect(comments.react(reader, documentId, root.id, { emoji: '👍', active: true })).rejects.toMatchObject({ status: 404 });
  });

  it('counts one reaction per identity and emoji, with independent human and agent reactions', async () => {
    const root = await post(owner, 'Reacciones');
    for (const who of [owner, owner, agent, reader]) await comments.react(who, documentId, root.id, { emoji: '👍', active: true });
    expect((await comments.read(owner, documentId, root.id)).reactions.find(item => item.emoji === '👍')).toEqual({ emoji: '👍', count: 3, mine: true });
    await comments.react(owner, documentId, root.id, { emoji: '👍', active: false });
    await comments.react(owner, documentId, root.id, { emoji: '👍', active: false });
    expect((await comments.read(owner, documentId, root.id)).reactions.find(item => item.emoji === '👍')).toEqual({ emoji: '👍', count: 2, mine: false });
    const extra = await comments.react(owner, documentId, root.id, { emoji: '👩🏽‍💻', active: true });
    expect(extra.reactions).toContainEqual({ emoji: '👩🏽‍💻', mine: true, count: 1 });
    await expect(comments.react(owner, documentId, root.id, { emoji: '😀😀', active: true })).rejects.toThrow();
    await expect(comments.react(owner, documentId, root.id, { emoji: '<script>', active: true })).rejects.toThrow();
    await expect(post(owner, ' '.repeat(10))).rejects.toThrow();
    await expect(post(owner, 'x'.repeat(5001))).rejects.toThrow();
  });

  it('recovers conversations with a page and erases their rows and reactions on permanent deletion', async () => {
    const root = await post(reader, 'Conservar al restaurar');
    await post(agent, 'Una respuesta', root.id);
    await comments.react(owner, documentId, root.id, { emoji: '❤️', active: true });
    await database.update(schema.documents).set({ deletedAt: new Date(), deletionId: randomUUID(), revision: 1 }).where(eq(schema.documents.id, documentId));
    await service.recoverDocument(owner, { id: documentId, expectedRevision: 1, operationId: randomUUID() });
    expect(await comments.read(owner, documentId, root.id)).toMatchObject({ body: 'Conservar al restaurar', replyCount: 1 });
    await database.update(schema.documents).set({ deletedAt: new Date(), deletionId: randomUUID(), revision: 3 }).where(eq(schema.documents.id, documentId));
    await service.recoverDocument(owner, { id: documentId, expectedRevision: 3, operationId: randomUUID() }, true);
    expect(await database.select().from(schema.documentComments).where(eq(schema.documentComments.documentId, documentId))).toEqual([]);
    expect(await database.select().from(schema.commentReactions).where(eq(schema.commentReactions.commentId, root.id))).toEqual([]);
    await expect(comments.read(owner, documentId, root.id)).rejects.toMatchObject({ status: 404 });
  });

  it('anonymizes copied human profiles and mention recipients when an account is removed', async () => {
    const person = { userId: randomUUID() };
    await database.insert(schema.user).values({ id: person.userId, name: 'Temporal', email: `${person.userId}@example.test` });
    await database.insert(schema.workspaceMembers).values({ workspaceId, userId: person.userId, role: 'viewer' });
    const root = await post(person, 'Mi aportación');
    const reply = await comments.create(owner, documentId, { id: randomUUID(), parentId: root.id, body: '@Temporal gracias', mentions: [{ key: `user:${person.userId}`, start: 0, end: 9 }] });
    await service.deleteAccount(person, 'Temporal');
    expect((await comments.read(owner, documentId, root.id)).author).toMatchObject({ name: 'Cuenta eliminada', image: null });
    expect(await comments.read(owner, documentId, reply.id)).toMatchObject({ replyTo: 'Cuenta eliminada', mentions: [], body: '@Temporal gracias' });
  });
});
