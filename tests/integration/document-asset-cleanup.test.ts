import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { assetCleanupFiles as files, assetCleanupJobs as jobs, closeDb, documentSnapshots, documents, documentUpdates,
  getDb, operations, workspaceStorage, workspaceLimits, supportStorage, user, workspaceMembers, workspaces, workspaceTemplates } from '../../packages/db/src';
import { VOICE_NOTE_LANGUAGE, VOICE_RATE } from '../../packages/editor/src';
import { startCollaborationServer } from '../../apps/collab/src';
import { service } from '../../apps/web/src/lib/service';
import { processAssetCleanup } from '../../apps/web/src/lib/asset-cleanup';
import { instantiateTemplate, saveTemplate } from '../../apps/web/src/lib/workspace-templates';
import * as storage from '../../apps/web/src/lib/image-storage';
import { GET as maintenance } from '../../apps/web/src/app/api/maintenance/jobs/route';
import { configureStorage, storageStatus } from '../../apps/web/src/lib/workspace-storage';
import { syncStorage } from '../../apps/web/src/lib/cloud-sync';
import { memoryFolder } from '../../apps/web/src/lib/scriba/memory';
import { s3Files } from '../support/s3-files';
import { createBlobApi } from '../support/blob-api';

const db = getDb(), owner = { userId: randomUUID() };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1cAAAAASUVORK5CYII=', 'base64');
const pcm = new Uint8Array(VOICE_RATE * 2), mediaBytes = png.length + pcm.length + 44;
const token = 'vercel_blob_rw_brandingtest_disposable';
let blob: Awaited<ReturnType<typeof createBlobApi>>, collab: Awaited<ReturnType<typeof startCollaborationServer>>;
let w: string;
async function space() {
  const id = randomUUID();
  await db.insert(workspaces).values({ id, createdBy: owner.userId, name: 'QA' });
  await db.insert(workspaceMembers).values({ workspaceId: id, ...owner, role: 'admin' });
  return id;
}
beforeAll(async () => {
  blob = await createBlobApi(0, 1); // Force a continuation between the image and the recording.
  vi.stubEnv('AMATE_IMAGE_STORAGE', 'blob');
  vi.stubEnv('VERCEL_BLOB_API_URL', blob.url + '/blob');
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', token);
  vi.stubEnv('CRON_SECRET', 'local-maintenance');
  vi.stubEnv('PORT', '0');
  vi.stubEnv('REDIS_URL', '');
  collab = await startCollaborationServer({ handleSignals: false });
  const address = collab.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local collaboration port');
  vi.stubEnv('COLLABORATION_HTTP_URL', 'http://127.0.0.1:' + address.port);
  await db.insert(user).values({ id: owner.userId, email: owner.userId + '@example.test', name: 'QA' });
});
beforeEach(async () => { w = await space(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(jobs).where(eq(jobs.workspaceId, w));
  await db.delete(workspaces).where(eq(workspaces.id, w));
});
afterAll(async () => {
  await db.delete(user).where(eq(user.id, owner.userId));
  await collab?.stop();
  await blob?.close();
  vi.unstubAllEnvs();
  await closeDb();
});

const prefix = (id: string) => `images/${w}/${id}/`;
const clean = (id: string, maxSteps?: number) => processAssetCleanup({ prefix: prefix(id), maxSteps });
async function ready(id: string) {
  for (const table of [files, jobs]) await db.update(table).set({ nextAttemptAt: new Date(0) }).where(eq(table.prefix, prefix(id)));
}
async function usage() {
  return (await db.select().from(supportStorage).where(eq(supportStorage.workspaceId, w)))[0].usedBytes;
}
async function object(path: string) {
  return fetch(blob.url + '/objects/' + path, { headers: { Authorization: 'Bearer ' + token } });
}
async function media() {
  const page = await service.createDocument(owner, { workspaceId: w, title: 'Origen', operationId: randomUUID() });
  const image = await service.uploadImage(owner, page.id, png, 'image/png');
  const voice = await service.uploadVoice(owner, page.id, pcm, randomUUID());
  const markdown = ['![Figura](' + image.src + ')', ['```' + VOICE_NOTE_LANGUAGE,
    JSON.stringify({ source: voice, transcript: 'Instrucciones' }), '```'].join('\n')].join('\n\n');
  await service.editDocument(owner, { id: page.id, operationId: randomUUID(), expectedRevision: page.revision, markdown });
  return { id: page.id, markdown, image: image.src.split('/').at(-1)!, voice: voice.assetId + '.wav' };
}
async function trash(id: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  return service.deleteDocument(owner, { id, expectedRevision: row.revision, operationId: randomUUID() });
}
async function purge(id: string) {
  await trash(id);
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  const input = { id, expectedRevision: row.revision, operationId: randomUUID() };
  const receipt = await service.recoverDocument(owner, input, true);
  return { input, receipt };
}
const instance = (templateId: string) => instantiateTemplate(owner, w, { templateId, operationId: randomUUID(), assigneeIds: [],
  name: 'Copia', parentId: null, visibility: 'private' });

it('persists the purge, preserves its receipt and quota, resumes pagination, and releases confirmed bytes exactly once', async () => {
  const source = await media();
  const { input, receipt } = await purge(source.id);
  expect(await service.recoverDocument(owner, input, true)).toEqual(receipt);
  await expect(service.recoverDocument(owner, { ...input, operationId: randomUUID() })).rejects.toMatchObject({ status: 404 });
  expect(await usage()).toBe(mediaBytes);
  const [tombstone] = await db.select().from(documents).where(eq(documents.id, source.id));
  expect(tombstone).toMatchObject({ title: '', searchText: '', assetBytes: mediaBytes, mediaOrigins: null });
  for (const table of [documentSnapshots, documentUpdates]) expect(await db.select().from(table).where(eq(table.documentId, source.id))).toHaveLength(0);
  expect(await db.select().from(operations).where(and(eq(operations.documentId, source.id), eq(operations.kind, 'create-document')))).toMatchObject([{ result: '{}' }]);

  // Downgrade while bytes are pending: a second upload must still obey the quota.
  const destination = await service.createDocument(owner, { workspaceId: w, title: 'x' });
  await db.insert(workspaceLimits).values({ workspaceId: w, storageBytes: mediaBytes + 1 });
  await expect(service.uploadVoice(owner, destination.id, pcm, randomUUID())).rejects.toMatchObject({ code: 'storage_limit' });
  expect(await clean(source.id, 1)).toMatchObject({ removed: 0, failed: 0 });
  expect(await db.select().from(jobs).where(eq(jobs.prefix, prefix(source.id)))).toMatchObject([{ cursor: expect.any(String), listed: false }]);
  const results = await Promise.all([clean(source.id), clean(source.id)]);
  expect(results.reduce((sum, r) => sum + r.removed, 0)).toBe(2);
  expect(await clean(source.id)).toEqual({ steps: 0, removed: 0, failed: 0 });
  for (const file of [source.image, source.voice]) expect((await object(prefix(source.id) + file)).status).toBe(404);
  expect(await usage()).toBe(1);
  await service.uploadImage(owner, destination.id, png, 'image/png');
  expect(await usage()).toBe(1 + png.length);
  expect(await service.recoverDocument(owner, input, true)).toEqual(receipt);
  await db.delete(workspaceLimits).where(eq(workspaceLimits.workspaceId, w));
});

it('keeps failed or uncertain deletes charged, acknowledges missing objects and completes through scheduled maintenance', async () => {
  const source = await media();
  await purge(source.id);
  const remove = storage.deleteCleanupAsset;
  const spy = vi.spyOn(storage, 'deleteCleanupAsset').mockImplementation(async (path, version, signal) => {
    await remove(path, version, signal);
    if (path.endsWith('.wav')) throw new Error('Response timed out after deletion');
  });
  const request = () => new Request('http://localhost/api/maintenance/jobs', { headers: { Authorization: 'Bearer local-maintenance' } });
  const attempt = await maintenance(request());
  expect(attempt.status).toBe(503);
  expect(await attempt.json()).toMatchObject({ mediaCleanup: { removed: 1, failed: 1 } });
  expect(await usage()).toBe(pcm.length + 44);
  expect(await db.select().from(files).where(eq(files.prefix, prefix(source.id)))).toMatchObject([{ name: source.voice }]);
  expect(await clean(source.id)).toMatchObject({ steps: 0 });
  spy.mockRestore();
  await ready(source.id);
  expect((await maintenance(new Request(request().url))).status).toBe(401);
  const retry = await maintenance(request());
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ mediaCleanup: { removed: 1, failed: 0 } });
  expect(await usage()).toBe(0);
});

it.each([false, true])('keeps both media types for saved templates and instances (copy before purge = %s)', async before => {
  const source = await media();
  const template = await saveTemplate(owner, w, { sourceId: source.id, name: 'Modelo', operationId: randomUUID() });
  const early = before ? await instance(template.id) : null;
  if (early) await db.delete(workspaceTemplates).where(eq(workspaceTemplates.id, template.id));
  await purge(source.id);
  expect(await clean(source.id)).toMatchObject({ removed: 0, failed: 0 });
  expect((await db.select().from(documents).where(eq(documents.id, source.id)))[0].assetBytes).toBe(mediaBytes);
  const copy = early ?? await instance(template.id);
  const copyTemplate = await saveTemplate(owner, w, { sourceId: copy.id, name: 'Segunda generación', operationId: randomUUID() });
  const content = await service.readDocument(owner, copy.id);
  expect(content.markdown).toContain('/api/documents/' + copy.id + '/images/' + source.image);
  expect(content.markdown).toContain(copy.id);
  const image = await object(await service.imageDirectory(owner, copy.id, 'viewer', source.image) + '/' + source.image);
  const voice = await object(await service.voiceDirectory(owner, copy.id, 'viewer', source.voice) + '/' + source.voice);
  expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
  expect((await voice.arrayBuffer()).byteLength).toBe(pcm.length + 44);
  await db.delete(workspaceTemplates).where(eq(workspaceTemplates.id, template.id));
  await purge(copy.id);
  await ready(source.id);
  expect(await clean(source.id)).toMatchObject({ removed: 0, failed: 0 }); // Only the captured origin map remains.
  await db.delete(workspaceTemplates).where(eq(workspaceTemplates.id, copyTemplate.id));
  await ready(source.id);
  expect(await clean(source.id)).toMatchObject({ removed: 2, failed: 0 });
  expect(await usage()).toBe(0);
});

it('protects restorable versions and recoverable trash, then ignores expired and foreign references', async () => {
  const source = await media();
  const other = await space();
  try {
    await service.createDocument(owner, { workspaceId: other, title: 'Otro espacio', markdown: source.markdown });
    await storage.putPrivateAsset(`images/${other}/${source.id}/${source.image}`, png, 'image/png');
    await service.createDocument(owner, { workspaceId: w, title: 'Ejemplos de sintaxis',
      markdown: '`![Figura](/api/documents/' + source.id + '/images/' + source.image + ')` y `' + source.voice + '`' });
    const history = await service.createDocument(owner, { workspaceId: w, title: 'Historial', markdown: source.markdown });
    await service.editDocument(owner, { id: history.id, operationId: randomUUID(), expectedRevision: history.revision, markdown: 'Sin medios' });
    await purge(source.id);
    expect(await clean(source.id)).toMatchObject({ removed: 0, failed: 0 });
    await trash(history.id);
    await ready(source.id);
    expect(await clean(source.id)).toMatchObject({ removed: 0, failed: 0 });
    await db.update(documents).set({ deletedAt: new Date(Date.now() - 31 * 86400_000) }).where(eq(documents.id, history.id));
    await ready(source.id);
    expect(await clean(source.id)).toMatchObject({ removed: 2, failed: 0 });
    expect((await object(`images/${other}/${source.id}/${source.image}`)).status).toBe(200);
  } finally { await db.delete(workspaces).where(eq(workspaces.id, other)); }
});

it('reconciles the actual bytes of retained objects again when the provider inventory changes', async () => {
  const source = await media();
  await saveTemplate(owner, w, { sourceId: source.id, name: 'Modelo', operationId: randomUUID() });
  await purge(source.id);
  expect(await clean(source.id)).toMatchObject({ removed: 0 });
  await storage.deleteImageAssets([prefix(source.id) + source.voice]);
  expect(await usage()).toBe(mediaBytes);
  await ready(source.id);
  expect(await clean(source.id)).toMatchObject({ removed: 0, failed: 0 });
  expect(await usage()).toBe(png.length);
  expect((await object(prefix(source.id) + source.image)).status).toBe(200);
});

it('waits for an in-flight upload and rejects delayed writes to the purged page', async () => {
  const page = await service.createDocument(owner, { workspaceId: w, title: 'Carrera' });
  let releaseUpload!: () => void, signalEntry!: () => void;
  const entered = new Promise<void>(resolve => { signalEntry = resolve; });
  const finish = new Promise<void>(resolve => { releaseUpload = resolve; });
  const put = storage.storeImage;
  vi.spyOn(storage, 'storeImage').mockImplementationOnce(async (...args) => {
    signalEntry(); await finish; return put(...args);
  });
  const upload = service.uploadImage(owner, page.id, png, 'image/png');
  await entered;
  const deletion = purge(page.id);
  try {
    await vi.waitFor(async () => {
      const blocked = await db.execute(sql`select 1 from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and query like '%documents%for share%'`);
      expect(blocked.rowCount).toBeGreaterThan(0);
    });
  } finally { releaseUpload(); }
  await upload; await deletion;
  await expect(service.uploadImage(owner, page.id, png, 'image/png')).rejects.toMatchObject({ status: 404 });
  expect(await clean(page.id)).toMatchObject({ removed: 1, failed: 0 });
  expect(await usage()).toBe(0);
});

it('rebuilds an expired listing cursor without releasing quota, and reconciles a legacy undercount', async () => {
  const source = await media();
  await purge(source.id);
  await db.update(documents).set({ assetBytes: 0 }).where(eq(documents.id, source.id));
  expect(await usage()).toBe(0);
  await clean(source.id, 1);
  const partial = await usage();
  expect(partial).toBeGreaterThan(0);
  const list = vi.spyOn(storage, 'listCleanupAssets').mockRejectedValue(new Error('Expired cursor'));
  for (let attempt = 0; attempt < 3; attempt++) {
    await ready(source.id);
    expect((await clean(source.id, 1)).failed).toBe(1);
    expect(await usage()).toBe(partial);
  }
  expect(await db.select().from(jobs).where(eq(jobs.prefix, prefix(source.id)))).toMatchObject([{ cursor: null, listed: false }]);
  list.mockRestore();
  await ready(source.id);
  expect(await clean(source.id, 2)).toMatchObject({ failed: 0, removed: 0 });
  expect(await usage()).toBe(mediaBytes);
  expect(await clean(source.id)).toMatchObject({ failed: 0, removed: 2 });
  expect(await usage()).toBe(0);
});

it('rejects a misplaced object in a provider listing before deleting or changing the quota', async () => {
  const source = await media();
  await purge(source.id);
  const other = await space();
  try {
    const foreign = `images/${other}/${source.id}/${source.image}`;
    await storage.putPrivateAsset(foreign, png, 'image/png');
    vi.spyOn(storage, 'listCleanupAssets').mockResolvedValueOnce({ blobs: [{ pathname: foreign, size: png.length }], hasMore: false });
    const remove = vi.spyOn(storage, 'deleteCleanupAsset');
    expect(await clean(source.id)).toMatchObject({ failed: 1, removed: 0 });
    expect(remove).not.toHaveBeenCalled();
    expect(await usage()).toBe(mediaBytes);
    await ready(source.id);
    expect(await clean(source.id)).toMatchObject({ failed: 0, removed: 2 });
    expect((await object(foreign)).status).toBe(200);
  } finally { await db.delete(workspaces).where(eq(workspaces.id, other)); }
});

it('carries pending document cleanup through workspace deletion and retries a provider outage', async () => {
  const source = await media();
  await purge(source.id);
  await clean(source.id, 1);
  vi.spyOn(storage, 'listCleanupAssets').mockRejectedValueOnce(new Error('Storage offline'));
  const closure = await service.deleteWorkspace(owner, w, 'QA');
  expect(closure).toMatchObject({ success: true, warning: expect.any(String) });
  const root = 'images/' + w + '/';
  expect(await db.select().from(jobs).where(eq(jobs.workspaceId, w))).toMatchObject([{ prefix: root, documentId: null }]);
  await db.update(jobs).set({ nextAttemptAt: new Date(0) }).where(eq(jobs.prefix, root));
  expect(await processAssetCleanup({ prefix: root })).toMatchObject({ removed: 2, failed: 0 });
  expect((await object(prefix(source.id) + source.voice)).status).toBe(404);
});

it('syncs Yjs, Markdown and referenced media to a private prefix, retries outages and excludes private memory', async () => {
  const credentials = { accessKeyId: randomUUID(), secretAccessKey: randomUUID() };
  const root = 'amate/' + w + '/';
  const s3 = await s3Files(root, credentials.accessKeyId);
  const config = { kind: 's3', bucket: 'test-bucket', region: 'us-east-1', credentials };
  const oldEndpoint = process.env.AMATE_CLOUD_S3_ENDPOINT;
  vi.stubEnv('AMATE_CLOUD_S3_ENDPOINT', s3.endpoint);
  try {
    const source = await media();
    await memoryFolder(owner, w, 'es');
    const dir = root + source.id + '/';
    vi.spyOn(storage, 'loadImage').mockImplementation(async path => {
      const response = await object(path);
      if (!response.ok || !response.body) return null;
      return { statusCode: 200, stream: response.body, blob: { contentType: response.headers.get('content-type')! } };
    });
    expect(await storageStatus(owner, w)).toEqual({ canManage: true, target: null, pending: 0 });
    await expect(configureStorage({ ...owner, allowedWorkspaceIds: [w] }, w, config, false)).rejects.toMatchObject({ status: 403 });
    await expect(configureStorage(owner, w, { ...config, endpoint: s3.endpoint }, false)).rejects.toMatchObject({ code: 'storage_config' });
    s3.offline(true);
    await expect(configureStorage(owner, w, config, false)).rejects.toMatchObject({ code: 'storage_check' });
    expect((await storageStatus(owner, w)).target).toBeNull();
    s3.offline(false);
    const result = await configureStorage(owner, w, config, false);
    expect(result).toEqual({ storage: { kind: 's3', bucket: config.bucket, region: config.region } });
    const [saved] = await db.select().from(workspaceStorage).where(eq(workspaceStorage.workspaceId, w));
    expect(saved.credentials).not.toContain(credentials.secretAccessKey);
    expect(JSON.stringify(await storageStatus(owner, w))).not.toContain(credentials.accessKeyId);
    expect(s3.objects.size).toBe(0);
    expect(await syncStorage(w)).toEqual({ saved: 1, failed: false });
    expect(s3.objects.size).toBe(5);
    expect(s3.objects.get(dir + 'assets/' + source.image)).toEqual(png);
    expect(s3.objects.get(dir + 'assets/' + source.voice)?.byteLength).toBeGreaterThan(44);
    expect(s3.objects.get(dir + 'document.md')?.toString()).toContain('assets/' + source.image);
    expect(s3.objects.get(dir + 'document.yjs')?.byteLength).toBeGreaterThan(0);
    expect(JSON.parse(s3.objects.get(dir + 'metadata.json')!.toString())).toMatchObject({ title: 'Origen' });

    await db.update(documents).set({ title: 'Cambio local' }).where(eq(documents.id, source.id));
    s3.offline(true);
    expect(await syncStorage(w)).toEqual({ saved: 0, failed: true });
    expect(await storageStatus(owner, w)).toMatchObject({ pending: 1, target: { failedAt: expect.any(Date) } });
    s3.offline(false);
    expect(await syncStorage(w)).toEqual({ saved: 1, failed: false });
    expect(JSON.parse(s3.objects.get(dir + 'metadata.json')!.toString())).toMatchObject({ title: 'Cambio local' });
    s3.objects.set(dir + 'private.txt', Buffer.from('unmanaged'));
    await trash(source.id);
    expect(await syncStorage(w)).toEqual({ saved: 1, failed: false });
    expect([...s3.objects.keys()]).toEqual([dir + 'private.txt']);
    await service.createDocument(owner, { workspaceId: w, title: 'Solo local' });
    expect((await storageStatus(owner, w)).pending).toBe(1);
    await configureStorage(owner, w, { kind: 'local' }, false);
    expect(await storageStatus(owner, w)).toEqual({ canManage: true, target: null, pending: 0 });
    expect(await syncStorage(w)).toEqual({ saved: 0, failed: false });
  } finally {
    vi.stubEnv('AMATE_CLOUD_S3_ENDPOINT', oldEndpoint);
    await s3.close();
  }
});
