import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { documents, getDb, scribaExchangeEvents as events, scribaExchanges as threads, user, type Database } from '@amate/db';
import { beforeCursor, cursorTime, type TimelineRow } from './notification-cursor';
import { AppError } from './errors';
import type { InboxEntry, NotificationState } from './notification-types';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** An incoming MLS request belongs to its human recipient and to the devices included in its envelope. */
function receivedRequest(userId: string, sessionKey: string) {
  return and(eq(threads.recipientId, userId), eq(threads.kind, 'request'), eq(events.action, 'request'),
    sql`(${threads.documentId} is null or exists (select 1 from documents d where d.id = ${threads.documentId}
      and d.workspace_id = ${threads.workspaceId} and d.deleted_at is null and d.scriba_memory_owner is null))`,
    // Both peers are current workspace members by the thread's cascading composite foreign keys.
    sql`exists (select 1 from scriba_devices d where d.workspace_id = ${threads.workspaceId}
      and d.user_id = ${userId} and d.session_key = ${sessionKey} and d.revoked_at is null
      and jsonb_exists(${events.envelope} -> 'packages', d.id))
      and not exists (select 1 from scriba_devices d where d.workspace_id = ${threads.workspaceId}
      and d.user_id = ${userId} and d.session_key = ${sessionKey} and d.revoked_at is not null)`);
}
function readState(state: NotificationState) {
  if (state === 'unread') return isNull(events.readAt);
  if (state === 'read') return isNotNull(events.readAt);
}
export async function requestRows(userId: string, sessionKey: string, state: NotificationState, limit: number, cursor?: string): Promise<TimelineRow<InboxEntry>[]> {
  // Opposite signs keep the two source sequences distinct even at the same database microsecond.
  const serial = sql`(-${events.sequence})`;
  const rows = await getDb().select({ id: events.id, createdAt: events.createdAt, time: cursorTime(events.createdAt),
    sequence: events.sequence, readAt: events.readAt, exchangeId: threads.id, documentId: threads.documentId,
    workspaceId: threads.workspaceId, title: documents.title, name: user.name })
    .from(events).innerJoin(threads, eq(threads.id, events.exchangeId)).innerJoin(user, eq(user.id, events.senderId))
    .leftJoin(documents, eq(documents.id, threads.documentId))
    .where(and(receivedRequest(userId, sessionKey), readState(state), beforeCursor(cursor, events.createdAt, serial)))
    .orderBy(desc(events.createdAt), desc(serial)).limit(limit + 1);
  return rows.map(row => ({ time: row.time, sequence: -BigInt(row.sequence), entry: {
    id: 'request:' + row.id, kind: 'member_request', documentId: row.documentId, workspaceId: row.workspaceId, title: row.title ?? '',
    exchangeId: row.exchangeId, commentId: null, taskId: null, taskTitle: null, taskStatus: null, message: null, originKnown: true,
    author: { name: row.name, kind: 'human' }, recipient: { name: '', kind: 'human' },
    createdAt: row.createdAt.toISOString(), readAt: row.readAt?.toISOString() ?? null,
  } }));
}
export async function hasUnreadRequest(userId: string, sessionKey: string) {
  const rows = await getDb().select({ id: events.id }).from(events).innerJoin(threads, eq(threads.id, events.exchangeId))
    .where(and(receivedRequest(userId, sessionKey), isNull(events.readAt))).limit(1);
  return rows.length > 0;
}
export async function markRequests(tx: Tx, userId: string, sessionKey: string, readAt: Date | null, state: NotificationState, id?: string) {
  const ids = tx.select({ id: events.id }).from(events).innerJoin(threads, eq(threads.id, events.exchangeId))
    .where(and(receivedRequest(userId, sessionKey), readState(state), id ? eq(events.id, id) : readAt ? isNull(events.readAt) : isNotNull(events.readAt)));
  const update = tx.update(events).set({ readAt }).where(inArray(events.id, ids));
  if (id) {
    if (!(await update.returning({ id: events.id })).length) throw new AppError('not_found', 'No se encontró la notificación.', 404);
  } else await update;
}
