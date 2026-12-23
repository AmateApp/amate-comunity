import { and, desc, eq, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { documents, getDb, readableDocument, scribaDevices as devices, scribaExchanges as threads, scribaExchangeEvents as events, user } from '@amate/db';
import { access, documentAccess, type Actor } from '../../service';
import { missing } from './directory';
import type { Delivery, Thread } from './protocol';

export type Row = typeof threads.$inferSelect;
export const peerOf = (t: Row, userId: string) => t.authorId === userId ? t.recipientId : t.authorId;
export function visible(w: string, userId: string) {
  // Membership grants basic viewing. Proposals include raw Markdown and require a stronger role for both peers.
  const reader = (person: typeof threads.authorId | typeof threads.recipientId) => readableDocument(sql`${person}`, sql`${threads.documentId}`, sql`${threads.workspaceId}`, 'reader');
  return and(eq(threads.workspaceId, w), or(eq(threads.authorId, userId), eq(threads.recipientId, userId)),
    or(ne(threads.kind, 'proposal'), and(reader(threads.authorId), reader(threads.recipientId))),
    or(isNull(threads.documentId), sql`exists (select 1 from ${documents} d where d.id = ${threads.documentId} and d.workspace_id = ${w} and d.deleted_at is null and d.scriba_memory_owner is null)`));
}
export async function threadFor(actor: Actor, w: string, id: string) {
  await access(actor, w);
  const [row] = await getDb().select().from(threads).where(and(visible(w, actor.userId), eq(threads.id, id)));
  if (!row) throw missing();
  if (row.documentId) {
    const role = row.kind === 'proposal' ? 'reader' : 'viewer';
    await documentAccess({ ...actor, allowedWorkspaceIds: [w] }, row.documentId, role);
    await documentAccess({ userId: peerOf(row, actor.userId), allowedWorkspaceIds: [w] }, row.documentId, role);
  }
  return row;
}
export function deliveryFrom(t: Row, e: typeof events.$inferSelect): Delivery {
  const { proposalId, ...envelope } = e.envelope;
  return { header: { workspaceId: t.workspaceId, exchangeId: t.id, id: e.id, senderId: e.senderId, peerId: peerOf(t, e.senderId),
    documentId: t.documentId, kind: t.kind, action: e.action, version: e.version, proposalId }, commitment: e.commitment, envelope };
}
// A linked browser can only alert on an MLS delivery that includes one of its key packages.
const deliveredTo = (envelope: SQL, deviceId?: string) => deviceId ? sql`jsonb_exists(${envelope} -> 'packages', ${deviceId})` : sql`true`;
export async function summary(actor: Actor, w: string, deviceId?: string) {
  await access(actor, w);
  const db = getDb(), allowed = visible(w, actor.userId);
  const unread = and(ne(events.senderId, actor.userId), isNull(events.readAt), deliveredTo(sql`${events.envelope}`, deviceId));
  const [s] = await db.select({
    pendingReviewId: sql<string | null>`(array_agg(${threads.id} order by ${events.sequence} desc) filter (where
      ${threads.recipientId} = ${actor.userId} and ${threads.kind} = 'proposal' and ${threads.state} = 'open'
      and ${events.id} = ${threads.proposalId} and ${deliveredTo(sql`${events.envelope}`, deviceId)}))[1]`,
    unread: sql<number>`count(*) filter (where ${unread})::int`,
    incoming: sql<number>`coalesce(max(${events.sequence}) filter (where ${unread}), 0)`.mapWith(Number),
    last: sql<number>`coalesce(max(${events.sequence}), 0)`.mapWith(Number),
  }).from(threads).innerJoin(events, eq(events.exchangeId, threads.id)).where(allowed);
  const [last] = s.incoming ? await db.select({ name: user.name }).from(events)
    .innerJoin(threads, eq(events.exchangeId, threads.id)).innerJoin(user, eq(user.id, events.senderId))
    .where(and(allowed, eq(events.sequence, s.incoming), isNull(events.readAt))) : [];
  return { ...s, from: last?.name };
}
export async function inbox(actor: Actor, w: string, cursor?: string, deviceId?: string, threadId?: string) {
  await access(actor, w);
  const db = getDb();
  let before: SQL | undefined;
  if (cursor) {
    const [anchor] = await db.select({ stamp: sql<string>`${threads.updatedAt}::text` }).from(threads).where(and(visible(w, actor.userId), eq(threads.id, cursor)));
    if (!anchor) throw missing();
    before = sql`(${threads.updatedAt}, ${threads.id}) < (${anchor.stamp}::timestamptz, ${cursor})`;
  }
  const rows = await db.select({ id: threads.id, authorId: threads.authorId, recipientId: threads.recipientId, documentId: threads.documentId,
    conversationId: threads.conversationId, kind: threads.kind, state: threads.state, version: threads.version, proposalId: threads.proposalId,
    updatedAt: threads.updatedAt, peer: { id: user.id, name: user.name },
    unread: sql<number>`(select count(*)::int from ${events} e where e.exchange_id = ${threads.id} and e.sender_id <> ${actor.userId} and e.read_at is null and ${deliveredTo(sql`e.envelope`, deviceId)})`,
  }).from(threads).innerJoin(user, sql`${user.id} = case when ${threads.authorId} = ${actor.userId} then ${threads.recipientId} else ${threads.authorId} end`)
    .where(and(visible(w, actor.userId), before, threadId ? eq(threads.id, threadId) : undefined)).orderBy(desc(threads.updatedAt), desc(threads.id)).limit(26);
  const items: Thread[] = rows.slice(0, 25).map(r => ({ ...r, conversationId: r.authorId === actor.userId ? r.conversationId : r.id, updatedAt: r.updatedAt.toISOString() }));
  return { items, next: rows.length > 25 ? items.at(-1)!.id : null, ...await summary(actor, w, deviceId) };
}
export async function history(actor: Actor, w: string, id: string, before?: number, deviceId?: string) {
  const t = await threadFor(actor, w, id);
  const rows = await getDb().select().from(events).where(and(eq(events.exchangeId, id), before ? lt(events.version, before) : undefined))
    .orderBy(desc(events.version)).limit(21);
  const page = rows.slice(0, 20).reverse(), entries = page.map(e => deliveryFrom(t, e));
  const directory = await getDb().select({ id: devices.id, userId: devices.userId, signatureKey: devices.signatureKey }).from(devices)
    .where(and(eq(devices.workspaceId, w), inArray(devices.userId, [t.authorId, t.recipientId])));
  return { events: entries, devices: directory, next: rows.length > 20 ? entries[0].header.version : null,
    unread: page.filter(e => !e.readAt && e.senderId !== actor.userId && (!deviceId || Object.hasOwn(e.envelope.packages, deviceId))).map(e => e.id) };
}
export async function acknowledge(actor: Actor, w: string, id: string, ids: string[], deviceId?: string) {
  await threadFor(actor, w, id);
  await getDb().update(events).set({ readAt: new Date() }).where(and(eq(events.exchangeId, id), inArray(events.id, ids), ne(events.senderId, actor.userId), isNull(events.readAt), deliveredTo(sql`${events.envelope}`, deviceId)));
  return summary(actor, w, deviceId);
}
