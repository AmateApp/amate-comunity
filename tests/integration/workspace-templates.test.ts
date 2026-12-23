import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { applicationSources, applicationVersions, closeDb, documentApplications, documents, documentSnapshots, documentTasks,
  getDb, taskAssignees, user, workspaceMembers, workspaceTemplates, workspaces } from '../../packages/db/src';
import { APP_ENGINE, APP_LANGUAGE, APP_UI_CATALOG, DATABASE_LANGUAGE, decodeAppRef, decodeDatabase, getDocumentBlocks, newDatabase, parseMarkdown } from '../../packages/editor/src';
import { applyUpdate, Doc } from 'yjs';
import { service } from '../../apps/web/src/lib/service';
import { saveTemplate, instantiateTemplate, templateLibrary } from '../../apps/web/src/lib/workspace-templates';
import { publicDocument, publicNodes } from '../../apps/web/src/lib/publication/publication';
import { publicApplicationSource } from '../../apps/web/src/lib/publication/media';

import { managePublication } from '../../apps/web/src/lib/publication/publish-admin';
import { reviewGroup } from '../../apps/web/src/lib/publication/publish-model';
vi.mock('../../apps/web/node_modules/next/headers.js', () => ({
  headers: async () => new Headers({host: new URL(process.env.BETTER_AUTH_URL!).host}),
  cookies: async () => ({ get: () => undefined }),
}));
async function release(id: string, action: 'snapshot'|'live'|'hide') {
  const site = await managePublication(owner,workspaceId);
  const review = reviewGroup(site.items, id).selected.map(({id,stamp}) => ({id,stamp}));
  return managePublication(owner,workspaceId,undefined,{target:site.target.key,revision:site.revision,update:{action,id,review}});
}
const db = getDb(), workspaceId = randomUUID();
const owner = { userId: randomUUID() }, reader = { userId: randomUUID() }, editor = { userId: randomUUID() };
beforeAll(async () => {
  await db.insert(user).values([owner, reader, editor].map(({ userId: id }) => ({ id, name: 'QA', email: id + '@example.test' })));
  await db.insert(workspaces).values({ id: workspaceId, name: 'Operaciones', createdBy: owner.userId });
  await db.insert(workspaceMembers).values([{ workspaceId, ...owner, role: 'admin' }, { workspaceId, ...reader, role: 'viewer' }, { workspaceId, ...editor, role: 'editor' }]);
});
afterAll(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  for (const { userId } of [owner, reader, editor]) await db.delete(user).where(eq(user.id, userId));
  await closeDb();
});

it('resolves unversioned apps only on their live public page and upgrades old templates on use', async () => {
  const appId = randomUUID(), sourceId = randomUUID();
  const manifest = { format:1, entry:'App.tsx', title:'Calculadora guardada', dependencies:APP_ENGINE.catalog, capabilities:[],
    files:[{ path:'App.tsx', content:'export default () => <p>123</p>' }] };
  const source = { engine:APP_ENGINE, manifest };
  const ref = { format:1, applicationId:appId, versionId:null, title:'Calculadora', height:240 };
  const page = await service.createDocument(owner, { workspaceId, title:'Página anterior', markdown:'```amate-app\n' + JSON.stringify(ref) + '\n```' });
  await db.insert(documentApplications).values({ id:appId, documentId:page.id, blockId:randomUUID(), draftId:sourceId });
  await db.insert(applicationSources).values({ id:sourceId, applicationId:appId, source, hash:'fixture' });
  await expect(publicApplicationSource(workspaceId,page.id,appId)).rejects.toMatchObject({ status:404 });
  await release(page.id, 'live');
  expect(await publicApplicationSource(workspaceId,page.id,appId)).toEqual(manifest);
  await release(page.id, 'snapshot');
  await expect(publicApplicationSource(workspaceId,page.id,appId)).rejects.toMatchObject({ status:404 });

  const blockId = randomUUID(), templateId = randomUUID();
  await db.insert(workspaceTemplates).values({ id:templateId, workspaceId, name:'Plantilla anterior',
    snapshot:{ savedAt:new Date().toISOString(), nodes:[{ id:page.id, title:'Origen', kind:'page', parentId:null, private:true, navigationLabel:null, tasks:[],
      content:{ type:'doc', content:[{ type:'applicationBlock', attrs:{ blockId, reference:JSON.stringify(ref) } }] },
      apps:{ [blockId]:{ draft:source, published:null, sameSource:false } } }] } });
  const copy = await instantiateTemplate(owner, workspaceId, { templateId, name:'Copia', parentId:null, visibility:'private', assigneeIds:[], operationId:randomUUID() });
  await release(copy.id,'snapshot');
  const publicCopy = await publicDocument(workspaceId,copy.id);
  const block = parseMarkdown(publicCopy!.markdown).content!.find(node => node.type === 'applicationBlock')!;
  const cloned = decodeAppRef(block.attrs!.reference);
  expect(cloned.versionId).toEqual(expect.any(String));
  expect(cloned.title).toBe(manifest.title);
  expect(await publicApplicationSource(workspaceId,copy.id,cloned.versionId!)).toEqual(manifest);
  await expect(publicApplicationSource(workspaceId,copy.id,appId)).rejects.toMatchObject({ status:404 });
});

it('isolates releases, inherited exceptions, search passages and template copies with working apps, databases and assignments', async () => {
  const folder = await service.createDocument(owner, { workspaceId, kind: 'folder', title: 'Protocolos' });
  const app = randomUUID(), draft = randomUUID(), version = randomUUID();
  const source = { format: 1 as const, title: 'Calculadora', entry: 'App.tsx',
    files: [{ path: 'App.tsx', content: 'export default function App() { return <p>123</p>; }' }], dependencies: APP_UI_CATALOG, capabilities: [] };
  const ref = { format: 1, applicationId: app, versionId: version, title: source.title, height: 240 };
  const dataset = newDatabase('table');
  const text = ['# Inicio', 'Información inicial del manual. '.repeat(30), '## Entrega', 'Identificador nepomuceno.',
    '```' + DATABASE_LANGUAGE + '\n' + JSON.stringify(dataset) + '\n```', '```' + APP_LANGUAGE + '\n' + JSON.stringify(ref) + '\n```'].join('\n\n');
  const page = await service.createDocument(owner, { workspaceId, parentId: folder.id, title: 'Manual', markdown: text });
  const hidden = await service.createDocument(owner, { workspaceId, parentId: folder.id, title: 'Apéndice' });
  await release(hidden.id, 'hide');
  const [snapshot] = await db.select().from(documentSnapshots).where(eq(documentSnapshots.documentId, page.id));
  const doc = new Doc(); applyUpdate(doc, snapshot.state);
  const blocks = getDocumentBlocks(doc); doc.destroy();
  const oldBlock = blocks.find(block => block.type === 'applicationBlock')!.id;
  await db.insert(documentApplications).values({ id: app, documentId: page.id, draftId: draft, blockId: oldBlock });
  await db.insert(applicationSources).values({ id: draft, applicationId: app, source: { engine: { ...APP_ENGINE, catalog: APP_UI_CATALOG }, manifest: source }, hash: 'fixture' });
  await db.insert(applicationVersions).values({ id: version, applicationId: app, sourceId: draft, number: 1 });
  await db.insert(documentTasks).values({ id: randomUUID(), documentId: page.id, blockId: oldBlock, title: 'Revisar el cálculo', creatorKey: 'user:' + owner.userId, fingerprint: 'fixture' });
  await service.setWorkspaceHome(owner, workspaceId, page.id);
  expect((await service.listWorkspaces(reader))[0].homeDocumentId).toBe(page.id);
  await expect(service.setWorkspaceHome(editor, workspaceId, page.id)).rejects.toMatchObject({ status: 403 });
  const [hit] = await service.searchDocuments(reader, 'nepomuceno', workspaceId);
  expect(hit.snippet).toContain('nepomuceno');
  expect(hit.section).toBe('heading:1');
  const exact = await service.searchDocuments(reader, 'Manual', workspaceId);
  expect(exact.find(result => result.id === page.id)).not.toHaveProperty('section');

  await release(folder.id,'snapshot');
  expect(await publicDocument(workspaceId, hidden.id)).toBeUndefined();
  const input = { name: 'Manual base', sourceId: folder.id, operationId: randomUUID() };
  const [template, duplicate] = await Promise.all([saveTemplate(editor, workspaceId, input), saveTemplate(editor, workspaceId, input)]);
  expect(duplicate).toEqual(template);
  expect(await saveTemplate(editor, workspaceId, input)).toEqual(template);
  await expect(templateLibrary(reader, workspaceId)).rejects.toMatchObject({ status: 403 });
  await db.update(documents).set({ title: 'Borrador', searchText: 'Nuevo texto' }).where(eq(documents.id, page.id));
  expect(await publicDocument(workspaceId, page.id)).toMatchObject({ title: 'Manual', markdown: expect.stringContaining('nepomuceno') });
  expect((await publicNodes(workspaceId)).find(node => node.id === page.id)?.title).toBe('Manual');
  expect((await publicApplicationSource(workspaceId, page.id, version)).title).toBe(source.title);
  expect((await managePublication(owner,workspaceId)).items.find(i=>i.id===page.id)).toMatchObject({pending:true,version:1});
  expect((await release(page.id,'snapshot')).items.find(i=>i.id===page.id)).toMatchObject({pending:false,version:2});
  await expect(publicApplicationSource(workspaceId, page.id, version)).rejects.toMatchObject({ status: 404 });
  await release(page.id, 'live');
  await db.update(documents).set({ title: 'En vivo' }).where(eq(documents.id, page.id));
  expect(await publicDocument(workspaceId, page.id)).toMatchObject({ title: 'En vivo' });

  const instance = { templateId: template.id, name: 'Lanzamiento', parentId: null, visibility: 'private' as const, assigneeIds: [reader.userId], operationId: randomUUID() };
  await expect(instantiateTemplate(owner, workspaceId, {...instance, visibility:'public'})).rejects.toMatchObject({ status: 400 });
  const copy = await instantiateTemplate(owner, workspaceId, instance);
  expect(await instantiateTemplate(owner, workspaceId, instance)).toEqual(copy);
  const children = await db.select().from(documents).where(eq(documents.parentId, copy.id));
  expect(children).toHaveLength(2);
  await release(copy.id,'snapshot');
  const copiedPage = children.find(item => item.title === 'Manual')!;
  expect(await publicDocument(workspaceId, children.find(item => item.title === 'Apéndice')!.id)).toBeUndefined();
  const content = parseMarkdown(copiedPage.searchText).content!;
  expect(decodeDatabase(content.find(block => block.type === 'databaseBlock')!.attrs!.spec).name).toBe(dataset.name);
  const cloned = decodeAppRef(content.find(block => block.type === 'applicationBlock')!.attrs!.reference);
  expect(cloned.applicationId).not.toBe(app);
  expect(cloned.versionId).not.toBe(version);
  expect(await publicApplicationSource(workspaceId, copiedPage.id, cloned.versionId!)).toEqual(source);
  const [task] = await db.select().from(documentTasks).where(eq(documentTasks.documentId, copiedPage.id));
  const [appRecord] = await db.select().from(documentApplications).where(eq(documentApplications.id, cloned.applicationId!));
  expect(task.blockId).toBe(appRecord.blockId); expect(task.blockId).not.toBe(oldBlock);
  expect(await db.select().from(taskAssignees).where(and(eq(taskAssignees.taskId, task.id), eq(taskAssignees.userId, reader.userId)))).toHaveLength(1);
});
