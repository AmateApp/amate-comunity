import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { closeDb, documents, getDb, user, workspaceMembers, workspaces } from '../../packages/db/src';
import { managePublication } from '../../apps/web/src/lib/publication/publish-admin';
import { reviewGroup, type SiteSummary } from '../../apps/web/src/lib/publication/publish-model';
import { publicDocument, publicHelpCenter, publicNodes } from '../../apps/web/src/lib/publication/publication';
import { addPublicComment, listPublicComments } from '../../apps/web/src/lib/publication/public-comments';
import { findSite, visitorPass } from '../../apps/web/src/lib/publication/site-access';
import { service } from '../../apps/web/src/lib/service';

const request = vi.hoisted(() => ({ host: 'localhost:3000', separate: false, cookie: '' }));
vi.mock('../../apps/web/node_modules/next/headers.js', () => ({
  headers: async () => new Headers({ host: request.host, 'x-amate-publish': request.separate ? 'separate' : '' }),
  cookies: async () => ({ get: () => ({ value: request.cookie }) }),
}));
const db = getDb(), w = randomUUID(), admin = { userId: randomUUID() }, reader = { userId: randomUUID() };
const insert = async (title: string, parentId?: string, kind: 'page' | 'folder' = 'page') =>
  (await service.createDocument(admin, { workspaceId: w, title, parentId, kind, markdown: kind === 'page' ? title : undefined })).id;
const get = (key?: string) => managePublication(admin, w, key);
const save = (site: SiteSummary, update: object) => managePublication(admin, w, undefined,
  { target: site.target.key, revision: site.revision, update });
const settings = { action: 'settings', enabled: true, name: 'Guides', description: '', home: null, comments: true, indexing: true };
function publish(site: SiteSummary, id: string, action = 'snapshot') {
  const review = reviewGroup(site.items, id).selected.map(({ id, stamp }) => ({ id, stamp }));
  return save(site, { action, id, review });
}
beforeAll(async () => {
  vi.stubEnv('AMATE_EDITION', 'community');
  vi.stubEnv('AMATE_PUBLISH_HOST', 'docs.example.test');
  request.host = new URL(process.env.BETTER_AUTH_URL!).host;
  await db.insert(user).values([admin, reader].map(a => ({ id: a.userId, name: 'Test', email: a.userId + '@example.test', emailVerified: true })));
  await db.insert(workspaces).values({ id: w, name: 'Family', createdBy: admin.userId });
  await db.insert(workspaceMembers).values([{ workspaceId: w, userId: admin.userId, role: 'admin' }, { workspaceId: w, userId: reader.userId, role: 'viewer' }]);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.delete(workspaces).where(eq(workspaces.id, w));
  await db.delete(user).where(inArray(user.id, [admin.userId, reader.userId]));
  await closeDb();
});

it('locks down old links, rejects non-admins and scopes approved snapshots to one connection', async () => {
  const folder = await insert('Shared', undefined, 'folder'), first = await insert('First', folder), hidden = await insert('Hidden', folder);
  await db.update(documents).set({ publication: 'public' }).where(eq(documents.id, folder));
  expect(await publicDocument(w, first)).toBeUndefined();
  await expect(managePublication(reader, w)).rejects.toMatchObject({ status: 403 });
  await expect(managePublication({ ...admin, agentClientId: 'test' }, w)).rejects.toMatchObject({ status: 403 });
  const site = await save(await get(), { action: 'hide', id: hidden });
  const late = await insert('Not reviewed', folder);
  await expect(publish(site, folder)).rejects.toMatchObject({ status: 409 });
  const fresh = await get();
  await db.update(documents).set({ title: 'Edited' }).where(eq(documents.id, first));
  await expect(publish(fresh, folder)).rejects.toMatchObject({ status: 409 });
  const published = await publish(await get(), folder);
  expect((await publicNodes(w)).map(d => d.id).sort()).toEqual([folder, first, late].sort());
  expect(await publicDocument(w, await insert('Added later', folder))).toBeUndefined();
  await db.update(documents).set({ title: 'Draft' }).where(eq(documents.id, first));
  expect((await publicDocument(w, first))?.title).toBe('Edited');
  expect((await get()).items.find(d => d.id === first)?.pending).toBe(true);
  await expect(listPublicComments({ workspaceId: w, documentId: first })).rejects.toMatchObject({ status: 404 });
  const local = await save(published, settings);
  expect(local.indexing).toBe(false);
  const page = { workspaceId: w, documentId: first };
  await addPublicComment(page, admin.userId, { id: randomUUID(), body: 'Private discussion' });
  const remote = await get(local.targets[1].key);
  await expect(publish(remote, first)).rejects.toMatchObject({ status: 403 });
  request.host = 'docs.example.test';
  expect(await publicHelpCenter(w)).toBeUndefined();
  request.separate = true;
  expect(await publicDocument(w, first)).toBeUndefined();
  const online = await publish(await save(remote, settings), first);
  expect(online.comments).toBe(false);
  vi.stubEnv('AMATE_PUBLISH_WORKSPACE', randomUUID());
  expect(await publicDocument(w, first)).toBeUndefined();
  vi.stubEnv('AMATE_PUBLISH_WORKSPACE', w);
  expect((await publicDocument(w, first))?.title).toBe('Draft');
  expect(await publicDocument(w, late)).toBeUndefined();
  await expect(listPublicComments(page)).rejects.toMatchObject({ status: 404 });
  request.separate = false;
  request.host = new URL(process.env.BETTER_AUTH_URL!).host;
  expect((await listPublicComments(page)).comments).toHaveLength(1);
  const locked = await save(local, { ...settings, password: 'this is only a test password' });
  expect(await publicHelpCenter(w)).toBeUndefined();
  expect(await publicNodes(w)).toEqual([]);
  expect(await publicDocument(w, first)).toBeUndefined();
  await expect(listPublicComments(page)).rejects.toMatchObject({ status: 404 });
  request.cookie = await visitorPass((await findSite(w, request.host))!.site);
  expect((await publicDocument(w, first))?.title).toBe('Edited');
  const changed = await save(locked, { ...settings, password: 'new test password' });
  expect(await publicDocument(w, first)).toBeUndefined();
  await expect(save(locked, settings)).rejects.toMatchObject({ status: 409 });
  const open = await save(changed, { ...settings, password: null });
  await db.update(documents).set({ parentId: null }).where(and(eq(documents.id, late), eq(documents.workspaceId, w)));
  expect(await publicDocument(w, late)).toBeUndefined();
  const live = await publish(open, first, 'live');
  await db.update(documents).set({ title: 'Live edit' }).where(eq(documents.id, first));
  expect((await publicDocument(w, first))?.title).toBe('Live edit');
  await save(live, { action: 'withdraw' });
  expect(await publicHelpCenter(w)).toBeUndefined();
  expect(await findSite(w, 'docs.example.test', true)).toBeUndefined();
});

it('distinguishes pausing a site from restoring a deleted page and keeps personal memory private', async () => {
  const first = await insert('Restorable');
  const memory = await insert('Personal');
  await db.update(documents).set({ publication: 'private', scribaMemoryOwner: admin.userId, scribaMemoryEntry: 'notes' })
    .where(eq(documents.id, memory));
  const site = await get();
  expect(site.items.some(item => item.id === memory)).toBe(false);
  await expect(publish(site, memory)).rejects.toMatchObject({ status: 404 });
  const active = await publish(site, first);
  const paused = await save(active, { ...settings, enabled: false });
  expect(await publicDocument(w, first)).toBeUndefined();
  await save(paused, settings);
  expect((await publicDocument(w, first))?.title).toBe('Restorable');
  await db.update(documents).set({ deletedAt: new Date(), deletionId: randomUUID() }).where(eq(documents.id, first));
  await db.update(documents).set({ deletedAt: null, deletionId: null }).where(eq(documents.id, first));
  expect(await publicDocument(w, first)).toBeUndefined();
});
