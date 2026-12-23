import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '../../packages/db/src/schema';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
// This suite exercises SQL authorization; the notification transport has its own native integration test.
vi.mock('../../apps/web/src/lib/collaboration', async importActual => {
  const actual = await importActual<typeof import('../../apps/web/src/lib/collaboration')>();
  return { ...actual, invalidatePermissions: vi.fn().mockResolvedValue(undefined), assertCollaborationCompatible: vi.fn().mockResolvedValue(undefined) };
});
vi.mock('@amate/db', async importActual => {
  const actual = await importActual<typeof import('../../packages/db/src/index')>();
  return { ...actual, getDb: () => store.db };
});
import { service } from '../../apps/web/src/lib/service';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
const admin = { userId: randomUUID() };
const editor = { userId: randomUUID() };
const reader = { userId: randomUUID() };
const viewer = { userId: randomUUID() };
const outsider = { userId: randomUUID() };
let workspaceId: string;
let otherWorkspaceId: string;

beforeAll(async () => {
  const { readdir } = await import('node:fs/promises');
  for (const file of (await readdir('packages/db/migrations')).filter(f => f.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  }
  for (const actor of [admin, editor, reader, viewer, outsider]) await database.insert(schema.user).values({ id: actor.userId, name: 'Persona de prueba', email: `${actor.userId}@example.test` });
  workspaceId = (await service.createWorkspace(admin, 'Documentación')).id;
  otherWorkspaceId = (await service.createWorkspace(outsider, 'Privado')).id;
  await database.insert(schema.workspaceMembers).values([
    { workspaceId, userId: editor.userId, role: 'editor' },
    { workspaceId, userId: reader.userId, role: 'reader' },
    { workspaceId, userId: viewer.userId, role: 'viewer' },
  ]);
});
afterAll(async () => { await postgres.close(); });

describe('Dominio contra PostgreSQL real en memoria', () => {
  it('aísla espacios por membresía y por consentimiento MCP', async () => {
    expect((await service.listWorkspaces(admin)).map(w => w.id)).toEqual([workspaceId]);
    expect(await service.listWorkspaces({ ...admin, allowedWorkspaceIds: [] })).toEqual([]);
    await expect(service.listDocuments(outsider, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(service.listDocuments({ ...admin, allowedWorkspaceIds: [otherWorkspaceId] }, workspaceId)).rejects.toMatchObject({ status: 404 });
  });
  it('aplica roles al crear contenido y administrar miembros', async () => {
    await expect(service.createDocument(reader, { workspaceId, title: 'Prohibido' })).rejects.toMatchObject({ status: 403 });
    await expect(service.listMembers(editor, workspaceId)).rejects.toMatchObject({ status: 403 });
    const doc = await service.createDocument(editor, { workspaceId, title: 'Permitido', markdown: '# Texto\n\nContenido.' });
    expect(doc.markdown).toContain('Contenido.');
    expect((await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, doc.id)))).toHaveLength(1);
  });
  it('permite al lector básico navegar sin exportación, historial ni autoría, conservando el lector anterior', async () => {
    const folder = await service.createDocument(admin, { workspaceId, title: 'Carpeta visible', kind: 'folder' });
    const doc = await service.createDocument(admin, { workspaceId, parentId: folder.id, title: 'Lectura visible', markdown: 'Contenido actual.' });
    expect((await service.listWorkspaces(viewer)).find(item => item.id === workspaceId)?.role).toBe('viewer');
    expect((await service.listDocuments(viewer, workspaceId)).map(item => item.id)).toEqual(expect.arrayContaining([folder.id, doc.id]));
    const detail = await service.documentDetails(viewer, doc.id);
    expect(detail).toMatchObject({ id: doc.id, role: 'viewer', markdown: '', sections: [] });
    expect(detail).not.toHaveProperty('createdBy');
    expect(await service.documentDetails(viewer, folder.id)).toMatchObject({ kind: 'folder', role: 'viewer' });
    expect(await service.imageDirectory(viewer, doc.id)).toContain(doc.id);
    const [version] = await service.listVersions(reader, doc.id);
    expect(await service.readVersion(reader, doc.id, version.id)).toMatchObject({ markdown: 'Contenido actual.' });
    const authors = await service.listBlockEditors(reader, doc.id);
    const changeId = authors.blocks[0].editors[0].changeId;
    expect(await service.readBlockEdit(reader, doc.id, changeId)).toMatchObject({ afterMarkdown: 'Contenido actual.' });
    for (const operation of [
      () => service.readDocument(viewer, doc.id), // Also used by MCP read_document.
      () => service.listVersions(viewer, doc.id),
      () => service.readVersion(viewer, doc.id, version.id),
      () => service.listBlockEditors(viewer, doc.id),
      () => service.readBlockEdit(viewer, doc.id, changeId),
      () => service.createDocument(viewer, { workspaceId, title: 'Prohibido' }),
      () => service.updateDocument(viewer, { id: doc.id, title: 'Prohibido', expectedRevision: 0, operationId: randomUUID() }),
      () => service.restoreVersion(viewer, doc.id, version.id, doc.revision),
      () => service.listTrash(viewer, workspaceId),
    ]) await expect(operation()).rejects.toMatchObject({ status: 403 });
  });
  it('aplica inmediatamente la reducción del lector avanzado al lector básico', async () => {
    const person = { userId: randomUUID() };
    await database.insert(schema.user).values({ id: person.userId, name: 'Lectura', email: `${person.userId}@example.test` });
    await database.insert(schema.workspaceMembers).values({ workspaceId, userId: person.userId, role: 'reader' });
    const doc = await service.createDocument(admin, { workspaceId, title: 'Permisos cambiantes', markdown: 'Actual.' });
    expect(await service.listVersions(person, doc.id)).toHaveLength(1);
    await service.changeMember(admin, workspaceId, person.userId, 'viewer');
    await expect(service.listVersions(person, doc.id)).rejects.toMatchObject({ status: 403 });
    await expect(service.listBlockEditors(person, doc.id)).rejects.toMatchObject({ status: 403 });
    expect(await service.documentDetails(person, doc.id)).toMatchObject({ role: 'viewer', markdown: '' });
    expect(await service.leaveWorkspace(person, workspaceId, 'Documentación')).toMatchObject({ success: true });
    await expect(service.listDocuments(person, workspaceId)).rejects.toMatchObject({ status: 404 });
  });
  it('impide ciclos, padres externos y metadatos obsoletos', async () => {
    const parent = await service.createDocument(admin, { workspaceId, title: 'Superior' });
    const child = await service.createDocument(admin, { workspaceId, parentId: parent.id, title: 'Hija' });
    await expect(service.moveDocument(admin, { id: parent.id, parentId: child.id, expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ code: 'cycle' });
    await expect(service.createDocument(admin, { workspaceId: otherWorkspaceId, parentId: parent.id, title: 'Externo' })).rejects.toMatchObject({ status: 404 });
    await service.updateDocument(admin, { id: child.id, title: 'Nuevo', expectedRevision: 0, operationId: randomUUID() });
    await expect(service.updateDocument(admin, { id: child.id, title: 'Viejo', expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
  });
  it('reintenta una operación sin duplicarla y rechaza reutilizarla con otro contenido', async () => {
    const doc = await service.createDocument(admin, { workspaceId, title: 'Original' });
    const input = { id: doc.id, title: 'Una vez', expectedRevision: 0, operationId: randomUUID() };
    await service.updateDocument(admin, input);
    const retried = await service.updateDocument(admin, input);
    expect(retried.revision).toBe(1);
    await expect(service.updateDocument(admin, { ...input, title: 'Otra' })).rejects.toMatchObject({ status: 409 });
  });
  it('revoca operaciones al retirar la membresía y conserva al último administrador', async () => {
    await expect(service.changeMember(admin, workspaceId, admin.userId, 'editor')).rejects.toMatchObject({ code: 'last_admin' });
    await service.changeMember(admin, workspaceId, reader.userId, null);
    await expect(service.listDocuments(reader, workspaceId)).rejects.toMatchObject({ status: 404 });
    const [member] = await database.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, admin.userId));
    expect(member.role).toBe('admin');
  });
  it('filtra búsqueda SQL por espacio autorizado sin revelar documentos privados', async () => {
    await service.createDocument(admin, { workspaceId, title: 'Visible', markdown: 'palabracompartida pública' });
    await service.createDocument(outsider, { workspaceId: otherWorkspaceId, title: 'Secreto', markdown: 'palabracompartida privada' });
    const results = await service.searchDocuments(admin, 'palabracompartida');
    expect(results.map(d => d.title)).toEqual(['Visible']);
  });
});

it('limits favorites to each account and resolves inherited visibility before exposing a shared subtree', async () => {
  const { getWorkspaceSidebar, setDocumentFavorite, setSidebarShortcut } = await import('../../apps/web/src/lib/workspace-sidebar');
  const space = (await service.createWorkspace(admin, 'Barra personal')).id;
  const create = (title: string, parentId?: string) => service.createDocument(admin, { workspaceId: space, kind: 'folder', title, parentId });
  const root = await create('Solo para miembros');
  const shared = await create('Carpeta compartida', root.id);
  const published = await create('Carpeta publicada', shared.id);
  const child = await create('Visible en la web', published.id);
  const restricted = await create('Publicación desactivada', published.id);
  const grant = randomUUID();
  await database.insert(schema.documentShares).values({ id: grant, workspaceId: space, documentId: shared.id,
    email: outsider.userId + '@example.test', userId: outsider.userId, role: 'viewer' });
  await database.update(schema.documents).set({ publication: 'public' }).where(eq(schema.documents.id, published.id));
  await database.update(schema.documents).set({ publication: 'private' }).where(eq(schema.documents.id, restricted.id));
  const { managePublication } = await import('../../apps/web/src/lib/publication/publish-admin');
  const site = await managePublication(admin, space);
  const review = [published.id,child.id].map(id=>({id,stamp:site.items.find(i=>i.id===id)!.stamp}));
  await managePublication(admin,space,undefined,{target:site.target.key,revision:null,update:{action:'snapshot',id:published.id,review}});

  await setDocumentFavorite(outsider, child.id, true);
  await setDocumentFavorite(outsider, child.id, true);
  await setSidebarShortcut(outsider, space, 'tasks', true);
  await setSidebarShortcut(outsider, space, 'downloads', true);
  await setSidebarShortcut(outsider, space, 'tasks', false);
  await expect(setSidebarShortcut(outsider, space, 'members', true)).rejects.toMatchObject({ status: 403 });
  await expect(setSidebarShortcut(outsider, space, 'memory', false)).rejects.toMatchObject({ status: 403 });
  await expect(setSidebarShortcut(outsider, space, 'welcome', false)).rejects.toMatchObject({ status: 403 });
  await setSidebarShortcut(outsider, space, 'downloads', false);
  await expect(setDocumentFavorite(outsider, root.id, true)).rejects.toMatchObject({ status: 404 });
  const guest = await getWorkspaceSidebar(outsider, space);
  expect(guest.shortcuts).toEqual(['search', 'notifications']);
  expect(guest.documents.map(row => [row.id, row.parentId, row.visibility, row.favorite])).toEqual([
    [shared.id, null, 'shared', false], [published.id, shared.id, 'published', false],
    [child.id, published.id, 'published', true], [restricted.id, published.id, 'shared', false],
  ]);
  const owner = await getWorkspaceSidebar(admin, space);
  expect(owner.shortcuts).toEqual(['search', 'tasks', 'notifications', 'memory']);
  expect(owner.documents.find(row => row.id === root.id)?.visibility).toBe('private');
  expect(guest.documents.filter(row => row.accessBoundary).map(row => row.id)).toEqual([shared.id, published.id, restricted.id]);
  expect(owner.documents.some(row => row.favorite)).toBe(false);
  expect((await getWorkspaceSidebar(outsider, otherWorkspaceId)).shortcuts).not.toContain('downloads');
  await setSidebarShortcut(outsider, space, 'downloads', true);
  expect((await getWorkspaceSidebar(outsider, space)).shortcuts).toEqual(['search', 'notifications', 'downloads']);
  expect((await service.listDocuments(outsider, space))[0]).not.toHaveProperty('favorite');

  await database.insert(schema.documentShares).values({ id: randomUUID(), workspaceId: space, documentId: root.id,
    email: 'pending@example.test', userId: null, role: 'editor' });
  expect((await getWorkspaceSidebar(admin, space)).documents.find(row => row.id === root.id)?.visibility).toBe('private');
  await database.insert(schema.workspaceMembers).values({ workspaceId: space, userId: reader.userId, role: 'viewer' });
  await database.insert(schema.documentShares).values([
    { id: randomUUID(), workspaceId: space, documentId: published.id, email: reader.userId + '@example.test', userId: reader.userId, role: 'editor' },
    { id: randomUUID(), workspaceId: space, documentId: child.id, email: reader.userId + '@example.test', userId: reader.userId, role: 'reader' },
  ]);
  const team = await getWorkspaceSidebar(admin, space);
  expect(team.documents.find(row => row.id === root.id)?.visibility).toBe('workspace');
  expect(team.documents.find(row => row.id === child.id)?.accessBoundary).toBe(false);
  expect(team.documents.filter(row => row.scribaMemoryEntry).every(row => row.visibility === 'private')).toBe(true);

  await setDocumentFavorite(outsider, child.id, false);
  await setDocumentFavorite(outsider, restricted.id, true);
  await service.deleteDocument(admin, { id: restricted.id, expectedRevision: restricted.metadataRevision, operationId: randomUUID() });
  expect((await getWorkspaceSidebar(outsider, space)).documents.some(row => row.favorite)).toBe(false);
  await database.delete(schema.documentShares).where(eq(schema.documentShares.id, grant));
  await expect(getWorkspaceSidebar(outsider, space)).rejects.toMatchObject({ status: 404 });
  await expect(setDocumentFavorite(outsider, child.id, true)).rejects.toMatchObject({ status: 404 });
});

it('migrates each customized sidebar with its previous pins and leaves new layouts at their defaults', async () => {
  const upgrade = await readFile('packages/db/migrations/0054_sidebar_pins.sql', 'utf8');
  await postgres.transaction(async tx => {
    await tx.exec(`
      CREATE TEMP TABLE workspace_sidebar_shortcuts (
        user_id text, workspace_id text, shortcut text, PRIMARY KEY (user_id, workspace_id, shortcut)
      ) ON COMMIT DROP;
      INSERT INTO workspace_sidebar_shortcuts VALUES ('ana','uno','tasks'), ('ana','uno','studio'), ('ana','dos','all'), ('luz','uno','import');
    `);
    await tx.exec(upgrade);
    const { rows } = await tx.query<{ user_id: string; workspace_id: string; shortcut: string; pinned: boolean }>(
      'SELECT * FROM workspace_sidebar_shortcuts');
    const pins = (user: string, workspace: string) => Object.fromEntries(rows
      .filter(row => row.user_id === user && row.workspace_id === workspace).map(row => [row.shortcut, row.pinned]));
    expect(pins('ana', 'uno')).toEqual({ tasks: false, studio: false, members: true, all: true, downloads: true, import: true, trash: true });
    expect(pins('ana', 'dos')).toMatchObject({ all: false, studio: true });
    expect(pins('luz', 'uno')).toMatchObject({ all: true, import: false });
    expect(pins('luz', 'dos')).toEqual({});
  });
});
