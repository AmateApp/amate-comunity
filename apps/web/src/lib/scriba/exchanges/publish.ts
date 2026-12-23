import { and, eq } from 'drizzle-orm';
import { getDb, operations, scribaExchangeEvents as events, scribaExchanges as threads } from '@amate/db';
import { z } from 'zod';
import { AppError } from '../../errors';
import { access, documentAccess, service } from '../../service';
import { unseal } from '../preferences';
import { publication as approvedChange, changeCommitment } from './protocol';
import { deliveryFrom } from './inbox';

export const workScope = (id: string, proposal: string) => JSON.stringify(['approved-scriba-publication-v1', id, proposal]);
const approvedJob = z.strictObject({ publication: approvedChange, operationId: z.uuid() });

export async function publish(id: string) {
  const db = getDb();
  const [t] = await db.select().from(threads).where(and(eq(threads.id, id), eq(threads.state, 'applying')));
  if (!t?.proposalId || !t.documentId || !t.approvedWork) return;
  const target = t.documentId, proposal = t.proposalId;
  let state: 'applied' | 'conflict' = 'applied';
  const { publication, operationId } = await unseal(t.approvedWork, workScope(id, proposal), approvedJob);
  const writerId = t.kind === 'request' ? t.recipientId : t.authorId;
  const author = { userId: writerId, allowedWorkspaceIds: [t.workspaceId], scribaApproval: { exchangeId: id, proposalId: proposal } };
  try {
    await access(author, t.workspaceId);
    await access({ userId: t.kind === 'request' ? t.authorId : t.recipientId }, t.workspaceId);
    const [event] = await db.select().from(events).where(and(eq(events.exchangeId, id), eq(events.id, proposal)));
    if (!event || await changeCommitment(deliveryFrom(t, event).header, publication) !== event.envelope.changeCommitment || !publication.change)
      throw new AppError('integrity', 'No se pudo verificar el cambio aprobado.', 409);
    // A lost response may follow a committed write. The operation ID is generated inside the signed-off job.
    const [saved] = await db.select({ id: operations.id }).from(operations).where(and(eq(operations.id, operationId), eq(operations.userId, writerId), eq(operations.documentId, target)));
    if (!saved) {
      const { document } = await documentAccess(author, target, 'editor');
      const patch = publication.change;
      if (patch.type === 'section') {
        const current = await service.readDocument(author, target);
        const section = current.sections.find(s => s.id === patch.sectionId);
        if (section?.hash !== patch.expectedHash || section.markdown !== patch.before) throw new AppError('conflict', 'Cambió la sección.', 409);
        await service.editSection(author, { id: target, sectionId: patch.sectionId, expectedHash: patch.expectedHash, markdown: patch.markdown, operationId });
      } else {
        if (patch.before !== (patch.type === 'rename' ? document.title : document.parentId)) throw new AppError('conflict', 'Cambió el elemento.', 409);
        await service.updateDocument(author, { id: target, expectedRevision: patch.expectedRevision, operationId,
          ...(patch.type === 'rename' ? { title: patch.title } : { parentId: patch.parentId }) });
      }
    }
  } catch (error) {
    if (!(error instanceof AppError) || error.status >= 500 || error.status === 429) throw error;
    // A concurrent worker may have completed the identical mutation while this one was checking the base.
    const [saved] = await db.select({ id: operations.id }).from(operations).where(and(eq(operations.id, operationId), eq(operations.userId, writerId), eq(operations.documentId, target)));
    if (!saved) state = 'conflict';
  }
  await db.update(threads).set({ state, approvedWork: null, updatedAt: new Date() }).where(and(eq(threads.id, id), eq(threads.state, 'applying'), eq(threads.proposalId, proposal)));
}

export async function resumePublications() {
  const rows = await getDb().select({ id: threads.id }).from(threads).where(eq(threads.state, 'applying')).orderBy(threads.updatedAt).limit(12);
  for (const row of rows) await publish(row.id).catch(async () => {
    // Give other approvals a turn while the collaboration owner for this one recovers.
    await getDb().update(threads).set({ updatedAt: new Date() }).where(and(eq(threads.id, row.id), eq(threads.state, 'applying')));
  });
}
