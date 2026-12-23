import { randomUUID } from 'node:crypto';
import { isNull, and, eq, sql } from 'drizzle-orm';
import { loadStoredDocument } from '../stored-document';
import { getDb, documents, knowledgeChunks, knowledgeDocuments, knowledgeEdges } from '@amate/db';
import { readDocument, type DocumentSection } from '@amate/editor';
import { analyzeDocument, KNOWLEDGE_ENGINE_VERSION } from './extract';
import { embedSafely, getEmbedder, quantize } from './embeddings';

export interface SyncResult { indexed: number; pending: number }

/**
 * Sections of the durable state, exactly as `read_document` reports them.
 * Updates are persisted before they are applied, so the latest snapshot plus
 * the update log is the current document. This only reads: the collaboration
 * owner stays the single writer. One repeatable-read transaction keeps a
 * concurrent compaction (snapshot inserted, log deleted) from being half seen.
 */
async function durableSections(documentId: string): Promise<DocumentSection[]> {
  return getDb().transaction(async tx => {
    const ydoc = await loadStoredDocument(tx, documentId);
    if (!ydoc) return [];
    try { return readDocument(ydoc).sections; } finally { ydoc.destroy(); }
  }, { isolationLevel: 'repeatable read' });
}

async function indexDocument(documentId: string, model: string | null): Promise<void> {
  const db = getDb();
  const [row] = await db.select({ id: documents.id, workspaceId: documents.workspaceId, title: documents.title, skillFormat:documents.skillFormat, updatedAt: documents.updatedAt, kind: documents.kind, deletedAt: documents.deletedAt })
    .from(documents).where(and(eq(documents.id, documentId), isNull(documents.scribaMemoryOwner)));
  if (!row || row.deletedAt || row.kind !== 'page') {
    await db.delete(knowledgeChunks).where(eq(knowledgeChunks.documentId, documentId));
    await db.delete(knowledgeEdges).where(eq(knowledgeEdges.documentId, documentId));
    await db.delete(knowledgeDocuments).where(eq(knowledgeDocuments.documentId, documentId));
    return;
  }
  let sections: DocumentSection[] = [];
  try { sections = await durableSections(documentId); }
  catch (error) {
    // An unreadable page must not block its workspace: it stays findable by title.
    console.error(JSON.stringify({ event: 'knowledge_read_failed', documentId, message: error instanceof Error ? error.message : 'unknown' }));
  }
  const analysis = analyzeDocument(row.title, sections,row.skillFormat);
  const [previous] = await db.select().from(knowledgeDocuments).where(eq(knowledgeDocuments.documentId, documentId));
  const stored = previous && previous.embeddingModel === model && model
    ? await db.select({ hash: knowledgeChunks.embeddingHash, embedding: knowledgeChunks.embedding }).from(knowledgeChunks).where(eq(knowledgeChunks.documentId, documentId))
    : [];
  const vectors = new Map<string, Buffer>();
  for (const chunk of stored) if (chunk.embedding) vectors.set(chunk.hash, chunk.embedding);
  const missing = [...new Map(analysis.chunks.filter(chunk => !vectors.has(chunk.embeddingHash)).map(chunk => [chunk.embeddingHash, chunk.embeddingText])).entries()];
  if (model && missing.length) {
    const embedded = await embedSafely(missing.map(([, text]) => text), 'passage');
    if (embedded?.model === model) embedded.vectors.forEach((vector, index) => vectors.set(missing[index]![0], quantize(vector)));
  }
  const complete = Boolean(model) && analysis.chunks.every(chunk => vectors.has(chunk.embeddingHash));

  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'knowledge:' + documentId}, 0))`);
    const [live] = await tx.select({ id: documents.id }).from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt))).for('share');
    if (!live) return;
    const [current] = await tx.select({ sourceUpdatedAt: knowledgeDocuments.sourceUpdatedAt }).from(knowledgeDocuments).where(eq(knowledgeDocuments.documentId, documentId));
    // A concurrent run that observed a newer document wins.
    if (current && current.sourceUpdatedAt.getTime() > row.updatedAt.getTime()) return;
    await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.documentId, documentId));
    await tx.delete(knowledgeEdges).where(eq(knowledgeEdges.documentId, documentId));
    await tx.insert(knowledgeChunks).values(analysis.chunks.map(chunk => ({
      id: randomUUID(), documentId, workspaceId: row.workspaceId, sectionId: chunk.sectionId, headingPath: chunk.headingPath,
      ordinal: chunk.ordinal, content: chunk.content, embeddingHash: chunk.embeddingHash, embedding: vectors.get(chunk.embeddingHash) ?? null,
    })));
    if (analysis.edges.length) await tx.insert(knowledgeEdges).values(analysis.edges.map(edge => ({ ...edge, documentId, workspaceId: row.workspaceId })));
    const values = {
      workspaceId: row.workspaceId, engineVersion: KNOWLEDGE_ENGINE_VERSION, sourceUpdatedAt: row.updatedAt, contentHash: analysis.contentHash,
      docType: analysis.docType, status: analysis.status, summary: analysis.summary, tags: analysis.tags, fields: analysis.fields,
      outline: analysis.outline, chars: analysis.chars, embeddingModel: complete ? model : null, indexedAt: new Date(),
    };
    await tx.insert(knowledgeDocuments).values({ documentId, ...values }).onConflictDoUpdate({ target: knowledgeDocuments.documentId, set: values });
  });
}

/**
 * Bring a workspace's projection up to date. Staleness is derived from
 * `documents.updated_at`, which every content, title, move and trash change
 * already bumps, so no writer has to notify the index. Bounded by
 * `maxDocuments` and `deadlineMs`; the remainder is reported as `pending`.
 */
export async function syncWorkspace(workspaceId: string, options: { maxDocuments?: number; deadlineMs?: number } = {}): Promise<SyncResult> {
  const model = (await getEmbedder())?.model ?? null;
  const stale = await getDb().execute<{ id: string }>(sql`
    select d.id from documents d left join knowledge_documents k on k.document_id = d.id
    where d.workspace_id = ${workspaceId} and d.scriba_memory_owner is null
      and (
      (d.kind = 'page' and d.deleted_at is null and (
        k.document_id is null or k.engine_version <> ${KNOWLEDGE_ENGINE_VERSION}
        or k.source_updated_at < date_trunc('milliseconds', d.updated_at)
        or (${model}::text is not null and k.embedding_model is distinct from ${model}::text)))
      or (k.document_id is not null and (d.deleted_at is not null or d.kind <> 'page')))
    order by d.updated_at desc`);
  const ids = stale.rows.map(row => row.id);
  const deadline = Date.now() + (options.deadlineMs ?? 60_000);
  let indexed = 0;
  for (const id of ids.slice(0, options.maxDocuments ?? ids.length)) {
    if (Date.now() > deadline) break;
    try { await indexDocument(id, model); indexed += 1; }
    catch (error) {
      console.error(JSON.stringify({ event: 'knowledge_index_failed', documentId: id, message: error instanceof Error ? error.message : 'unknown' }));
      break;
    }
  }
  return { indexed, pending: ids.length - indexed };
}
