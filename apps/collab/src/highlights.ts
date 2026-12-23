import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { documents, documentHighlights as marks, getDb, highlightOperations as operations, resolveBlockEditorActor, type HighlightAuthor, type HighlightReceipt } from '@amate/db';
import { highlightMutation, readDocument } from '@amate/editor';
import type * as Y from 'yjs';
import { authorize, ServiceError, type Identity } from './auth';
import { coverageKey, highlightRepair, selectHighlights } from './highlight-anchors';
import type { AppTransaction } from './persistence';

const conflict = () => new ServiceError('conflict', 'El texto o el subrayado cambió. Vuelve a leerlo.', 409);
const active = (id: string) => and(eq(marks.documentId, id), isNull(marks.deletedAt));
const increment = sql`${documents.annotationsRevision} + 1`;

// Called inside persistUpdate. Even if other actions compact the update log,
// every live range and its quote describe exactly the committed document.
export async function repairHighlights(tx: AppTransaction, id: string, before: Y.Doc, next: Y.Doc) {
  const rows = await tx.select({ id: marks.id, segments: marks.segments }).from(marks).where(active(id));
  if (!rows.length) return false;
  const repair = highlightRepair(before, next);
  let changed = false;
  for (const row of rows) {
    const segments = row.segments.flatMap(repair);
    if (isDeepStrictEqual(row.segments, segments)) continue;
    changed = true;
    await tx.update(marks).set({ segments, annotationRevision: sql`${marks.annotationRevision} + 1`, updatedAt: new Date() })
      .where(eq(marks.id, row.id));
  }
  return changed;
}

// The caller holds the Hocuspocus document mutex until after the invalidation.
export async function mutateHighlight(identity: Identity, document: Y.Doc, raw: unknown) {
  const input = highlightMutation.parse(raw);
  const { documentId, workspaceId } = identity;
  const { operationId } = input;
  const fingerprint = createHash('sha256').update(JSON.stringify([documentId, input])).digest('hex');
  return getDb().transaction(async tx => {
    if (identity.agentClientId) await authorize(identity, false, tx, true);
    await authorize(identity, true, tx, true);
    const actor = await resolveBlockEditorActor(tx, identity, workspaceId);
    if (!actor || identity.scribaApproval || identity.applicationService || identity.companionWriter)
      throw new ServiceError('forbidden', 'No puedes subrayar aquí.', 403);
    const author: HighlightAuthor = identity.companionHighlight && !actor.clientId
      ? { ...actor, key: 'companion:' + actor.userId, source: 'companion', kind: 'agent', name: identity.name, image: null }
      : { ...actor, source: actor.clientId ? 'oauth' : 'member' };
    const [prior] = await tx.select().from(operations).where(and(eq(operations.actorKey, author.key), eq(operations.operationId, operationId)));
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw conflict();
      return prior.receipt;
    }
    const contentRevision = readDocument(document).revision;
    if (input.action !== 'delete' && (input.selector || input.expectedContentRevision) && input.expectedContentRevision !== contentRevision)
      throw conflict();
    const scope = and(active(documentId), eq(marks.workspaceId, workspaceId));
    let target: typeof marks.$inferSelect | undefined;
    if (input.action !== 'create') {
      [target] = await tx.select().from(marks).where(and(scope, eq(marks.id, input.highlightId)));
      if (!target) throw new ServiceError('not_found', 'No se encontró el subrayado.', 404);
      if (target.author.key !== author.key || target.author.userId !== identity.userId || target.author.clientId !== author.clientId)
        throw new ServiceError('forbidden', 'Solo puedes cambiar tus propios subrayados.', 403);
      if (target.annotationRevision !== input.expectedAnnotationRevision) throw conflict();
      if (input.action === 'update' && !input.selector && !input.color) throw new ServiceError('invalid_input', 'Falta el color o la selección.');
    }

    // Serialize by live page, including two tabs with different operation IDs.
    // The same words elsewhere and identical selections by other actors are independent.
    let segments = input.action !== 'delete' && input.selector ? selectHighlights(document, input.selector) : undefined;
    if (segments) {
      const key = coverageKey(document);
      const selected = key(segments);
      const own = await tx.select().from(marks).where(and(scope, eq(sql`${marks.author}->>'key'`, author.key)));
      const match = own.find(row => key(row.segments) === selected);
      if (match) {
        if (target && match.id !== target.id) throw conflict();
        target = match;
        segments = undefined;
      }
    }

    // Retire all explicitly selected copies atomically. A stale revision
    // or another actor's ID rolls back the entire action.
    if (input.action !== 'create' && input.duplicates?.length) {
      for (const copy of input.duplicates) {
        if (copy.highlightId === input.highlightId) throw conflict();
        const [removed] = await tx.update(marks).set({ deletedAt: new Date(), updatedAt: new Date(),
          annotationRevision: sql`${marks.annotationRevision} + 1` })
          .where(and(scope, eq(marks.id, copy.highlightId), eq(marks.annotationRevision, copy.expectedAnnotationRevision),
            eq(sql`${marks.author}->>'key'`, author.key))).returning({ id: marks.id });
        if (!removed) throw conflict();
      }
    }
    const highlightId = target?.id ?? randomUUID();
    let annotationRevision = target?.annotationRevision ?? 1;
    let effect: HighlightReceipt['effect'] = 'unchanged';
    if (!target) {
      if (input.action !== 'create' || !segments) throw conflict();
      await tx.insert(marks).values({ id: highlightId, documentId, workspaceId, author, segments, color: input.color });
      effect = 'created';
    } else if (input.action === 'delete' || segments || input.action === 'update' && input.duplicates?.length || input.color && target.color.toUpperCase() !== input.color.toUpperCase()) {
      annotationRevision++;
      effect = input.action === 'delete' ? 'deleted' : 'updated';
      await tx.update(marks).set({
        annotationRevision, updatedAt: new Date(),
        ...(input.action === 'delete' ? { deletedAt: new Date() } : { color: input.color, segments }),
      }).where(eq(marks.id, highlightId));
    }
    const stamp = { annotationsRevision: documents.annotationsRevision };
    const page = and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId));
    const [saved] = effect === 'unchanged'
      ? await tx.select(stamp).from(documents).where(page)
      : await tx.update(documents).set({ annotationsRevision: increment }).where(page).returning(stamp);
    const receipt = { documentId, highlightId, operationId, effect, annotationRevision, contentRevision, annotationsRevision: saved.annotationsRevision };
    const [inserted] = await tx.insert(operations).values({ operationId, actorKey: author.key, documentId, fingerprint, receipt })
      .onConflictDoNothing().returning({ id: operations.operationId });
    if (!inserted) throw conflict();
    return receipt;
  });
}
