import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as schema from '../../packages/db/src/schema';
import { createDocument as createYDocument, readDocument as readYDocument } from '../../packages/editor/src';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
const transport = vi.hoisted(() => ({
  call: vi.fn<(identity: { documentId: string; workspaceId: string }, action: string, input?: { reason?: string }) => Promise<unknown>>(async (_identity, action) => {
    if (action !== 'snapshot') throw new Error('Una carpeta no debe invocar el transporte de contenido.');
    return { success: true };
  }),
  invalidate: vi.fn().mockResolvedValue(undefined),
}));
// SQL, hierarchy, authorization and Yjs creation are real. Only the separately
// tested collaboration transport is replaced, so folders must never call it.
vi.mock('../../apps/web/src/lib/collaboration', async importActual => {
  const actual = await importActual<typeof import('../../apps/web/src/lib/collaboration')>();
  return { ...actual, callCollaboration: transport.call, invalidatePermissions: transport.invalidate };
});
vi.mock('@amate/db', async importActual => {
  const actual = await importActual<typeof import('../../packages/db/src/index')>();
  return { ...actual, getDb: () => store.db };
});
import { service, type Actor } from '../../apps/web/src/lib/service';
import { knowledge } from '../../apps/web/src/lib/knowledge';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
const admin = { userId: randomUUID() };
const editor = { userId: randomUUID() };
const reader = { userId: randomUUID() };
const outsider = { userId: randomUUID() };
let workspaceId: string;
let otherWorkspaceId: string;

async function migrations() {
  return (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort();
}

beforeAll(async () => {
  for (const file of await migrations()) await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  for (const actor of [admin, editor, reader, outsider]) {
    await database.insert(schema.user).values({ id: actor.userId, name: 'Prueba de carpetas', email: `${actor.userId}@example.test` });
  }
});
beforeEach(async () => {
  vi.clearAllMocks();
  workspaceId = (await service.createWorkspace(admin, `Carpetas ${randomUUID()}`)).id;
  otherWorkspaceId = (await service.createWorkspace(outsider, `Otro espacio ${randomUUID()}`)).id;
  await database.insert(schema.workspaceMembers).values([
    { workspaceId, userId: editor.userId, role: 'editor' },
    { workspaceId, userId: reader.userId, role: 'reader' },
    { workspaceId: otherWorkspaceId, userId: admin.userId, role: 'admin' },
  ]);
});
afterAll(async () => { await postgres.close(); });

async function folder(title: string, parentId?: string, actor: Actor = admin) {
  return service.createDocument(actor, { workspaceId, title, kind: 'folder', ...(parentId ? { parentId } : {}) });
}

describe('Carpetas con PostgreSQL y dominio reales', () => {
  it('resolves open and named chat locations only inside the readable subtree', async () => {
    const hidden = await folder('Dirección');
    const shared = await folder('Edición', hidden.id);
    const visible = await service.createDocument(admin, { workspaceId, parentId: shared.id, title: 'Versiones' });
    const sibling = await folder('Versiones', hidden.id);
    const foreign = await service.createDocument(outsider, { workspaceId: otherWorkspaceId, title: 'Versiones', kind: 'folder' });
    await database.insert(schema.documentShares).values({ id: randomUUID(), workspaceId, documentId: shared.id,
      userId: outsider.userId, email: outsider.userId + '@example.test', role: 'reader', createdBy: admin.userId });
    const actor = { ...outsider, allowedWorkspaceIds: [workspaceId] };
    const question = 'Busca Versiones en Dirección';
    const context = await knowledge.conversationLocations(actor, workspaceId, question, shared.id, [visible.id, hidden.id, foreign.id]);
    expect(context.openLocation).toMatchObject({ id: shared.id, kind: 'folder', path: 'Edición', parent: null,
      children: [{ id: visible.id, title: 'Versiones', kind: 'page' }] });
    expect(context.namedLocations).toEqual([{ id: visible.id, title: 'Versiones', kind: 'page', path: 'Edición / Versiones', role: 'reader' }]);
    expect(context.previousWrites).toEqual([{ id: visible.id, title: 'Versiones', kind: 'page', path: 'Edición / Versiones', role: 'reader', parentId: shared.id }]);
    for (const inaccessible of [hidden, sibling, foreign]) {
      expect((await knowledge.conversationLocations(actor, workspaceId, question, inaccessible.id)).openLocation).toBeUndefined();
    }
    await database.update(schema.documentShares).set({ role: 'viewer' }).where(eq(schema.documentShares.documentId, shared.id));
    const basic = await knowledge.conversationLocations(actor, workspaceId, question, visible.id);
    expect(basic.openLocation).toMatchObject({ id: visible.id, path: 'Edición / Versiones', role: 'viewer', summary: undefined, outline: undefined });
    await database.delete(schema.documentShares).where(eq(schema.documentShares.documentId, shared.id));
    await expect(knowledge.conversationLocations(actor, workspaceId, question, shared.id)).rejects.toMatchObject({ status: 404 });
  });

  it('replays an interrupted creation once and keeps the operation bound to its author, workspace and inputs', async () => {
    const input = { workspaceId, title: 'Fuentes del presupuesto', operationId: randomUUID() };
    const [first, repeated] = await Promise.all([service.createDocument(admin, input), service.createDocument(admin, input)]);
    expect(first).toEqual(repeated);
    expect((await service.listDocuments(admin, workspaceId)).filter(page => page.title === input.title)).toHaveLength(1);
    await expect(service.createDocument(admin, { ...input, title: 'Otro nombre' })).rejects.toMatchObject({ status: 409 });
    await expect(service.createDocument(editor, input)).rejects.toMatchObject({ status: 409 });
    await expect(service.createDocument(admin, { ...input, workspaceId: otherWorkspaceId })).rejects.toMatchObject({ status: 409 });
  });
  it('checks workspace roles for private images and disallows uploads to folders or deleted pages', async () => {
    const page = await service.createDocument(admin, { workspaceId, title: 'Con imágenes' });
    const root = await folder('Sin imágenes');
    const directory = `images/${workspaceId}/${page.id}`;
    expect(await service.imageDirectory(reader, page.id)).toBe(directory);
    expect(await service.imageDirectory(editor, page.id, 'editor')).toBe(directory);
    await expect(service.imageDirectory(reader, page.id, 'editor')).rejects.toMatchObject({ status: 403 });
    await expect(service.uploadImage(reader, page.id, new Uint8Array(), 'image/png')).rejects.toMatchObject({ status: 403 });
    await expect(service.imageDirectory(outsider, page.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.imageDirectory({ ...admin, allowedWorkspaceIds: [] }, page.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.imageDirectory(admin, root.id, 'editor')).rejects.toMatchObject({ status: 400, code: 'folder_content' });
    await database.update(schema.documents).set({ deletedAt: new Date() }).where(eq(schema.documents.id, page.id));
    await expect(service.imageDirectory(admin, page.id)).rejects.toMatchObject({ status: 404 });
    const activePage = await service.createDocument(admin, { workspaceId, title: 'Acceso revocado a imágenes' });
    await database.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, editor.userId));
    await expect(service.imageDirectory(editor, activePage.id)).rejects.toMatchObject({ status: 404 });
  });
  it('anida carpetas y páginas y conserva las carpetas como metadatos sin Yjs', async () => {
    const root = await folder('ArchivoDocumental');
    const child = await folder('Carpeta hija', root.id, editor);
    const page = await service.createDocument(editor, { workspaceId, parentId: child.id, title: 'ArchivoDocumental página', markdown: '# Documento\n\nTexto compartido.' });
    expect(root).toMatchObject({ kind: 'folder', markdown: '', sections: [], revision: '0', metadataRevision: 0 });
    expect(child).toMatchObject({ kind: 'folder', parentId: root.id });
    expect(page).toMatchObject({ kind: 'page', parentId: child.id });
    expect(page.markdown).toContain('Texto compartido.');
    expect(await service.readDocument(reader, root.id)).toMatchObject({ kind: 'folder', markdown: '', sections: [], revision: '0', metadataRevision: 0, role: 'reader' });
    expect(await service.listDocuments(reader, workspaceId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: root.id, kind: 'folder', parentId: null }),
      expect.objectContaining({ id: child.id, kind: 'folder', parentId: root.id }),
      expect.objectContaining({ id: page.id, kind: 'page', parentId: child.id }),
    ]));
    const found = await service.searchDocuments(reader, 'ArchivoDocumental', workspaceId);
    expect(found.map(row => [row.id, row.kind])).toEqual(expect.arrayContaining([[root.id, 'folder'], [page.id, 'page']]));
    const folderIds = [root.id, child.id];
    expect(await database.select().from(schema.documentSnapshots).where(inArray(schema.documentSnapshots.documentId, folderIds))).toHaveLength(0);
    expect(await database.select().from(schema.documentUpdates).where(inArray(schema.documentUpdates.documentId, folderIds))).toHaveLength(0);
    const snapshots = await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, page.id));
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.state.byteLength).toBeGreaterThan(0);
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('rechaza Markdown en carpetas, incluido el texto vacío, sin insertar contenido', async () => {
    for (const markdown of ['', '# Contenido no permitido']) {
      await expect(service.createDocument(editor, { workspaceId, title: 'Inválida', kind: 'folder', markdown })).rejects.toMatchObject({ status: 400, code: 'folder_content' });
    }
    await expect(service.createDocument(reader, { workspaceId, title: 'Prohibida', kind: 'folder', markdown: '' })).rejects.toMatchObject({ status: 403 });
    expect(await service.listDocuments(admin, workspaceId)).toEqual([]);
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('aplica roles y consentimiento al leer y modificar la jerarquía de carpetas', async () => {
    const root = await folder('Carpeta autorizada');
    await expect(service.readDocument(outsider, root.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.readDocument({ ...admin, allowedWorkspaceIds: [otherWorkspaceId] }, root.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.createDocument(reader, { workspaceId, title: 'Sin permiso', kind: 'folder' })).rejects.toMatchObject({ status: 403 });
    await expect(service.updateDocument(reader, { id: root.id, title: 'Sin permiso', expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    await expect(service.deleteDocument(reader, { id: root.id, expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    const renamed = await service.updateDocument(editor, { id: root.id, title: 'Nombre autorizado', expectedRevision: 0, operationId: randomUUID() });
    expect(renamed).toMatchObject({ kind: 'folder', revision: 1, title: 'Nombre autorizado' });
    expect(await service.readDocument(reader, root.id)).toMatchObject({ revision: '1', metadataRevision: 1, role: 'reader', markdown: '', sections: [] });
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('rechaza sesión, edición e historial de carpetas después de comprobar el acceso', async () => {
    const root = await folder('Solo organización');
    const versionId = randomUUID();
    const operations: { name: string; write: boolean; invoke: (actor: Actor) => Promise<unknown> }[] = [
      { name: 'session', write: false, invoke: actor => service.documentSession(actor, root.id) },
      { name: 'edit', write: true, invoke: actor => service.editDocument(actor, { id: root.id, expectedRevision: '0', markdown: '# Prohibido', operationId: randomUUID() }) },
      { name: 'section', write: true, invoke: actor => service.editSection(actor, { id: root.id, sectionId: randomUUID(), expectedHash: 'a'.repeat(64), markdown: '# Prohibido', operationId: randomUUID() }) },
      { name: 'versions', write: false, invoke: actor => service.listVersions(actor, root.id) },
      { name: 'version', write: false, invoke: actor => service.readVersion(actor, root.id, versionId) },
      { name: 'restore', write: true, invoke: actor => service.restoreVersion(actor, root.id, versionId, '0') },
    ];
    for (const operation of operations) {
      await expect(operation.invoke(admin), operation.name).rejects.toMatchObject({ status: 400, code: 'folder_content' });
      await expect(operation.invoke(outsider), operation.name).rejects.toMatchObject({ status: 404 });
      await expect(operation.invoke({ ...admin, allowedWorkspaceIds: [] }), operation.name).rejects.toMatchObject({ status: 404 });
      await expect(operation.invoke(reader), operation.name).rejects.toMatchObject({ status: operation.write ? 403 : 400 });
    }
    expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, root.id))).toHaveLength(0);
    expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, root.id))).toHaveLength(0);
    expect(await database.select().from(schema.operations).where(eq(schema.operations.documentId, root.id))).toHaveLength(0);
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('mueve y renombra carpetas con revisión optimista sin ciclos ni padres de otro espacio', async () => {
    const first = await folder('Primera');
    const second = await folder('Segunda');
    const nested = await folder('Anidada', first.id);
    const page = await service.createDocument(admin, { workspaceId, parentId: nested.id, title: 'Página interior' });
    const external = await service.createDocument(admin, { workspaceId: otherWorkspaceId, title: 'Carpeta externa', kind: 'folder' });
    await service.updateDocument(editor, { id: nested.id, title: 'Nombre actualizado', expectedRevision: 0, operationId: randomUUID() });
    await expect(service.updateDocument(editor, { id: nested.id, title: 'Nombre obsoleto', expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    const move = { id: nested.id, parentId: second.id, expectedRevision: 1, operationId: randomUUID() };
    expect(await service.moveDocument(editor, move)).toMatchObject({ parentId: second.id, kind: 'folder', revision: 2 });
    expect(await service.moveDocument(editor, move)).toMatchObject({ parentId: second.id, revision: 2 });
    await expect(service.moveDocument(editor, { ...move, parentId: first.id })).rejects.toMatchObject({ status: 409 });
    await expect(service.moveDocument(editor, { id: nested.id, parentId: first.id, expectedRevision: 1, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    await expect(service.moveDocument(admin, { id: second.id, parentId: second.id, expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 400, code: 'cycle' });
    await expect(service.moveDocument(admin, { id: second.id, parentId: page.id, expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 400, code: 'cycle' });
    await expect(service.moveDocument(admin, { id: first.id, parentId: external.id, expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 400, code: 'invalid_parent' });
    await expect(service.createDocument(admin, { workspaceId, parentId: external.id, title: 'Cruce inválido', kind: 'folder' })).rejects.toMatchObject({ status: 400, code: 'invalid_parent' });
    await expect(service.moveDocument(admin, { id: first.id, parentId: randomUUID(), expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 400, code: 'invalid_parent' });
    const listed = await service.listDocuments(reader, workspaceId);
    expect(listed.find(row => row.id === page.id)).toMatchObject({ parentId: nested.id, kind: 'page' });
    expect(listed.find(row => row.id === nested.id)).toMatchObject({ parentId: second.id, title: 'Nombre actualizado', revision: 2 });
    expect(await service.moveDocument(editor, { id: nested.id, parentId: null, expectedRevision: 2, operationId: randomUUID() })).toMatchObject({ parentId: null, revision: 3, kind: 'folder' });
    expect(await database.select().from(schema.documentSnapshots).where(inArray(schema.documentSnapshots.documentId, [first.id, second.id, nested.id]))).toHaveLength(0);
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('elimina subárboles mixtos y pide snapshots solo para las páginas antes de revocar su acceso', async () => {
    const root = await folder('Eliminar este árbol');
    const page = await service.createDocument(editor, { workspaceId, parentId: root.id, title: 'Página intermedia', markdown: 'Texto preservado en historial.' });
    const child = await folder('Carpeta bajo página', page.id);
    const leaf = await service.createDocument(editor, { workspaceId, parentId: child.id, title: 'Página final' });
    const empty = await folder('Carpeta vacía', root.id);
    const survivor = await folder('Conservar esta carpeta');
    const pageIds = [page.id, leaf.id];
    const folderIds = [root.id, child.id, empty.id];
    const allIds = [...folderIds, ...pageIds];
    await expect(service.deleteDocument(editor, { id: root.id, expectedRevision: 1, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    expect(transport.call).not.toHaveBeenCalled();
    const deletion = { id: root.id, expectedRevision: 0, operationId: randomUUID() };
    const result = await service.deleteDocument(editor, deletion);
    expect(result).toMatchObject({ success: true });
    expect([...result.deletedIds].sort()).toEqual([...allIds].sort());
    const calls = transport.call.mock.calls;
    expect(calls.map(([identity]) => identity.documentId).sort()).toEqual([...pageIds].sort());
    for (const [identity, action, input] of calls) {
      expect(identity.workspaceId).toBe(workspaceId);
      expect(action).toBe('snapshot');
      expect(input).toEqual({ reason: 'before-delete' });
    }
    expect(transport.invalidate).toHaveBeenCalledWith(workspaceId, editor.userId);
    const deleted = await database.select().from(schema.documents).where(inArray(schema.documents.id, allIds));
    expect(deleted.every(row => row.deletedAt instanceof Date && row.revision === 1)).toBe(true);
    expect(await service.listDocuments(reader, workspaceId)).toEqual([expect.objectContaining({ id: survivor.id, kind: 'folder' })]);
    expect(await database.select().from(schema.documentSnapshots).where(inArray(schema.documentSnapshots.documentId, folderIds))).toHaveLength(0);
    expect(await database.select().from(schema.documentSnapshots).where(inArray(schema.documentSnapshots.documentId, pageIds))).toHaveLength(2);
    expect(await database.select().from(schema.documentUpdates).where(inArray(schema.documentUpdates.documentId, folderIds))).toHaveLength(0);
    await expect(service.readDocument(reader, root.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.readDocument(reader, leaf.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.createDocument(editor, { workspaceId, parentId: root.id, title: 'Hija tardía', kind: 'folder' })).rejects.toMatchObject({ status: 400, code: 'invalid_parent' });
    expect(await service.deleteDocument(editor, deletion)).toEqual(result);
    expect(transport.call).toHaveBeenCalledTimes(pageIds.length);
    await service.changeMember(admin, workspaceId, editor.userId, 'reader');
    await expect(service.deleteDocument(editor, deletion)).rejects.toMatchObject({ status: 403 });
  });

  it('elimina una carpeta vacía sin abrir un documento colaborativo', async () => {
    const empty = await folder('Sin páginas');
    expect(await service.deleteDocument(editor, { id: empty.id, expectedRevision: 0, operationId: randomUUID() })).toMatchObject({ deletedIds: [empty.id] });
    expect(transport.call).not.toHaveBeenCalled();
    expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, empty.id))).toHaveLength(0);
  });

  it('restaura el lote completo conservando snapshots y deja en papelera lo borrado antes', async () => {
    const root = await folder('Proyecto');
    const old = await service.createDocument(admin, { workspaceId, parentId: root.id, title: 'Borrada antes', markdown: 'Anterior' });
    await service.deleteDocument(admin, { id: old.id, expectedRevision: 0, operationId: randomUUID() });
    const child = await service.createDocument(admin, { workspaceId, parentId: root.id, title: 'Página', markdown: '# Contenido que vuelve' });
    await service.deleteDocument(admin, { id: root.id, expectedRevision: 0, operationId: randomUUID() });
    expect(await service.listDocuments(admin, workspaceId)).toEqual([]);
    expect(await service.readTrash(editor, child.id)).toMatchObject({ markdown: '# Contenido que vuelve' });
    const before = await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, child.id));
    const input = { id: root.id, expectedRevision: 1, operationId: randomUUID() };
    expect(await service.recoverDocument(editor, input)).toMatchObject({ ids: expect.arrayContaining([root.id, child.id]), movedToRoot: false });
    expect(await service.recoverDocument(editor, input)).toMatchObject({ success: true });
    expect((await service.listDocuments(admin, workspaceId)).map(row => row.id)).toEqual(expect.arrayContaining([root.id, child.id]));
    expect((await service.listTrash(admin, workspaceId)).map(row => row.id)).toEqual([old.id]);
    expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, child.id))).toEqual(before);
    const [metadata] = await database.select().from(schema.documents).where(eq(schema.documents.id, child.id));
    expect(metadata.parentId).toBe(root.id); expect(metadata.revision).toBe(2);
  });

  it('recupera hijos en la raíz si el padre sigue eliminado y no permite recuperar un descarte definitivo', async () => {
    const root = await folder('Padre'); const child = await folder('Hija', root.id);
    await service.deleteDocument(admin, { id: root.id, expectedRevision: 0, operationId: randomUUID() });
    expect(await service.recoverDocument(admin, { id: child.id, expectedRevision: 1, operationId: randomUUID() })).toMatchObject({ movedToRoot: true });
    expect((await service.listDocuments(admin, workspaceId))[0]).toMatchObject({ id: child.id, parentId: null });
    await service.recoverDocument(admin, { id: root.id, expectedRevision: 1, operationId: randomUUID() }, true);
    await expect(service.recoverDocument(admin, { id: root.id, expectedRevision: 2, operationId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    await expect(service.readTrash(admin, root.id)).rejects.toMatchObject({ status: 404 });
    expect(await service.listTrash(admin, workspaceId)).toEqual([]);
  });

  it('aplica el plazo exacto de 30 días, revisiones, permisos y compatibilidad con borrados antiguos', async () => {
    const root = await folder('Legado');
    await service.deleteDocument(admin, { id: root.id, expectedRevision: 0, operationId: randomUUID() });
    await database.update(schema.documents).set({ deletionId: null }).where(eq(schema.documents.id, root.id));
    const input = { id: root.id, expectedRevision: 1, operationId: randomUUID() };
    await expect(service.listTrash(reader, workspaceId)).rejects.toMatchObject({ status: 403 });
    await expect(service.readTrash(outsider, root.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.recoverDocument(reader, input)).rejects.toMatchObject({ status: 403 });
    await expect(service.recoverDocument({ ...admin, allowedWorkspaceIds: [] }, input)).rejects.toMatchObject({ status: 404 });
    await expect(service.recoverDocument(admin, { ...input, expectedRevision: 0 })).rejects.toMatchObject({ status: 409 });
    await service.recoverDocument(editor, input);
    await service.changeMember(admin, workspaceId, editor.userId, 'reader');
    await expect(service.recoverDocument(editor, input)).rejects.toMatchObject({ status: 403 });
    await service.deleteDocument(admin, { id: root.id, expectedRevision: 2, operationId: randomUUID() });
    await database.update(schema.documents).set({ deletedAt: new Date(Date.now() - 30 * 86400000) }).where(eq(schema.documents.id, root.id));
    expect(await service.listTrash(admin, workspaceId)).toEqual([]);
    await expect(service.recoverDocument(admin, { id: root.id, expectedRevision: 3, operationId: randomUUID() })).rejects.toMatchObject({ status: 410 });
    await expect(service.readTrash(admin, root.id)).rejects.toMatchObject({ status: 404 });
  });

  it('migra documentos previos a páginas conservando contenido y rechaza tipos inválidos en PostgreSQL', async () => {
    const legacy = new PGlite();
    try {
      const files = await migrations();
      const folderMigration = files.find(file => file.startsWith('0003_'));
      expect(folderMigration).toBeTruthy();
      for (const file of files.filter(file => file < folderMigration!)) await legacy.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
      const userId = randomUUID(); const legacyWorkspaceId = randomUUID(); const documentId = randomUUID();
      await legacy.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [userId, 'Cuenta previa', `${userId}@example.test`]);
      await legacy.query('INSERT INTO workspaces (id, name, created_by) VALUES ($1, $2, $3)', [legacyWorkspaceId, 'Espacio previo', userId]);
      await legacy.query('INSERT INTO documents (id, workspace_id, title, created_by, revision, search_text) VALUES ($1, $2, $3, $4, $5, $6)', [documentId, legacyWorkspaceId, 'Página anterior', userId, 7, 'Texto previo']);
      const document = createYDocument('# Página previa\n\nTexto antes de las carpetas.');
      const content = readYDocument(document);
      const state = Buffer.from(Y.encodeStateAsUpdate(document)); document.destroy();
      await legacy.query('INSERT INTO document_snapshots (id, document_id, state, revision, markdown, created_by, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), documentId, state, content.revision, content.markdown, userId, 'created']);
      await legacy.exec(await readFile(`packages/db/migrations/${folderMigration}`, 'utf8'));
      const rows = await legacy.query<{ kind: string; title: string; revision: number; search_text: string }>('SELECT kind, title, revision, search_text FROM documents WHERE id = $1', [documentId]);
      expect(rows.rows).toEqual([{ kind: 'page', title: 'Página anterior', revision: 7, search_text: 'Texto previo' }]);
      const snapshots = await legacy.query<{ state: Uint8Array; revision: string; markdown: string }>('SELECT state, revision, markdown FROM document_snapshots WHERE document_id = $1', [documentId]);
      expect(snapshots.rows[0]).toMatchObject({ revision: content.revision, markdown: content.markdown });
      expect(Buffer.from(snapshots.rows[0]!.state)).toEqual(state);
      const defaultId = randomUUID();
      await legacy.query('INSERT INTO documents (id, workspace_id, title, created_by) VALUES ($1, $2, $3, $4)', [defaultId, legacyWorkspaceId, 'Página nueva por defecto', userId]);
      expect((await legacy.query<{ kind: string }>('SELECT kind FROM documents WHERE id = $1', [defaultId])).rows).toEqual([{ kind: 'page' }]);
      await expect(legacy.query('INSERT INTO documents (id, workspace_id, title, created_by, kind) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), legacyWorkspaceId, 'Tipo inválido', userId, 'database'])).rejects.toMatchObject({ code: '23514' });
      await expect(legacy.query('UPDATE documents SET kind = $1 WHERE id = $2', ['database', documentId])).rejects.toMatchObject({ code: '23514' });
    } finally { await legacy.close(); }
  });
});
