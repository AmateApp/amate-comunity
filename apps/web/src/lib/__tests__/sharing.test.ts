import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';
import { resolveDocumentRole } from '../../../../../packages/db/src/sharing';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
// Only transports are replaced: SQL, authorization and the knowledge engine are real.
vi.mock('../collaboration', async importActual => {
  const actual = await importActual<typeof import('../collaboration')>();
  return { ...actual, callCollaboration: vi.fn(async () => ({ markdown: 'contenido', revision: 'r1', sections: [] })), invalidatePermissions: vi.fn(async () => undefined), assertCollaborationSharing: vi.fn(async () => undefined) };
});
vi.mock('../email', () => ({ sendEmail: vi.fn(async () => undefined) }));
vi.mock('@amate/db', async importActual => {
  const actual = await importActual<typeof import('../../../../../packages/db/src/index')>();
  return { ...actual, getDb: () => store.db };
});
import { workspaceBrandingInstalled } from '../edition';
import { service, type Actor } from '../service';
import { changeShare, listShares, shareDocument, shareSuggestions } from '../sharing';
import { knowledge, setBackground } from '../knowledge';
import { setEmbedder, type Embedder } from '../knowledge/embeddings';
import { assertCollaborationSharing, invalidatePermissions } from '../collaboration';
import { sendEmail } from '../email';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
type Resolver = Parameters<typeof resolveDocumentRole>[0];
/** Every text is equally similar, so only authorization decides what a search returns. */
const embedder: Embedder = { model: 'fake-uniform', async embed(texts) { return texts.map(() => Float32Array.from([1, 0.05])); } };

const person = (name: string) => ({ userId: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.test` });
const owner = person('Olga'); const guest = person('Gael'); const member = person('Mara'); const stranger = person('Saul');
const actor = (who: { userId: string }): Actor => ({ userId: who.userId });
let workspaceId: string;
let folder: string; let inside: string; let nested: string; let outside: string;

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort()) await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  for (const who of [owner, guest, member, stranger]) await database.insert(schema.user).values({ id: who.userId, name: who.name, email: who.email });
});
beforeEach(async () => {
  setEmbedder(embedder); setBackground(() => undefined);
  vi.mocked(sendEmail).mockReset().mockResolvedValue(undefined);
  vi.mocked(invalidatePermissions).mockReset().mockResolvedValue(undefined);
  vi.mocked(assertCollaborationSharing).mockReset().mockResolvedValue(undefined);
  await database.delete(schema.rateLimit);
  // Every case starts from one workspace; earlier ones must not leak access into it.
  await database.delete(schema.documentShares);
  workspaceId = (await service.createWorkspace(actor(owner), `Estudio ${randomUUID()}`)).id;
  await database.insert(schema.workspaceMembers).values({ workspaceId, userId: member.userId, role: 'viewer' });
  const create = (title: string, parentId?: string, kind: 'page' | 'folder' = 'page') => service.createDocument(actor(owner), { workspaceId, title, parentId, kind, ...(kind === 'page' ? { markdown: `# ${title}\n\nTexto sobre ${title} con la palabra faro.` } : {}) });
  folder = (await create('Proyecto Faro', undefined, 'folder')).id;
  inside = (await create('Plan del proyecto', folder)).id;
  nested = (await create('Detalle del plan', inside)).id;
  outside = (await create('Finanzas privadas')).id;
});
afterAll(async () => { setEmbedder(undefined); setBackground(undefined); await postgres.close(); });

const share = (documentId: string, who: { email: string }, role: 'editor' | 'reader' | 'viewer') => shareDocument(actor(owner), documentId, who.email, role);
// Relationships granted before sharing was restricted to workspace members.
async function legacyShare(documentId: string, who: typeof guest, role: 'editor' | 'reader' | 'viewer') {
  const id = randomUUID();
  await database.insert(schema.documentShares).values({ id, documentId, workspaceId, userId: who.userId, email: who.email, role, createdBy: owner.userId });
  return { id };
}
const operation = () => ({ operationId: randomUUID() });
/** Earlier cases leave their own workspaces behind for the owner and the member. */
const spaces = async (who: Actor) => (await service.listWorkspaces(who)).filter(space => space.id === workspaceId);

describe('sharing a folder without sharing the workspace', () => {
  it('shows a guest only the shared subtree, rooted at what was shared', async () => {
    await legacyShare(folder, guest, 'reader');
    expect(await spaces(actor(guest))).toEqual([expect.objectContaining({ id: workspaceId, role: 'reader', access: 'shared' })]);
    expect(await spaces(actor(owner))).toEqual([expect.objectContaining({ id: workspaceId, role: 'admin', access: 'member' })]);
    const tree = await service.listDocuments(actor(guest), workspaceId);
    expect(tree.map(node => node.id).sort()).toEqual([folder, inside, nested].sort());
    expect(tree.every(node => node.role === 'reader')).toBe(true);
    expect(tree.find(node => node.id === folder)?.parentId).toBeNull();
    expect(tree.find(node => node.id === nested)?.parentId).toBe(inside);
    await expect(service.documentDetails(actor(guest), outside)).rejects.toMatchObject({ status: 404 });
    await expect(service.listVersions(actor(guest), outside)).rejects.toMatchObject({ status: 404 });
    await expect(service.documentDetails(actor(guest), inside)).resolves.toMatchObject({ id: inside, role: 'reader', markdown: 'contenido' });
  });

  it('keeps people without any share out of the workspace entirely', async () => {
    await legacyShare(folder, guest, 'editor');
    await expect(service.listDocuments(actor(stranger), workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(service.documentDetails(actor(stranger), inside)).rejects.toMatchObject({ status: 404 });
    expect(await spaces(actor(stranger))).toEqual([]);
    expect(await service.searchDocuments(actor(stranger), 'faro')).toEqual([]);
  });

  it('confines search and the knowledge tools to what was shared', async () => {
    await legacyShare(folder, guest, 'reader');
    const found = await service.searchDocuments(actor(guest), 'faro', workspaceId);
    expect(found.map(row => row.id).sort()).toEqual([folder, inside, nested].sort());
    expect(found.find(row => row.id === folder)?.parentId).toBeNull();
    expect((await service.searchDocuments(actor(owner), 'faro', workspaceId)).map(row => row.id)).toContain(outside);

    const results = (await knowledge.search(actor(guest), { query: 'faro finanzas privadas' })).results;
    expect(results.length).toBeGreaterThan(0);
    expect(results.every(result => [inside, nested].includes(result.documentId))).toBe(true);
    expect(results.every(result => result.path.startsWith('Proyecto Faro'))).toBe(true);

    const guide = await knowledge.guide(actor(guest), workspaceId);
    expect(guide.workspace).toMatchObject({ role: 'reader', access: 'shared' });
    expect(guide.map).toContain('Plan del proyecto');
    expect(guide.map).not.toContain('Finanzas privadas');
    expect(guide.stats).toMatchObject({ pages: 2, folders: 1 });
    await expect(knowledge.context(actor(guest), outside)).rejects.toMatchObject({ status: 403 });
    expect((await knowledge.context(actor(guest), inside)).parent).toMatchObject({ id: folder });
    expect(JSON.stringify(await knowledge.recentChanges(actor(guest), { workspaceId }))).not.toContain('Finanzas');
    expect(JSON.stringify(await knowledge.entities(actor(guest), { workspaceId }))).not.toContain(outside);
  });

  it('gives a basic reader the tree but no content tools', async () => {
    await legacyShare(folder, guest, 'viewer');
    expect((await service.listDocuments(actor(guest), workspaceId)).length).toBe(3);
    await expect(service.readDocument(actor(guest), inside)).rejects.toMatchObject({ status: 403 });
    await expect(knowledge.guide(actor(guest), workspaceId)).rejects.toMatchObject({ status: 403 });
    expect((await knowledge.search(actor(guest), { query: 'faro' })).results).toEqual([]);
  });

  it('lets an editor work inside the share but not reorganize around it', async () => {
    await legacyShare(folder, guest, 'editor');
    const created = await service.createDocument(actor(guest), { workspaceId, parentId: folder, title: 'Nota del invitado', markdown: 'Hola' });
    expect(created.id).toBeTruthy();
    await expect(service.createDocument(actor(guest), { workspaceId, title: 'En la raíz' })).rejects.toMatchObject({ status: 403 });
    await expect(service.createDocument(actor(guest), { workspaceId, parentId: outside, title: 'Fuera' })).rejects.toMatchObject({ code: 'invalid_parent' });

    const revision = async (id: string) => (await service.listDocuments(actor(owner), workspaceId)).find(node => node.id === id)!.revision;
    await service.updateDocument(actor(guest), { id: folder, title: 'Faro renombrado', expectedRevision: await revision(folder), ...operation() });
    // The shared root belongs to a container the guest cannot edit.
    await expect(service.moveDocument(actor(guest), { id: folder, parentId: null, expectedRevision: await revision(folder), ...operation() })).resolves.toMatchObject({ parentId: null });
    await expect(service.deleteDocument(actor(guest), { id: folder, expectedRevision: await revision(folder), ...operation() })).rejects.toMatchObject({ status: 403 });
    await expect(service.moveDocument(actor(guest), { id: nested, parentId: outside, expectedRevision: await revision(nested), ...operation() })).rejects.toMatchObject({ code: 'invalid_parent' });
    await expect(service.moveDocument(actor(guest), { id: nested, parentId: null, expectedRevision: await revision(nested), ...operation() })).rejects.toMatchObject({ status: 403 });
    await service.moveDocument(actor(guest), { id: nested, parentId: folder, expectedRevision: await revision(nested), ...operation() });
    await expect(service.deleteDocument(actor(guest), { id: nested, expectedRevision: await revision(nested), ...operation() })).resolves.toMatchObject({ success: true });
    await expect(service.listTrash(actor(guest), workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(service.listMembers(actor(guest), workspaceId)).rejects.toMatchObject({ status: 404 });
  });

  it('cannot escape a share by moving its root, even when another folder is shared too', async () => {
    const second = (await service.createDocument(actor(owner), { workspaceId, title: 'Otra carpeta', kind: 'folder' })).id;
    await legacyShare(inside, guest, 'editor'); await legacyShare(second, guest, 'editor');
    const node = (await service.listDocuments(actor(guest), workspaceId)).find(item => item.id === inside)!;
    expect(node.parentId).toBeNull();
    await expect(service.moveDocument(actor(guest), { id: inside, parentId: second, expectedRevision: node.revision, ...operation() })).rejects.toMatchObject({ status: 403 });
  });

  it('raises a member inside the share and nowhere else', async () => {
    await share(folder, member, 'editor');
    const tree = await service.listDocuments(actor(member), workspaceId);
    expect(tree.find(node => node.id === inside)?.role).toBe('editor');
    expect(tree.find(node => node.id === outside)?.role).toBe('viewer');
    expect(tree.find(node => node.id === folder)?.parentId).toBeNull();
    expect((await spaces(actor(member)))[0]).toMatchObject({ role: 'viewer', access: 'member' });
    await expect(service.editDocument(actor(member), { id: inside, expectedRevision: 'r1', markdown: 'x', ...operation() })).resolves.toBeTruthy();
    await expect(service.editDocument(actor(member), { id: outside, expectedRevision: 'r1', markdown: 'x', ...operation() })).rejects.toMatchObject({ status: 403 });
    // Content tools open only where the share made the member a reader or more.
    const results = (await knowledge.search(actor(member), { query: 'faro' })).results;
    expect(results.length).toBeGreaterThan(0);
    expect(results.every(result => result.documentId !== outside)).toBe(true);
  });
});

describe('agents connected through MCP', () => {
  it('keeps working for members exactly as before', async () => {
    // The consent boundary of an MCP token; block attribution of a registered client is covered elsewhere.
    const agent: Actor = { userId: owner.userId, allowedWorkspaceIds: [workspaceId] };
    expect(await spaces(agent)).toEqual([{ id: workspaceId, name: expect.any(String), role: 'admin', access: 'member', branding: null, brandingAvailable: workspaceBrandingInstalled, brandingRevision: 0 }]);
    expect((await service.listDocuments(agent, workspaceId)).length).toBe(4);
    const guide = await knowledge.guide(agent, workspaceId);
    expect(guide.workspace).toMatchObject({ role: 'admin', access: 'member' });
    expect(guide.map).toContain('Finanzas privadas');
    const created = await service.createDocument(agent, { workspaceId, title: 'Desde el agente', markdown: 'Hola' });
    const node = (await service.listDocuments(agent, workspaceId)).find(item => item.id === created.id)!;
    await service.moveDocument(agent, { id: created.id, parentId: folder, expectedRevision: node.revision, ...operation() });
    await expect(service.deleteDocument(agent, { id: created.id, expectedRevision: node.revision + 1, ...operation() })).resolves.toMatchObject({ success: true });
  });

  it('limits a guest agent to the consented workspace and to what was shared', async () => {
    await legacyShare(folder, guest, 'editor');
    const agent: Actor = { userId: guest.userId, agentClientId: 'client-g', allowedWorkspaceIds: [workspaceId] };
    expect((await service.listDocuments(agent, workspaceId)).map(node => node.id).sort()).toEqual([folder, inside, nested].sort());
    await expect(service.readDocument(agent, outside)).rejects.toMatchObject({ status: 404 });
    await expect(service.readDocument(agent, inside)).resolves.toMatchObject({ id: inside });
    const unconsented: Actor = { ...agent, allowedWorkspaceIds: [] };
    expect(await spaces(unconsented)).toEqual([]);
    await expect(service.readDocument(unconsented, inside)).rejects.toMatchObject({ status: 404 });
  });
});

describe('managing shares', () => {
  it('lists direct and inherited access and hides ancestors the person cannot see', async () => {
    await legacyShare(folder, guest, 'editor'); await share(inside, member, 'reader');
    const fromOwner = await listShares(actor(owner), nested);
    expect(fromOwner.shares.map(item => [item.email, item.role, item.inheritedFrom?.title])).toEqual([[member.email, 'reader', 'Plan del proyecto'], [guest.email, 'editor', 'Proyecto Faro']]);
    const direct = await listShares(actor(owner), folder);
    expect(direct.shares).toEqual([expect.objectContaining({ email: guest.email, name: 'Gael', pending: false, inheritedFrom: null })]);

    await legacyShare(folder, stranger, 'reader');
    await legacyShare(nested, stranger, 'editor');
    const fromNested = await listShares(actor(stranger), nested);
    expect(fromNested.shares.find(item => item.email === guest.email)?.inheritedFrom).toMatchObject({ title: 'Proyecto Faro' });
    await changeShare(actor(owner), folder, (await listShares(actor(owner), folder)).shares.find(item => item.email === stranger.email)!.id, null);
    const hidden = await listShares(actor(stranger), nested);
    expect(hidden.shares.find(item => item.email === guest.email)?.inheritedFrom).toEqual({ id: null, title: null, kind: 'folder' });
  });

  it('requires the editor role on the node and refuses sharing with oneself', async () => {
    await legacyShare(folder, guest, 'reader');
    await expect(shareDocument(actor(guest), folder, stranger.email, 'viewer')).rejects.toMatchObject({ status: 403 });
    await expect(listShares(actor(guest), folder)).rejects.toMatchObject({ status: 403 });
    await expect(shareDocument(actor(stranger), folder, guest.email, 'viewer')).rejects.toMatchObject({ status: 404 });
    await expect(shareDocument(actor(owner), folder, owner.email.toUpperCase(), 'viewer')).rejects.toMatchObject({ code: 'already_shared' });
  });

  it('only suggests members of the current space for documents', async () => {
    const other = await service.createWorkspace(actor(stranger), 'Otro proyecto');
    await database.insert(schema.workspaceMembers).values({ workspaceId: other.id, userId: owner.userId, role: 'editor' });
    await legacyShare(folder, guest, 'editor');
    const suggestions = (query: string) => shareSuggestions(actor(owner), 'documents', inside, query);
    expect(await suggestions(member.name)).toEqual([{ name: member.name, email: member.email }]);
    expect(await suggestions(stranger.email)).toEqual([]);
    expect(await suggestions(guest.email)).toEqual([]);
    await share(inside, member, 'editor');
    expect(await suggestions(member.email)).toEqual([]);
    await expect(shareSuggestions(actor(guest), 'documents', inside, '')).rejects.toMatchObject({ status: 404 });
    expect(await shareSuggestions(actor(owner), 'workspaces', workspaceId, stranger.email)).toEqual([{ name: stranger.name, email: stranger.email }]);
    await expect(shareSuggestions(actor(member), 'workspaces', workspaceId, '')).rejects.toMatchObject({ status: 403 });
  });

  it('changes and withdraws access, closing open sessions each time', async () => {
    const { id } = await share(folder, member, 'reader');
    await changeShare(actor(owner), folder, id, 'editor');
    expect((await service.documentDetails(actor(member), inside)).role).toBe('editor');
    // Inherited access is managed where it was granted.
    await expect(changeShare(actor(owner), inside, id, null)).rejects.toMatchObject({ status: 404 });
    await changeShare(actor(owner), folder, id, null);
    expect((await service.documentDetails(actor(member), inside)).role).toBe('viewer');
    expect(vi.mocked(invalidatePermissions)).toHaveBeenCalledTimes(3);
  });

  it('re-sharing updates the role without another message', async () => {
    await share(folder, member, 'viewer'); await share(folder, member, 'editor');
    expect(vi.mocked(sendEmail)).toHaveBeenCalledTimes(1);
    expect((await listShares(actor(owner), folder)).shares).toEqual([expect.objectContaining({ role: 'editor' })]);
  });

  it('rejects unknown addresses and non-members without creating a share or sending mail', async () => {
    for (const email of [stranger.email, `nueva-${randomUUID()}@example.test`]) {
      await expect(shareDocument(actor(owner), folder, email, 'reader')).rejects.toMatchObject({ code: 'member_required' });
    }
    expect((await listShares(actor(owner), folder)).shares).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('does not keep a share whose message could not be sent', async () => {
    vi.mocked(sendEmail).mockRejectedValueOnce(Object.assign(new Error('mail'), { code: 'email_unavailable', status: 503 }));
    await expect(share(folder, member, 'reader')).rejects.toMatchObject({ code: 'email_unavailable' });
    expect((await listShares(actor(owner), folder)).shares).toEqual([]);
  });

  it('refuses to share against a collaboration server that cannot honor it', async () => {
    vi.mocked(assertCollaborationSharing).mockRejectedValueOnce(Object.assign(new Error('old'), { code: 'collaboration_version_mismatch', status: 503 }));
    await expect(share(folder, member, 'reader')).rejects.toMatchObject({ code: 'collaboration_version_mismatch' });
    expect(await database.select().from(schema.documentShares)).toEqual([]);
  });

  it('removing a member or leaving withdraws what was shared with them', async () => {
    await share(folder, member, 'editor'); await legacyShare(folder, guest, 'reader');
    await service.changeMember(actor(owner), workspaceId, member.userId, null);
    expect(await spaces(actor(member))).toEqual([]);
    const [space] = await database.select().from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
    await service.leaveWorkspace(actor(guest), workspaceId, space.name);
    expect(await spaces(actor(guest))).toEqual([]);
    expect(await database.select().from(schema.documentShares).where(eq(schema.documentShares.workspaceId, workspaceId))).toEqual([]);
  });

  it('a deleted share root stops granting access until it is restored', async () => {
    await legacyShare(folder, guest, 'reader');
    const node = (await service.listDocuments(actor(owner), workspaceId)).find(item => item.id === folder)!;
    await service.deleteDocument(actor(owner), { id: folder, expectedRevision: node.revision, ...operation() });
    expect(await spaces(actor(guest))).toEqual([]);
    await service.recoverDocument(actor(owner), { id: folder, expectedRevision: node.revision + 1, ...operation() });
    expect((await service.listDocuments(actor(guest), workspaceId)).length).toBe(3);
  });
});

describe('the resolver shared with the collaboration server', () => {
  const resolve = (userId: string, documentId: string, extra: { pageOnly?: boolean } = {}, lock = false) =>
    resolveDocumentRole(database as unknown as Resolver, { documentId, workspaceId, userId, ...extra }, lock);
  it('combines membership with shares on the page or any ancestor', async () => {
    await legacyShare(folder, guest, 'editor'); await share(folder, member, 'reader');
    expect(await resolve(owner.userId, nested)).toBe('admin');
    expect(await resolve(guest.userId, nested)).toBe('editor');
    expect(await resolve(guest.userId, outside)).toBeUndefined();
    expect(await resolve(member.userId, nested)).toBe('reader');
    expect(await resolve(member.userId, outside)).toBe('viewer');
    expect(await resolve(stranger.userId, nested)).toBeUndefined();
  });
  it('opens sessions only for live pages of the claimed workspace', async () => {
    await legacyShare(folder, guest, 'editor');
    expect(await resolve(guest.userId, folder, { pageOnly: true })).toBeUndefined();
    expect(await resolve(guest.userId, inside, { pageOnly: true })).toBe('editor');
    expect(await resolveDocumentRole(database as unknown as Resolver, { documentId: inside, workspaceId: randomUUID(), userId: guest.userId })).toBeUndefined();
    await database.update(schema.documents).set({ deletedAt: new Date() }).where(eq(schema.documents.id, inside));
    expect(await resolve(guest.userId, inside)).toBeUndefined();
  });
  it('holds the granting rows while a write is persisted', async () => {
    await legacyShare(folder, guest, 'editor');
    await database.transaction(async tx => {
      expect(await resolveDocumentRole(tx as unknown as Resolver, { documentId: nested, workspaceId, userId: guest.userId, pageOnly: true }, true)).toBe('editor');
    });
    await database.delete(schema.documentShares).where(and(eq(schema.documentShares.documentId, folder), eq(schema.documentShares.userId, guest.userId)));
    expect(await resolve(guest.userId, nested, { pageOnly: true }, true)).toBeUndefined();
  });
});
