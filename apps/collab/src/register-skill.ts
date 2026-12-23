import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Document } from '@hocuspocus/server';
import {
  getDb,
  containingSkill,
  documents,
  operations,
  packageRevision,
  packageTree,
  resolveDocumentRole,
  textFormat,
  tryWorkspaceLock,
  validPackageTree,
} from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { decodeSkillText, readDocument, reconcileDocument } from '@amate/editor';
import * as Y from 'yjs';
import { z } from 'zod';
import { authorize, type Identity, ServiceError } from './auth';
import { cloneDocument, operationFingerprint, persistUpdate, type AppTransaction } from './persistence';

const inputSchema = z.object({
  folderId: z.string().max(200),
  expectedRevision: z.number().int().nonnegative(),
  enabled: z.boolean(),
  operationId: z.uuid(),
});
type WithDocument = <T>(identity: Identity, work: (doc: Document) => Promise<T>) => Promise<T>;
type Conversion = {
  document: Document;
  next: Y.Doc;
  identity: Identity;
  format: 'markdown' | 'code';
  update: Uint8Array;
};
const changed = () => new ServiceError('conflict', 'La carpeta cambió. Vuelve a leerla.', 409);

/** Hold all affected document mutexes in ID order and commit conversions and registration together. */
export async function registerSkillFolder(
  identity: Identity,
  raw: unknown,
  withDocument: WithDocument,
  publish: (edit: Conversion) => void,
) {
  const input = inputSchema.parse(raw);
  const db = getDb(),
    ws = identity.workspaceId;
  const signature = operationFingerprint([identity.agentClientId ?? null, input]);
  const accessible = async (db: ReturnType<typeof getDb> | AppTransaction, lock = false) => {
    await authorize(identity, true, db, lock);
    const role = await resolveDocumentRole(
      db,
      { workspaceId: ws, documentId: input.folderId, userId: identity.userId },
      lock,
    );
    if (!hasRole(role, 'editor')) throw new ServiceError('forbidden', 'No puedes registrar esta carpeta.', 403);
  };
  await accessible(db);
  const tree = await packageTree(db, ws, input.folderId);
  const entry = tree.find((n) => n.path === 'SKILL.md' && n.kind === 'page' && n.format !== 'binary');
  if (!entry || entry.id !== identity.documentId || !validPackageTree(tree))
    throw new ServiceError('invalid_tree', 'La carpeta necesita SKILL.md y rutas únicas.');
  const result = { workspaceId: ws, skillId: input.folderId, documentId: entry.id };
  const conversions = tree
    .filter(
      (n) =>
        n.kind === 'page' &&
        (!n.format || (n.format !== 'binary' && n.title.includes('.') && n.format !== textFormat(n.title))),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const edits: Conversion[] = [];
  let totalBytes = 0;
  async function acquire(index: number): Promise<typeof result> {
    const file = conversions[index];
    if (file)
      return withDocument({ ...identity, documentId: file.id }, async (document) => {
        const next = cloneDocument(document);
        try {
          const before = readDocument(document),
            format = textFormat(file.title);
          totalBytes += Buffer.byteLength(before.markdown);
          if (totalBytes > 12 * 1024 * 1024)
            throw new ServiceError('file_limit', 'La carpeta supera los límites de importación.', 413);
          reconcileDocument(next, before.revision, decodeSkillText(before.markdown, format, file.title));
          edits.push({
            document,
            next,
            identity: { ...identity, documentId: file.id },
            format,
            update: Y.encodeStateAsUpdate(next, Y.encodeStateVector(document)),
          });
          return await acquire(index + 1);
        } finally {
          next.destroy();
        }
      });
    const committed = await db.transaction(async (tx) => {
      if (!(await tryWorkspaceLock(tx, ws))) throw changed();
      await accessible(tx, true);
      const [prior] = await tx.select().from(operations).where(eq(operations.id, input.operationId));
      if (prior) {
        if (
          prior.documentId !== input.folderId ||
          prior.userId !== identity.userId ||
          prior.kind !== 'register-skill' ||
          prior.fingerprint !== signature
        )
          throw changed();
        return false;
      }
      const [folder] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, input.folderId), eq(documents.workspaceId, ws), isNull(documents.deletedAt)))
        .for('update');
      if (
        !folder ||
        folder.revision !== input.expectedRevision ||
        folder.skillEnabled !== null ||
        (await containingSkill(tx, ws, folder.parentId))
      )
        throw changed();
      await tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          inArray(
            documents.id,
            tree.map((n) => n.id),
          ),
        )
        .orderBy(documents.id)
        .for('update');
      if (packageRevision(await packageTree(tx, ws, input.folderId)) !== packageRevision(tree)) throw changed();
      for (const edit of edits) {
        edit.update = await persistUpdate(edit.identity, edit.update, edit.next, undefined, edit.document, {
          transaction: tx,
          file: { format: edit.format },
        });
      }
      await tx
        .update(documents)
        .set({
          skillEnabled: input.enabled,
          skillOrigin: { kind: 'workspace' },
          revision: sql`${documents.revision}+1`,
        })
        .where(eq(documents.id, folder.id));
      await tx
        .insert(operations)
        .values({
          id: input.operationId,
          documentId: folder.id,
          userId: identity.userId,
          kind: 'register-skill',
          fingerprint: signature,
          result: JSON.stringify(result),
        });
      return true;
    });
    if (committed) for (const edit of edits) publish(edit);
    return result;
  }
  return acquire(0);
}
