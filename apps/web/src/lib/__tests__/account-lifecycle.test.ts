import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => ({
  ...await importActual<typeof import('@amate/db')>(), getDb: () => store.db,
}));
vi.mock('../collaboration', async importActual => ({
  ...await importActual<typeof import('../collaboration')>(),
  invalidatePermissions: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../image-storage', () => ({ storeImage: vi.fn().mockResolvedValue({ src: '/api/documents/image.png' }) }));

import { service } from '../service';
import { invalidatePermissions } from '../collaboration';
vi.mock('../asset-cleanup', async importActual => ({
  ...await importActual<typeof import('../asset-cleanup')>(), processAssetCleanup: vi.fn(),
}));
import { processAssetCleanup } from '../asset-cleanup';
import { storeImage } from '../image-storage';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
const expiry = () => new Date(Date.now() + 3_600_000);

async function person(name = 'Persona de prueba') {
  const userId = randomUUID();
  const email = `${userId}@example.test`;
  await database.insert(schema.user).values({ id: userId, name, email });
  return { userId, name, email };
}
async function member(workspaceId: string, userId: string, role: 'admin' | 'editor' | 'reader') {
  await database.insert(schema.workspaceMembers).values({ workspaceId, userId, role });
}
async function content(workspaceId: string, userId: string) {
  const id = randomUUID();
  await database.insert(schema.documents).values({ id, workspaceId, title: 'Contenido', createdBy: userId });
  await database.insert(schema.documentSnapshots).values({ id: randomUUID(), documentId: id, state: Buffer.from([1, 2, 3]), revision: '1', markdown: 'Texto conservado', createdBy: userId });
  await database.insert(schema.documentUpdates).values({ documentId: id, update: Buffer.from([4, 5]) });
  await database.insert(schema.operations).values({ id: randomUUID(), documentId: id, userId, kind: 'metadata', fingerprint: 'test', result: '{}' });
  return id;
}

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  }
}, 30_000);
beforeEach(async () => {
  await postgres.exec('TRUNCATE "user" CASCADE');
  vi.mocked(invalidatePermissions).mockReset().mockResolvedValue(undefined);
  vi.mocked(processAssetCleanup).mockReset().mockResolvedValue({ steps: 1, removed: 0, failed: 0 });
  vi.mocked(storeImage).mockReset().mockResolvedValue({ src: '/api/documents/image.png' });
});
afterAll(async () => { await postgres.close(); });

describe('Abandonar espacios', () => {
  it('permite salir a un lector, retira su consentimiento del espacio y conserva sus otros accesos', async () => {
    const admin = await person(); const reader = await person();
    const space = await service.createWorkspace(admin, 'Equipo');
    const other = await service.createWorkspace(reader, 'Personal');
    await member(space.id, reader.userId, 'reader');
    await database.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), userId: reader.userId, clientId: 'assistant', workspaceIds: [space.id, other.id] });

    await expect(service.leaveWorkspace(reader, space.id, 'Equipo')).resolves.toMatchObject({ success: true });
    expect((await service.listWorkspaces(reader)).map(row => row.id)).toEqual([other.id]);
    await expect(service.listDocuments(reader, space.id)).rejects.toMatchObject({ status: 404 });
    expect((await database.select().from(schema.oauthWorkspaceGrant))[0].workspaceIds).toEqual([other.id]);
    expect(invalidatePermissions).toHaveBeenCalledWith(space.id, reader.userId);
    expect(processAssetCleanup).not.toHaveBeenCalled();
  });

  it('valida el nombre exacto antes de cambiar la membresía', async () => {
    const admin = await person(); const editor = await person();
    const space = await service.createWorkspace(admin, 'Equipo');
    await member(space.id, editor.userId, 'editor');
    for (const confirmation of ['', 'equipo', 'Equipo ']) {
      await expect(service.leaveWorkspace(editor, space.id, confirmation)).rejects.toMatchObject({ code: 'confirmation_mismatch', status: 400 });
    }
    expect(await service.listWorkspaces(editor)).toHaveLength(1);
    expect(invalidatePermissions).not.toHaveBeenCalled();
  });

  it('bloquea al último administrador, aunque sea el único miembro', async () => {
    const admin = await person();
    const space = await service.createWorkspace(admin, 'Personal');
    await expect(service.leaveWorkspace(admin, space.id, 'Personal')).rejects.toMatchObject({ code: 'last_admin', status: 409 });
    expect(await service.listWorkspaces(admin)).toHaveLength(1);
  });

  it('serializa dos abandonos de administradores para conservar al menos uno', async () => {
    const first = await person(); const second = await person();
    const space = await service.createWorkspace(first, 'Equipo');
    await member(space.id, second.userId, 'admin');
    const results = await Promise.allSettled([
      service.leaveWorkspace(first, space.id, 'Equipo'),
      service.leaveWorkspace(second, space.id, 'Equipo'),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(result => result.status === 'rejected');
    expect(rejected && rejected.status === 'rejected' && rejected.reason).toMatchObject({ code: 'last_admin' });
    expect(await database.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.workspaceId, space.id))).toHaveLength(1);
  });

  it('devuelve éxito con advertencia si falla el aviso después de retirar el acceso', async () => {
    const admin = await person(); const reader = await person();
    const space = await service.createWorkspace(admin, 'Equipo');
    await member(space.id, reader.userId, 'reader');
    vi.mocked(invalidatePermissions).mockRejectedValueOnce(new Error('offline'));
    const result = await service.leaveWorkspace(reader, space.id, 'Equipo');
    expect(result).toMatchObject({ success: true, warning: expect.any(String) });
    expect(await service.listWorkspaces(reader)).toEqual([]);
  });
});

describe('Eliminar espacios', () => {
  it('exige rol administrador y confirmación escrita sin revelar espacios ajenos', async () => {
    const admin = await person(); const reader = await person(); const outsider = await person();
    const space = await service.createWorkspace(admin, 'Equipo');
    await member(space.id, reader.userId, 'reader');
    await expect(service.deleteWorkspace(reader, space.id, 'Equipo')).rejects.toMatchObject({ status: 403 });
    await expect(service.deleteWorkspace(outsider, space.id, 'Equipo')).rejects.toMatchObject({ status: 404 });
    await expect(service.deleteWorkspace(admin, space.id, 'Otra cosa')).rejects.toMatchObject({ code: 'confirmation_mismatch', status: 400 });
    expect(await service.listWorkspaces(admin)).toHaveLength(1);
    expect(processAssetCleanup).not.toHaveBeenCalled();
  });

  it('elimina permanentemente contenido, operaciones, invitaciones y membresías sin tocar otro espacio', async () => {
    const owner = await person(); const admin = await person();
    const space = await service.createWorkspace(owner, 'Equipo');
    const other = await service.createWorkspace(owner, 'Otro');
    await member(space.id, admin.userId, 'admin');
    const deletedDoc = await content(space.id, owner.userId);
    const retainedDoc = await content(other.id, owner.userId);
    await database.insert(schema.workspaceInvitations).values({ id: randomUUID(), workspaceId: space.id, email: 'invite@example.test', role: 'reader', invitedBy: owner.userId, tokenHash: randomUUID(), expiresAt: expiry() });
    await database.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), userId: owner.userId, clientId: 'assistant', workspaceIds: [space.id, other.id] });

    await expect(service.deleteWorkspace(admin, space.id, 'Equipo')).resolves.toMatchObject({ success: true });
    expect(await database.select().from(schema.workspaces).where(eq(schema.workspaces.id, space.id))).toEqual([]);
    expect(await database.select().from(schema.documents).where(eq(schema.documents.id, deletedDoc))).toEqual([]);
    expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, deletedDoc))).toEqual([]);
    expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, deletedDoc))).toEqual([]);
    expect(await database.select().from(schema.operations).where(eq(schema.operations.documentId, deletedDoc))).toEqual([]);
    expect(await database.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.workspaceId, space.id))).toEqual([]);
    expect(await database.select().from(schema.workspaceInvitations).where(eq(schema.workspaceInvitations.workspaceId, space.id))).toEqual([]);
    expect(await database.select().from(schema.documents).where(eq(schema.documents.id, retainedDoc))).toHaveLength(1);
    expect((await database.select().from(schema.oauthWorkspaceGrant))[0].workspaceIds).toEqual([other.id]);
    expect(invalidatePermissions).toHaveBeenCalledWith(space.id, admin.userId);
    expect(processAssetCleanup).toHaveBeenCalledWith({ prefix: `images/${space.id}/`, maxSteps: 2 });
  });

  it('informa una purga pendiente sin declarar fallida una eliminación ya confirmada', async () => {
    const admin = await person(); const space = await service.createWorkspace(admin, 'Equipo');
    vi.mocked(processAssetCleanup).mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(service.deleteWorkspace(admin, space.id, 'Equipo')).resolves.toMatchObject({ success: true, warning: expect.any(String) });
    expect(await service.listWorkspaces(admin)).toEqual([]);
  });
});

describe('Eliminar cuenta', () => {
  it('protege la última cuenta si Amate Server exige invitación', async () => {
    vi.stubEnv('AMATE_EDITION', 'community');
    vi.stubEnv('BETTER_AUTH_URL', 'https://amate.example.org');
    try {
      const actor = await person();
      await expect(service.deleteAccount(actor, actor.name)).rejects.toMatchObject({ code: 'last_account' });
      await person('Otra persona');
      await expect(service.deleteAccount(actor, actor.name)).resolves.toMatchObject({ success: true });
    } finally { vi.unstubAllEnvs(); }
  });

  it('revierte la eliminación si hay más espacios que los confirmados', async () => {
    const actor = await person();
    const space = await service.createWorkspace(actor, 'Personal');
    await expect(service.deleteAccount(actor, actor.name, [])).rejects.toMatchObject({ code: 'conflict' });
    expect(await database.select().from(schema.workspaces)).toEqual([expect.objectContaining({ id: space.id })]);
    await expect(service.deleteAccount(actor, actor.name, [space.id])).resolves.toMatchObject({ success: true });
  });

  it('contrasta la confirmación con el nombre actual almacenado, no con el nombre anterior', async () => {
    const actor = await person('Nombre anterior');
    await database.update(schema.user).set({ name: 'Nombre actual' }).where(eq(schema.user.id, actor.userId));
    await expect(service.deleteAccount(actor, 'Nombre anterior')).rejects.toMatchObject({ code: 'confirmation_mismatch', status: 400 });
    expect(await database.select().from(schema.user).where(eq(schema.user.id, actor.userId))).toHaveLength(1);
    await expect(service.deleteAccount(actor, 'Nombre actual')).resolves.toMatchObject({ success: true });
  });

  it('revoca sesiones y OAuth, elimina espacios personales y conserva los compartidos con otro administrador', async () => {
    const actor = await person('Cuenta a eliminar'); const survivor = await person();
    const personal = await service.createWorkspace(actor, 'Personal');
    const shared = await service.createWorkspace(actor, 'Compartido');
    await member(shared.id, survivor.userId, 'admin');
    const personalDoc = await content(personal.id, actor.userId);
    const sharedDoc = await content(shared.id, actor.userId);
    const sessionId = randomUUID(); const clientId = randomUUID(); const refreshId = randomUUID();
    await database.insert(schema.session).values({ id: sessionId, userId: actor.userId, token: randomUUID(), expiresAt: expiry() });
    await database.insert(schema.account).values({ id: randomUUID(), userId: actor.userId, accountId: actor.userId, providerId: 'credential', password: 'hash' });
    await database.insert(schema.oauthClient).values({ id: randomUUID(), clientId, redirectUris: ['https://example.test/callback'] });
    await database.insert(schema.oauthRefreshToken).values({ id: refreshId, clientId, userId: actor.userId, sessionId, token: randomUUID(), scopes: ['documents:read'], createdAt: new Date(), expiresAt: expiry() });
    await database.insert(schema.oauthAccessToken).values({ id: randomUUID(), clientId, userId: actor.userId, sessionId, refreshId, token: randomUUID(), scopes: ['documents:read'], createdAt: new Date(), expiresAt: expiry() });
    await database.insert(schema.oauthConsent).values({ id: randomUUID(), userId: actor.userId, clientId, scopes: ['documents:read'], createdAt: new Date(), updatedAt: new Date() });
    await database.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), userId: actor.userId, clientId, workspaceIds: [shared.id] });
    await database.insert(schema.verification).values({ id: randomUUID(), identifier: randomUUID(), value: actor.userId, expiresAt: expiry() });
    await database.insert(schema.accountActivations).values({ id: randomUUID(), email: actor.email, tokenHash: randomUUID(), expiresAt: expiry() });

    await expect(service.deleteAccount(actor, actor.name)).resolves.toMatchObject({ success: true });
    expect(await database.select().from(schema.user).where(eq(schema.user.id, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.session).where(eq(schema.session.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.account).where(eq(schema.account.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.oauthConsent).where(eq(schema.oauthConsent.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.oauthWorkspaceGrant).where(eq(schema.oauthWorkspaceGrant.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.verification).where(eq(schema.verification.value, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.accountActivations).where(eq(schema.accountActivations.email, actor.email))).toEqual([]);
    expect(await database.select().from(schema.workspaces).where(eq(schema.workspaces.id, personal.id))).toEqual([]);
    expect(await database.select().from(schema.documents).where(eq(schema.documents.id, personalDoc))).toEqual([]);
    expect((await database.select().from(schema.workspaces).where(eq(schema.workspaces.id, shared.id)))[0].createdBy).toBe(survivor.userId);
    expect((await database.select().from(schema.documents).where(eq(schema.documents.id, sharedDoc)))[0].createdBy).toBe(survivor.userId);
    expect((await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, sharedDoc)))[0]).toMatchObject({ markdown: 'Texto conservado', createdBy: null });
    expect(await database.select().from(schema.operations).where(eq(schema.operations.userId, actor.userId))).toEqual([]);
    expect(await database.select().from(schema.oauthClient).where(eq(schema.oauthClient.clientId, clientId))).toHaveLength(1);
    expect(processAssetCleanup).toHaveBeenCalledWith({ prefix: `images/${personal.id}/`, maxSteps: 2 });
    expect(processAssetCleanup).not.toHaveBeenCalledWith(expect.objectContaining({ prefix: `images/${shared.id}/` }));
    expect(invalidatePermissions).toHaveBeenCalledWith(shared.id, actor.userId);
  });

  it('conserva referencias y documentos de espacios que la cuenta había abandonado antes', async () => {
    const actor = await person(); const survivor = await person();
    const space = await service.createWorkspace(actor, 'Antiguo');
    await member(space.id, survivor.userId, 'admin');
    const documentId = await content(space.id, actor.userId);
    await service.leaveWorkspace(actor, space.id, 'Antiguo');
    await service.deleteAccount(actor, actor.name);
    expect((await database.select().from(schema.workspaces).where(eq(schema.workspaces.id, space.id)))[0].createdBy).toBe(survivor.userId);
    expect((await database.select().from(schema.documents).where(eq(schema.documents.id, documentId)))[0].createdBy).toBe(survivor.userId);
  });

  it('borra el perfil humano de la autoría conservada, incluso en bloques ocultos, y conserva la identidad de los agentes', async () => {
    const actor = await person('Perfil que debe eliminarse'); const survivor = await person('Administradora');
    const space = await service.createWorkspace(survivor, 'Equipo compartido');
    await member(space.id, actor.userId, 'editor');
    const documentId = await content(space.id, survivor.userId);
    const clientId = randomUUID();
    await database.insert(schema.oauthClient).values({ id: randomUUID(), clientId, userId: actor.userId, name: 'Codex', icon: 'https://example.test/codex.png', redirectUris: ['https://example.test/callback'] });
    const actorKey = `user:${actor.userId}`;
    const common = { documentId, beforeMarkdown: 'Antes', afterMarkdown: 'Texto compartido conservado', changeKind: 'content' as const };
    await database.insert(schema.documentBlockEditors).values([
      { ...common, id: randomUUID(), blockId: 'visible', actorKey, actorKind: 'human', userId: actor.userId, name: actor.name, image: 'https://example.test/private-profile.png' },
      { ...common, id: randomUUID(), blockId: 'oculto', active: false, actorKey, actorKind: 'human', userId: actor.userId, name: actor.name, image: 'https://example.test/private-profile.png' },
      { ...common, id: randomUUID(), blockId: 'visible', actorKey: `user:${survivor.userId}`, actorKind: 'human', userId: survivor.userId, name: survivor.name, image: 'https://example.test/admin.png' },
      { ...common, id: randomUUID(), blockId: 'visible', actorKey: `agent:${clientId}:${actor.userId}`, actorKind: 'agent', userId: actor.userId, clientId, name: 'Codex', image: 'https://example.test/codex.png' },
    ]);
    // The author can have left a workspace created entirely by someone else.
    await service.leaveWorkspace(actor, space.id, 'Equipo compartido');

    await expect(service.deleteAccount(actor, actor.name)).resolves.toMatchObject({ success: true });
    const retained = await database.select().from(schema.documentBlockEditors).where(eq(schema.documentBlockEditors.documentId, documentId));
    expect(retained).toHaveLength(4);
    expect(retained.filter(row => row.actorKey === actorKey)).toEqual(expect.arrayContaining([
      expect.objectContaining({ blockId: 'visible', userId: null, name: 'Cuenta eliminada', image: null, afterMarkdown: common.afterMarkdown }),
      expect.objectContaining({ blockId: 'oculto', active: false, userId: null, name: 'Cuenta eliminada', image: null, afterMarkdown: common.afterMarkdown }),
    ]));
    expect(retained.find(row => row.userId === survivor.userId)).toMatchObject({ name: survivor.name, image: 'https://example.test/admin.png' });
    expect(retained.find(row => row.actorKind === 'agent')).toMatchObject({ userId: null, clientId, name: 'Codex', image: 'https://example.test/codex.png', afterMarkdown: common.afterMarkdown });
    expect(await database.select().from(schema.oauthClient).where(eq(schema.oauthClient.clientId, clientId))).toEqual([]);
    expect(await service.listBlockEditors(survivor, documentId)).toMatchObject({ blocks: [{ blockId: 'visible', editors: expect.arrayContaining([
      expect.objectContaining({ actor: expect.objectContaining({ key: actorKey, name: 'Cuenta eliminada', image: null }) }),
    ]) }] });
  });

  it('impide dejar un espacio compartido sin administrador y revierte cualquier borrado previo', async () => {
    const actor = await person(); const reader = await person();
    const personal = await service.createWorkspace(actor, 'Personal');
    const shared = await service.createWorkspace(actor, 'Compartido');
    await member(shared.id, reader.userId, 'reader');
    const documentId = await content(personal.id, actor.userId);
    await database.insert(schema.session).values({ id: randomUUID(), userId: actor.userId, token: randomUUID(), expiresAt: expiry() });
    await expect(service.deleteAccount(actor, actor.name)).rejects.toMatchObject({ code: 'last_admin', status: 409 });
    expect(await database.select().from(schema.user).where(eq(schema.user.id, actor.userId))).toHaveLength(1);
    expect(await service.listWorkspaces(actor)).toHaveLength(2);
    expect(await database.select().from(schema.documents).where(eq(schema.documents.id, documentId))).toHaveLength(1);
    expect(await database.select().from(schema.session).where(eq(schema.session.userId, actor.userId))).toHaveLength(1);
    expect(invalidatePermissions).not.toHaveBeenCalled();
    expect(processAssetCleanup).not.toHaveBeenCalled();
  });
});

describe('Límite de autorización de acciones de configuración', () => {
  it('revalida permiso de imagen al subir y rechaza cargas después de abandonar el espacio', async () => {
    const admin = await person(); const actor = await person();
    const space = await service.createWorkspace(admin, 'Equipo');
    const documentId = await content(space.id, admin.userId);
    await member(space.id, actor.userId, 'reader');
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(service.uploadImage(actor, documentId, bytes, 'image/png')).rejects.toMatchObject({ status: 403 });
    expect(storeImage).not.toHaveBeenCalled();
    await service.changeMember(admin, space.id, actor.userId, 'editor');
    await service.uploadImage(actor, documentId, bytes, 'image/png');
    expect(storeImage).toHaveBeenCalledWith(`images/${space.id}/${documentId}`, documentId, bytes, 'image/png');
    await service.leaveWorkspace(actor, space.id, 'Equipo');
    await expect(service.uploadImage(actor, documentId, bytes, 'image/png')).rejects.toMatchObject({ status: 404 });
    expect(storeImage).toHaveBeenCalledTimes(1);
  });

  it('rechaza autorizaciones MCP incluso con rol administrador y consentimiento del espacio', async () => {
    const admin = await person(); const space = await service.createWorkspace(admin, 'Equipo');
    const mcpActor = { userId: admin.userId, allowedWorkspaceIds: [space.id] };
    await expect(service.leaveWorkspace(mcpActor, space.id, 'Equipo')).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    await expect(service.deleteWorkspace(mcpActor, space.id, 'Equipo')).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    await expect(service.deleteAccount(mcpActor, admin.name)).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    expect(await service.listWorkspaces(admin)).toHaveLength(1);
    expect(await database.select().from(schema.workspaceMembers).where(and(eq(schema.workspaceMembers.workspaceId, space.id), eq(schema.workspaceMembers.userId, admin.userId)))).toHaveLength(1);
  });
});
