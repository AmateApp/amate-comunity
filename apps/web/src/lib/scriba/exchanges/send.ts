import { and, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { getDb, scribaDevices as devices, scribaKeyPackages as packets, scribaExchanges as threads, scribaExchangeEvents as events } from '@amate/db';
import { AppError, conflict } from '../../errors';
import { access, documentAccess, workspaceLock, type Actor } from '../../service';
import { seal } from '../preferences';
import { authentic, changeCommitment, submission, type Header } from './protocol';
import { deliveryFrom, peerOf, type Row } from './inbox';
import { missing } from './directory';
import { validateRouting } from './mls';
import { publish, workScope } from './publish';

function nextState(t: Row | undefined, h: Header): Row['state'] {
  if (!t) {
    if (h.version !== 1 || h.proposalId || h.kind !== h.action || (h.kind === 'proposal' && !h.documentId)) throw missing();
    return 'open';
  }
  if (peerOf(t, h.senderId) !== h.peerId || (t.authorId !== h.senderId && t.recipientId !== h.senderId) ||
    t.workspaceId !== h.workspaceId || t.kind !== h.kind || t.documentId !== h.documentId) throw missing();
  if (h.version !== t.version + 1 || h.proposalId !== t.proposalId) conflict('Llegó una respuesta más reciente. Vuelve a abrir el intercambio.');
  if (h.action === 'reply') return t.state;
  if (h.action === 'fulfill' && t.kind === 'request' && h.senderId === t.recipientId && h.documentId && ['open', 'accepted', 'conflict'].includes(t.state)) return 'applying';
  if (h.action === 'proposal' && t.kind === 'proposal' && h.senderId === t.authorId && ['changes', 'rejected', 'conflict'].includes(t.state)) return 'open';
  if (h.senderId === t.recipientId && t.state === 'open' && t.kind !== 'message') {
    if (h.action === 'accept') return t.kind === 'proposal' ? 'applying' : 'accepted';
    if (h.action === 'reject') return 'rejected';
    if (h.action === 'changes' && t.kind === 'proposal') return 'changes';
  }
  throw new AppError('decision', 'Esta decisión ya no está disponible.', 409);
}
export async function sendExchange(actor: Actor, workspace: string, raw: unknown) {
  const { delivery: d, publication, originConversation } = submission.parse(raw), h = d.header;
  if (h.senderId !== actor.userId || h.workspaceId !== workspace || h.senderId === h.peerId || actor.agentClientId) throw missing();
  await access(actor, workspace);
  const db = getDb();
  const status = await db.transaction(async tx => {
    await workspaceLock(tx, workspace);
    await access(actor, workspace, 'viewer', tx);
    await access({ userId: h.peerId }, workspace, 'viewer', tx);
    const [sender] = await tx.select().from(devices).where(and(eq(devices.id, d.envelope.deviceId), eq(devices.workspaceId, workspace), eq(devices.userId, actor.userId), isNull(devices.revokedAt)));
    if (!sender || !await authentic(d, sender)) throw new AppError('integrity', 'No se pudo verificar el mensaje seguro.', 400);
    const [t] = await tx.select().from(threads).where(eq(threads.id, h.exchangeId)).for('update');
    if (t && (t.workspaceId !== workspace || (actor.userId !== t.authorId && actor.userId !== t.recipientId))) throw missing();
    if (h.documentId) {
      await documentAccess({ ...actor, allowedWorkspaceIds: [workspace] }, h.documentId, ['proposal', 'fulfill'].includes(h.action) ? 'editor' : h.kind === 'proposal' ? 'reader' : 'viewer', tx);
      await documentAccess({ userId: h.peerId, allowedWorkspaceIds: [workspace] }, h.documentId, h.kind === 'proposal' ? 'reader' : 'viewer', tx);
    }
    const [previous] = await tx.select().from(events).where(eq(events.id, h.id));
    if (previous) {
      if (!t || previous.exchangeId !== t.id || previous.senderId !== actor.userId || previous.commitment !== d.commitment || previous.envelope.signature !== d.envelope.signature) conflict();
      return t.state;
    }
    const state = nextState(t, h);
    if (!!d.envelope.changeCommitment !== ['proposal', 'fulfill'].includes(h.action)) throw missing();
    const apply = h.action === 'accept' && state === 'applying';
    let approvedWork: string | undefined;
    if (apply) {
      if (!t?.proposalId || !publication?.change) throw missing();
      const [draft] = await tx.select().from(events).where(and(eq(events.id, t.proposalId), eq(events.exchangeId, t.id)));
      if (!draft || draft.senderId !== t.authorId || draft.action !== 'proposal') throw missing();
      const original = deliveryFrom(t, draft);
      const [authorDevice] = await tx.select().from(devices).where(and(eq(devices.id, original.envelope.deviceId), eq(devices.workspaceId, workspace), isNull(devices.revokedAt)));
      if (!authorDevice || !await authentic(original, authorDevice) || await changeCommitment(original.header, publication) !== original.envelope.changeCommitment)
        throw new AppError('integrity', 'No se pudo verificar el cambio aprobado.', 409);
      approvedWork = await seal({ publication, operationId: crypto.randomUUID() }, workScope(t.id, t.proposalId));
    } else if (h.action === 'fulfill') {
      if (!publication?.change || await changeCommitment(h, publication) !== d.envelope.changeCommitment) throw missing();
      approvedWork = await seal({ publication, operationId: crypto.randomUUID() }, workScope(h.exchangeId, h.id));
    } else if (publication) throw missing();
    const ids = Object.values(d.envelope.packages);
    if (!ids.length) throw missing();
    const used = await tx.select({ id: packets.id, deviceId: devices.id, userId: devices.userId, data: packets.data }).from(packets).innerJoin(devices, eq(devices.id, packets.deviceId))
      .where(and(inArray(packets.id, ids), eq(devices.workspaceId, workspace), isNull(devices.revokedAt), inArray(devices.userId, [actor.userId, h.peerId]), ne(packets.data, ''), gt(packets.expiresAt, new Date())));
    if (used.length !== ids.length || used.some(row => d.envelope.packages[row.deviceId] !== row.id || row.deviceId === sender.id) || !used.some(row => row.userId === h.peerId))
      throw new AppError('key_race', 'Actualizando la entrega segura.', 409);
    if (!await validateRouting(d, used.map(r => r.data))) throw new AppError('integrity', 'No se pudo verificar el mensaje seguro.', 400);
    await tx.update(packets).set({ data: '' }).where(inArray(packets.id, ids));
    const proposalId = ['proposal', 'fulfill'].includes(h.action) ? h.id : t?.proposalId;
    if (!t) await tx.insert(threads).values({ id: h.exchangeId, workspaceId: workspace, authorId: h.senderId, recipientId: h.peerId,
      conversationId: originConversation ?? 'default', documentId: h.documentId, kind: h.kind, version: h.version, state, proposalId });
    else await tx.update(threads).set({ version: h.version, updatedAt: new Date(),
      ...(h.action !== 'reply' && { proposalId, state, approvedWork }) }).where(eq(threads.id, t.id));
    await tx.insert(events).values({ id: h.id, exchangeId: h.exchangeId, action: h.action, version: h.version, senderId: h.senderId,
      envelope: { ...d.envelope, proposalId: h.proposalId }, commitment: d.commitment });
    return state;
  });
  if (status === 'applying') await publish(h.exchangeId);
  return { id: h.exchangeId };
}
