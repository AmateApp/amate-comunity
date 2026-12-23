import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { getDb, projectedFile, storageQueue as queue, workspaceStorage as targets } from '@amate/db';
import { SKILL_CODEC_VERSION, jsonDocument, readDocument } from '@amate/editor';
import * as Y from 'yjs';
import type { Tx } from './usage/resources';
import { access, documentAccess } from './service';
import { AppError } from './errors';
import { loadImage } from './image-storage';
import { documentMedia } from './document-media';
import { openCloud } from './workspace-storage';
import { loadStoredDocument } from './stored-document';

async function exportPage(tx: Tx, target: typeof targets.$inferSelect, id: string) {
  const { workspaceId, userId } = target;
  await access({ userId }, workspaceId, 'admin', tx);
  const page = await documentAccess({ userId, allowedWorkspaceIds: [workspaceId] }, id, 'reader', tx)
    .catch(error => {
      if (error instanceof AppError && (error.status === 404 || error.status === 403)) return null;
      throw error;
    });
  const cloud = await openCloud(target);
  const path = id + '/';
  try {
    const old = await cloud.list(path);
    const write = async (name: string, data: Uint8Array | string, type = 'application/octet-stream') => {
      await cloud.write(path + name, data, type);
      old.delete(path + name);
    };
    if (page && page.document.workspaceId === workspaceId && !page.document.purgedAt && !page.document.scribaMemoryOwner) {
      const { kind, title, parentId, mediaOrigins, skillFormat } = page.document;
      let revision: string | undefined;
      if (kind === 'page') {
        const doc = await loadStoredDocument(tx, id);
        if (!doc) throw new Error('Missing document state');
        try {
          const content = readDocument(doc);
          revision = content.revision;
          let markdown = content.markdown;
          const files = new Set<string>();
          for (const media of documentMedia(jsonDocument(doc))) {
            if (media.documentId !== id || files.has(media.file)) continue;
            files.add(media.file);
            const name = 'assets/' + media.file;
            if (!old.delete(path + name)) {
              const asset = await loadImage('images/' + workspaceId + '/' + (mediaOrigins?.[media.file] ?? id) + '/' + media.file);
              if (!asset?.stream) throw new Error('Missing asset');
              await write(name, new Uint8Array(await new Response(asset.stream).arrayBuffer()), asset.blob.contentType);
            }
            markdown = markdown.replaceAll('/api/documents/' + id + '/images/' + media.file, name);
          }
          if (skillFormat) {
            const file = await projectedFile(tx, id, revision, SKILL_CODEC_VERSION);
            if (!file) throw new Error('Missing skill file');
            await write('source', file.bytes);
          }
          await write('document.yjs', Y.encodeStateAsUpdate(doc));
          await write('document.md', markdown, 'text/markdown; charset=utf-8');
        } finally { doc.destroy(); }
      }
      await write('metadata.json', JSON.stringify({ id, kind, title, parentId, revision, skillFormat }), 'application/json');
    }
    // Only remove keys owned by this exporter. Never delete arbitrary bucket contents.
    for (const key of old) {
      if (/^(document\.md|document\.yjs|metadata\.json|source|assets\/[a-f0-9-]+\.(png|jpe?g|gif|webp|wav))$/.test(key.slice(path.length)))
        await cloud.remove(key);
    }
  } finally { cloud.close(); }
}

// A read-consistent view of the Yjs snapshot and log. Never hold a document
// lock across provider I/O. A concurrent edit wins over our acknowledgement.
async function syncNext(workspaceId?: string) {
  return getDb().transaction(async tx => {
    const [row] = await tx.select({ target: targets, job: queue }).from(queue)
      .innerJoin(targets, eq(targets.workspaceId, queue.workspaceId))
      .where(workspaceId ? eq(queue.workspaceId, workspaceId) : lte(queue.due, sql`now()`))
      .orderBy(asc(queue.due), asc(queue.documentId)).limit(1)
      .for('no key update', { of: targets, skipLocked: true });
    if (!row) return 'idle';
    const { job, target } = row;
    const match = and(eq(queue.workspaceId, job.workspaceId), eq(queue.documentId, job.documentId), eq(queue.generation, job.generation));
    try {
      await exportPage(tx, target, job.documentId);
    } catch (error) {
      if (error instanceof Error) console.warn('Cloud export failed', error.name);
      await tx.update(targets).set({ failedAt: new Date() }).where(eq(targets.workspaceId, job.workspaceId));
      await tx.update(queue).set({ due: sql`now() + interval '1 minute'` }).where(match);
      return 'failed';
    }
    await tx.delete(queue).where(match);
    await tx.update(targets).set({ syncedAt: new Date(), failedAt: null }).where(eq(targets.workspaceId, job.workspaceId));
    return 'saved';
  }, { isolationLevel: 'repeatable read' });
}

export async function syncStorage(workspaceId?: string) {
  const deadline = Date.now() + 15000;
  let saved = 0;
  while (saved < 20 && Date.now() < deadline) {
    const state = await syncNext(workspaceId);
    if (state !== 'saved') return { saved, failed: state === 'failed' };
    saved++;
  }
  return { saved, failed: false };
}
