import { createHash, randomUUID } from 'node:crypto';
import {
  getDb, documentSnapshots, documentUpdates, documents, operations,
  resolveDocumentRole, containingSkill, textFormat, materializeSkill, packageTree, packageRevision, tryWorkspaceLock, type FileFormat,
  lockWorkspaceMedia, PRUNABLE_SNAPSHOT_REASONS, pruneDocumentSnapshots, recordBlockEdits, resolveBlockEditorActor,
} from '@amate/db';
import {
  decodeSkillText, inspectSkill, jsonDocument, SKILL_CODEC_VERSION, skillFileContent, createDocument, DOCUMENT_FIELD, VOICE_NOTE_LANGUAGE, editDocument, getDocumentBlocks, readDatabaseSource, readDocument, validateDocument,
  type AppReceipt, type DatabaseReceipt, type DocumentBlock, type DocumentView,
} from '@amate/editor';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { repairHighlights } from './highlights';
import { authorize, ServiceError, type Identity } from './auth';

export type AppTransaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

export interface Operation {
  id: string; kind: string; fingerprint: string; result: DocumentView | DatabaseReceipt | AppReceipt;
}

export function operationFingerprint(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export async function replayOperation(identity: Identity, id: string, kind: string, fingerprint: string): Promise<Operation['result'] | undefined> {
  const [previous] = await getDb().select().from(operations).where(eq(operations.id, id));
  if (!previous) return undefined;
  if (previous.userId !== identity.userId || previous.documentId !== identity.documentId || previous.kind !== kind || previous.fingerprint !== fingerprint) {
    throw new ServiceError('conflict', 'El identificador de operación ya fue utilizado con otros datos.', 409);
  }
  return JSON.parse(previous.result) as Operation['result'];
}

export async function loadDocument(id: string, { refreshMemoryGuide = false } = {}): Promise<Y.Doc> {
  const [snapshot] = await getDb().select().from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, id)).orderBy(desc(documentSnapshots.createdAt), desc(documentSnapshots.id)).limit(1);
  const updates = await getDb().select().from(documentUpdates)
    .where(eq(documentUpdates.documentId, id)).orderBy(asc(documentUpdates.id));
  const document = snapshot || updates.length ? new Y.Doc() : createDocument('');
  if (snapshot) Y.applyUpdate(document, snapshot.state);
  for (const row of updates) Y.applyUpdate(document, row.update);
  validateDocument(document);
  const legacyGuide = refreshMemoryGuide && snapshot?.markdown.match(/\bScriba (lee «Mis recuerdos»|reads “My notes”)/u);
  if (legacyGuide) {
    // Only the collaboration owner refreshes this read-only system page, under its document mutex.
    await getDb().transaction(async tx => {
      const [guide] = await tx.select({ id: documents.id }).from(documents).where(and(
        eq(documents.id, id), eq(documents.scribaMemoryEntry, 'guide'), isNull(documents.deletedAt),
      )).for('update');
      if (!guide) return;
      const [latest] = await tx.select({ state: documentSnapshots.state }).from(documentSnapshots)
        .where(eq(documentSnapshots.documentId, id)).orderBy(desc(documentSnapshots.createdAt), desc(documentSnapshots.id)).limit(1);
      Y.applyUpdate(document, latest.state);
      const previous = readDocument(document);
      if (!previous.markdown.includes(legacyGuide[0])) return;
      const name = legacyGuide[1] === 'lee «Mis recuerdos»' ? 'Ambar' : 'Amber';
      editDocument(document, previous.revision, previous.markdown.replaceAll('Scriba', name));
      const { markdown, revision } = readDocument(document);
      await tx.insert(documentSnapshots).values({ id: randomUUID(), documentId: id, revision, markdown,
        state: Buffer.from(Y.encodeStateAsUpdate(document)), reason: 'automatic' });
      await tx.update(documents).set({ searchText: markdown, updatedAt: new Date() }).where(eq(documents.id, id));
    });
  }
  return document;
}

export function cloneDocument(document: Y.Doc): Y.Doc {
  const clone = new Y.Doc();
  Y.applyUpdate(clone, Y.encodeStateAsUpdate(document));
  return clone;
}

function reconcileBlockIdentities(before: DocumentBlock[], after: DocumentBlock[], offlineDocument?: Y.Doc): boolean {
  const beforeByElement = new Map(before.map(block => [block.crdtId, block]));
  const reassignments = after.filter(block => {
    const previous = beforeByElement.get(block.crdtId);
    return previous && previous.hash === block.hash && previous.id !== block.id;
  });
  if (!reassignments.length) return false;

  const beforeById = new Map(before.map(block => [block.id, block]));
  const afterById = new Map(after.map(block => [block.id, block]));
  const afterElements = new Set(after.map(block => block.crdtId));
  const repairs = new Map<number, string>();
  for (const block of reassignments) {
    const previous = beforeByElement.get(block.crdtId)!;
    // On a join the binding can reuse the left Y element for the surviving right
    // block. Undo can move that same logical block onto a newly inserted element.
    const source = beforeById.get(block.id);
    const target = afterById.get(previous.id);
    // An offline split followed by a join can reach the server as one update:
    // neither intermediate block survives. Keep the durable ID for its unchanged
    // content when neither logical ID is claimed by another block.
    if (source || target) {
      const sourceRemoved = !source || (source.hash === block.hash && !afterElements.has(source.crdtId));
      const targetInserted = !target || (target.hash === previous.hash && !beforeByElement.has(target.crdtId));
      if (sourceRemoved && targetInserted) continue;
    } else if (offlineDocument) {
      repairs.set(block.index, previous.id);
      continue;
    }
    throw new ServiceError('invalid_update', 'No se puede cambiar la identidad de un bloque sin editar su contenido.', 400);
  }
  if (!offlineDocument || !repairs.size) return false;
  const fragment = offlineDocument.getXmlFragment(DOCUMENT_FIELD);
  offlineDocument.transact(() => {
    for (const [index, id] of repairs) (fragment.get(index) as Y.XmlElement).setAttribute('blockId', id);
  });
  return true;
}

// Both managed image URLs and voice blocks round-trip through canonical Markdown.
function mayContainMedia(markdown: string) {
  return markdown.includes('/images/') || markdown.includes(VOICE_NOTE_LANGUAGE);
}

export type SkillGuard = { folderId: string; path: string; packageRevision: string };
export async function fileContext(identity: Identity) {
  const db = getDb();
  const [row] = await db.select({ format: documents.skillFormat, title: documents.title, parent: documents.parentId }).from(documents)
    .where(and(eq(documents.id, identity.documentId), eq(documents.workspaceId, identity.workspaceId)));
  if (!row) throw new ServiceError('not_found', 'No se encontró el archivo.', 404);
  return { ...row, format: row.format ?? (await containingSkill(db, identity.workspaceId, row.parent) ? textFormat(row.title) : null) };
}

async function checkPackage(tx: AppTransaction, identity: Identity, guard: SkillGuard) {
  // A trash operation can hold the tree lock while it requests a collab snapshot.
  if (!await tryWorkspaceLock(tx, identity.workspaceId)) throw new ServiceError('conflict', 'La carpeta cambió. Vuelve a leerla.', 409);
  const role = await resolveDocumentRole(tx, { workspaceId: identity.workspaceId, documentId: guard.folderId, userId: identity.userId }, true);
  if (role !== 'admin' && role !== 'editor') throw new ServiceError('forbidden', 'No tienes acceso de edición a la carpeta.', 403);
  let rows = await packageTree(tx, identity.workspaceId, guard.folderId);
  if (!rows.length || rows[0]!.enabled === null || !rows.some(n => n.id === identity.documentId && n.path === guard.path))
    throw new ServiceError('conflict', 'El archivo cambió de carpeta.', 409);
  await tx.select({ id: documents.id }).from(documents).where(inArray(documents.id, rows.map(n => n.id))).orderBy(documents.id).for('update');
  rows = await packageTree(tx, identity.workspaceId, guard.folderId);
  if (packageRevision(rows) !== guard.packageRevision) throw new ServiceError('conflict', 'Cambió la revisión del paquete.', 409);
}

type FileText = { format: FileFormat; title: string; bytes?: Buffer };
async function materialize(tx: AppTransaction, documentId: string, revision: string, doc: Y.Doc, { format, title, bytes }: FileText) {
  const json = jsonDocument(doc), raw = skillFileContent(json, format);
  await materializeSkill(tx, documentId, revision, SKILL_CODEC_VERSION, raw, inspectSkill(json, format === 'markdown'),
    format === 'binary' ? { binaryHash: raw, bytes }
      : { canonicalize: original => skillFileContent(decodeSkillText(original.toString('utf8'), format, title), format) });
}

/** Rebuild a missing or outdated projection from the live document. The caller holds its mutex. Content does not change. */
export async function rebuildProjection(identity: Identity, document: Y.Doc, revision: string) {
  await getDb().transaction(async tx => {
    const [page] = await tx.select({ format: documents.skillFormat, title: documents.title, revision: documents.contentRevision })
      .from(documents).where(and(eq(documents.id, identity.documentId), eq(documents.workspaceId, identity.workspaceId), isNull(documents.deletedAt))).for('update');
    if (!page?.format || (page.revision && page.revision !== revision)) return;
    await materialize(tx, identity.documentId, revision, document, { format: page.format, title: page.title });
    if (!page.revision) await tx.update(documents).set({ contentRevision: revision }).where(eq(documents.id, identity.documentId));
  });
}

/** Insert the update BEFORE applying it to the live document or broadcasting it. */
export async function persistUpdate(identity: Identity, update: Uint8Array, next: Y.Doc, operation?: Operation, previous?: Y.Doc,
  { saveResource, reconcileOfflineIds, file, transaction }: { transaction?: AppTransaction; file?: { adoption?: { title: string; registeredFolder?: string }; format?: FileFormat; bytes?: Buffer; guard?: SkillGuard }; saveResource?: (tx: AppTransaction) => Promise<void>; reconcileOfflineIds?: boolean } = {},
): Promise<Uint8Array> {
  validateDocument(next);
  // Runtime callers supply the live, mutex-protected document. The fallback also
  // supports recovery tools that only have a durable update and its next state.
  const before = previous ?? await loadDocument(identity.documentId);
  try {
    const beforeBlocks = getDocumentBlocks(before);
    let afterBlocks = getDocumentBlocks(next);
    let durableUpdate = update;
    if (reconcileBlockIdentities(beforeBlocks, afterBlocks, reconcileOfflineIds ? next : undefined)) {
      afterBlocks = getDocumentBlocks(next);
      durableUpdate = Y.encodeStateAsUpdate(next, Y.encodeStateVector(before));
    }
    const view = readDocument(next);
    const save = async (transaction: AppTransaction) => {
      if (file?.guard) await checkPackage(transaction, identity, file.guard);
      if (mayContainMedia(view.markdown)) await lockWorkspaceMedia(transaction, identity.workspaceId);
      await authorize(identity, true, transaction, true);
      const [page] = await transaction.select({ format: documents.skillFormat, title: documents.title, parent: documents.parentId }).from(documents).where(eq(documents.id, identity.documentId));
      if (file?.adoption && (page!.title !== file.adoption.title || file.adoption.registeredFolder &&
        await containingSkill(transaction,identity.workspaceId,page!.parent) !== file.adoption.registeredFolder))
        throw new ServiceError('conflict','Cambió el destino del archivo.',409);
      const format = file?.format ?? page!.format ?? (await containingSkill(transaction,identity.workspaceId,page!.parent) ? 'markdown' : null);
      if (format) {
        if (format !== page!.format) await transaction.update(documents).set({ skillFormat: format }).where(eq(documents.id, identity.documentId));
        await materialize(transaction, identity.documentId, view.revision, next, { format, title: page!.title, bytes: file?.bytes });
      }
      const actor = await resolveBlockEditorActor(transaction, identity, identity.workspaceId);
      if (!actor) throw new ServiceError('forbidden', 'La autorización del editor ya no es válida.', 403);
      const [saved] = await transaction.insert(documentUpdates).values({ documentId: identity.documentId, update: Buffer.from(durableUpdate) }).returning({ id: documentUpdates.id });
      await recordBlockEdits(transaction, { documentId: identity.documentId, actor, before: beforeBlocks, after: afterBlocks, sequence: saved.id });
      const repaired = await repairHighlights(transaction, identity.documentId, before, next);
      await transaction.update(documents).set({ ...(repaired && { annotationsRevision: sql`${documents.annotationsRevision} + 1` }), searchText: view.markdown, contentRevision: view.revision, updatedAt: new Date() })
        .where(eq(documents.id, identity.documentId));
      await saveResource?.(transaction);
      if (operation) {
        await transaction.insert(operations).values({
          id: operation.id, userId: identity.userId, documentId: identity.documentId,
          kind: operation.kind, fingerprint: operation.fingerprint, result: JSON.stringify(operation.result),
        });
      }
    };
    if (transaction) await save(transaction); else await getDb().transaction(save);
    return durableUpdate;
  } finally { if (!previous) before.destroy(); }
}

/**
 * Full Yjs snapshots make compaction safe; old version snapshots remain
 * independently restorable until the retention policy thins out automatic ones.
 */
export async function snapshotDocument(documentId: string, document: Y.Doc, reason: string, identity?: Identity): Promise<{ id: string; revision: string } | null> {
  const view = readDocument(document);
  const id = randomUUID();
  let savedId: string = id;
  let deleted = false;
  await getDb().transaction(async transaction => {
    if (mayContainMedia(view.markdown)) {
      const [page] = await transaction.select({ workspaceId: documents.workspaceId }).from(documents).where(eq(documents.id, documentId));
      if (page) await lockWorkspaceMedia(transaction, page.workspaceId);
    }
    if (identity) await authorize(identity, true, transaction, true);
    // A final disconnect can arrive after a page purge or a workspace deletion.
    const [source] = await transaction.select({ id: documents.id }).from(documents).where(and(eq(documents.id, documentId), isNull(documents.purgedAt))).for('share');
    if (!source) { deleted = true; return; }
    const [latest] = await transaction.select({ id: documentSnapshots.id, revision: documentSnapshots.revision, reason: documentSnapshots.reason })
      .from(documentSnapshots).where(eq(documentSnapshots.documentId, documentId))
      .orderBy(desc(documentSnapshots.createdAt), desc(documentSnapshots.id)).limit(1);
    if (latest?.revision === view.revision) {
      savedId = latest.id;
      // A protective version (before-delete, manual, …) that reuses an automatic
      // snapshot takes over its reason so retention never removes it later.
      if (PRUNABLE_SNAPSHOT_REASONS.includes(latest.reason) && !PRUNABLE_SNAPSHOT_REASONS.includes(reason)) {
        await transaction.update(documentSnapshots).set({ reason }).where(eq(documentSnapshots.id, latest.id));
      }
      return;
    }
    await transaction.insert(documentSnapshots).values({
      id, documentId, state: Buffer.from(Y.encodeStateAsUpdate(document)),
      revision: view.revision, markdown: view.markdown,
      createdBy: identity?.userId, reason,
    });
    // The per-document mutex excludes every writer while this transaction compacts the log.
    await transaction.delete(documentUpdates).where(eq(documentUpdates.documentId, documentId));
    await pruneDocumentSnapshots(transaction, documentId);
  });
  return deleted ? null : { id: savedId, revision: view.revision };
}

export async function readSnapshot(documentId: string, snapshotId: string) {
  const [snapshot] = await getDb().select({ state: documentSnapshots.state }).from(documentSnapshots)
    .where(and(eq(documentSnapshots.id, snapshotId), eq(documentSnapshots.documentId, documentId)));
  if (!snapshot) throw new ServiceError('not_found', 'La versión no existe.', 404);
  const doc = new Y.Doc();
  try { Y.applyUpdate(doc, snapshot.state); validateDocument(doc); return jsonDocument(doc); }
  finally { doc.destroy(); }
}

export async function databaseAtSnapshot(documentId: string, snapshotId: string, blockId: string) {
  const [row] = await getDb().select({ state: documentSnapshots.state }).from(documentSnapshots)
    .where(and(eq(documentSnapshots.id, snapshotId), eq(documentSnapshots.documentId, documentId)));
  if (!row) throw new ServiceError('not_found', 'La versión no existe.', 404);
  const doc = new Y.Doc();
  try { Y.applyUpdate(doc, row.state); return readDatabaseSource(doc, blockId).database; }
  finally { doc.destroy(); }
}
