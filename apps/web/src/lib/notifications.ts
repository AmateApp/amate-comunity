import { appName } from './app-name';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  agentNameSql, getDb, notifications as inbox, notificationPreferences, notificationEmails, documentComments, documentTasks, documents,
  oauthClient, oauthConsent, oauthWorkspaceGrant, readableDocument, user, type Database,
} from '@amate/db';
import type { Actor } from './service';
import { currentAgentGrant } from './document-participants';
import { AppError } from './errors';
import { beforeCursor, cursorTime, inboxCursor, timelinePage, webInboxCursor } from './notification-cursor';
import { hasUnreadRequest, markRequests, requestRows } from './notification-requests';
import { notificationStates, type InboxEntry, type InboxPage, type NotificationSummary, type NotificationPage, type NotificationPreferences, type NotificationFilter, type NotificationState } from './notification-types';

const filterInput = z.enum(['all', 'human', 'agent']).default('all');
export const notificationPageInput = z.object({
  filter: filterInput, unreadOnly: z.boolean().default(false), cursor: inboxCursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
const webFilters = { state: z.enum(notificationStates).default('all'), agentId: z.string().min(1).max(2500).optional() };
const webPageInput = notificationPageInput.extend({ ...webFilters, cursor: webInboxCursor.optional() });
const markInput = z.strictObject({ id: z.uuid().optional(), read: z.boolean(), filter: filterInput });
const webMarkInput = markInput.extend({ ...webFilters, id: z.union([z.uuid(), z.templateLiteral(['request:', z.uuid()])]).optional() });
export const notificationPreferenceInput = z.object({ emailMentions: z.boolean(), emailAgentMentions: z.boolean(), emailTaskReminders: z.boolean().optional(), locale: z.enum(['es', 'en']) }).strict();

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const missing = () => new AppError('not_found', 'No se encontró la notificación.', 404);

/** Used by list, counts, acknowledgements and delivery: never trust a stored grant. */
export function visibleNotification() {
  return and(isNull(documents.deletedAt), eq(documents.kind, 'page'), lte(inbox.createdAt, sql`now()`),
    or(
      sql`${inbox.kind} = 'mention' and exists (select 1 from document_comments c where c.id = ${inbox.commentId} and c.document_id = ${documents.id} and c.deleted_at is null
        and c.mentions @> jsonb_build_array(jsonb_build_object('key', ${inbox.recipientKey})))`,
      sql`${inbox.kind} in ('task_assigned', 'task_reminder') and exists (select 1 from task_assignees a join document_tasks t on t.id = a.task_id
        where a.task_id = ${inbox.taskId} and a.actor_key = ${inbox.recipientKey} and t.document_id = ${documents.id} and t.deleted_at is null)`,
      sql`${inbox.kind} = 'comment_reply' and exists (select 1 from document_comments c join document_comments p on p.id in (c.parent_id, c.root_id) and p.document_id = c.document_id
        where c.id = ${inbox.commentId} and c.document_id = ${documents.id} and c.deleted_at is null and p.deleted_at is null and p.actor_key = ${inbox.recipientKey})`,
      sql`${inbox.kind} = 'task_completed' and exists (select 1 from document_tasks t where t.id = ${inbox.taskId}
        and t.document_id = ${documents.id} and t.deleted_at is null and t.status = 'done' and t.creator_key = ${inbox.recipientKey})`,
    ),
    readableDocument(sql`${inbox.userId}`, sql`${documents.id}`, sql`${documents.workspaceId}`),
    or(eq(inbox.recipientKind, 'human'), currentAgentGrant(sql`${inbox.clientId}`, sql`${inbox.userId}`, sql`${documents.workspaceId}`)));
}
function owned(actor: Actor, filter: NotificationFilter = 'all') {
  return and(eq(inbox.userId, actor.userId), visibleNotification(),
    actor.agentClientId ? eq(inbox.recipientKey, `agent:${actor.agentClientId}:${actor.userId}`) : undefined,
    actor.allowedWorkspaceIds ? (actor.allowedWorkspaceIds.length ? inArray(documents.workspaceId, actor.allowedWorkspaceIds) : sql`false`) : undefined,
    filter !== 'all' ? eq(inbox.recipientKind, filter) : undefined);
}
function ownInbox(actor: Actor) {
  return owned(actor, actor.agentClientId ? 'agent' : 'human');
}
const pendingTask = sql`exists (select 1 from document_tasks t where t.id = ${inbox.taskId}
  and t.document_id = ${inbox.documentId} and t.deleted_at is null and t.status in ('todo', 'in_progress'))`;
function stateFilter(state: NotificationState) {
  if (state === 'pending') return pendingTask;
  if (state === 'unread') return isNull(inbox.readAt);
  if (state === 'read') return isNotNull(inbox.readAt);
}
async function documentRows(actor: Actor, input: z.infer<typeof notificationPageInput>, state: NotificationState, agentId?: string) {
  const originClient = alias(oauthClient, 'notification_origin_client');
  const rows = await getDb().select({ notification: inbox, title: documents.title, workspaceId: documents.workspaceId,
    taskTitle: documentTasks.title, taskStatus: documentTasks.status, time: cursorTime(inbox.createdAt),
    message: sql<string | null>`left(${documentComments.body}, 320)`,
    authorName: documentComments.name, authorKind: documentComments.actorKind, authorUserId: documentComments.userId,
    originPerson: user.name, originAgent: sql<string | null>`case when ${inbox.originClientId} is null then null else ${agentNameSql(inbox.originClientId, inbox.originUserId)} end`,
    agentName: sql<string | null>`case when ${inbox.clientId} is null then null else ${agentNameSql(inbox.clientId, inbox.userId)} end`,
  }).from(inbox).innerJoin(documents, eq(documents.id, inbox.documentId))
    .leftJoin(documentComments, eq(documentComments.id, inbox.commentId)).leftJoin(documentTasks, eq(documentTasks.id, inbox.taskId))
    .leftJoin(oauthClient, eq(oauthClient.clientId, inbox.clientId)).leftJoin(user, eq(user.id, inbox.originUserId))
    .leftJoin(originClient, eq(originClient.clientId, inbox.originClientId))
    .where(and(owned(actor, input.filter), agentId ? eq(inbox.clientId, agentId) : undefined, stateFilter(state),
      input.unreadOnly ? isNull(inbox.readAt) : undefined, beforeCursor(input.cursor, inbox.createdAt, inbox.sequence)))
    .orderBy(desc(inbox.createdAt), desc(inbox.sequence)).limit(input.limit + 1);
  return rows.map(({ notification: row, time, title, workspaceId, taskTitle, taskStatus, message, authorName, authorKind, authorUserId, originPerson, originAgent, agentName }) => {
    const origin = row.originClientId ? originAgent || 'Agente MCP' : originPerson;
    const entry = {
      id: row.id, documentId: row.documentId, workspaceId, title, kind: row.kind, commentId: row.commentId, taskId: row.taskId, taskTitle,
      author: { name: authorUserId === null && authorKind === 'human' ? 'Cuenta eliminada' : authorName ?? origin ?? appName,
        kind: authorKind ?? (row.originClientId ? 'agent' : 'human') },
      recipient: { name: row.recipientKind === 'agent' ? agentName || 'Agente MCP' : '', kind: row.recipientKind },
      message, taskStatus, originKnown: !!(authorKind || origin), createdAt: row.createdAt.toISOString(), readAt: row.readAt?.toISOString() ?? null,
    } satisfies InboxEntry;
    return { entry, time, sequence: row.sequence };
  });
}
async function summary(actor: Actor, documentId?: string) {
  const [row] = await getDb().select({
    unread: sql<number>`count(*)::int`,
    ...(documentId && { mentions: sql<number>`(count(*) filter (where ${inbox.documentId} = ${documentId} and ${inbox.kind} = 'mention'))::int` }),
  }).from(inbox).innerJoin(documents, eq(documents.id, inbox.documentId)).where(and(ownInbox(actor), isNull(inbox.readAt)));
  return row;
}
function requirePerson(actor: Actor) {
  if (actor.agentClientId || actor.allowedWorkspaceIds) throw new AppError('forbidden', 'Solo disponible desde tu cuenta.', 403);
}
async function authorizedAgents(userId: string) {
  return getDb().selectDistinct({ id: oauthClient.clientId, name: sql<string>`${agentNameSql(oauthClient.clientId, oauthConsent.userId)}`.as('name') })
    .from(oauthClient).innerJoin(oauthConsent, eq(oauthConsent.clientId, oauthClient.clientId))
    .innerJoin(oauthWorkspaceGrant, and(eq(oauthWorkspaceGrant.clientId, oauthClient.clientId), eq(oauthWorkspaceGrant.userId, oauthConsent.userId)))
    .where(and(eq(oauthConsent.userId, userId), or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
      sql`${oauthConsent.scopes} @> ARRAY['documents:read']::text[] and jsonb_array_length(${oauthWorkspaceGrant.workspaceIds}) > 0`))
    .orderBy(asc(sql`name`), asc(oauthClient.clientId));
}
async function markDocuments(tx: Tx, actor: Actor, input: z.infer<typeof markInput>, state: NotificationState, readAt: Date | null) {
  const ids = tx.select({ id: inbox.id }).from(inbox).innerJoin(documents, eq(documents.id, inbox.documentId))
    .where(and(ownInbox(actor), input.filter === 'all' ? undefined : eq(inbox.recipientKind, input.filter), stateFilter(state),
      input.id ? eq(inbox.id, input.id) : input.read ? isNull(inbox.readAt) : isNotNull(inbox.readAt)));
  const update = tx.update(inbox).set({ readAt }).where(and(inArray(inbox.id, ids), lte(inbox.createdAt, sql`now()`)));
  if (input.id) {
    if (!(await update.returning({ id: inbox.id })).length) throw missing();
  } else await update;
}
export const notificationService = {
  summary,
  // The bell counts only personal items. Sound cues also cover authorized agent inboxes.
  // Use the actual delivery time so scheduled and snoozed reminders can ring when due.
  async webSummary(actor: Actor, documentId?: string): Promise<NotificationSummary> {
    requirePerson(actor);
    const personal = eq(inbox.recipientKind, 'human');
    const latest = (where: SQL) =>
      sql<string | null>`${cursorTime(sql`max(${inbox.createdAt}) filter (where ${where})`)}`;
    const [row] = await getDb().select({
      unread: sql<number>`(count(*) filter (where ${personal}))::int`,
      ...(documentId && { mentions: sql<number>`(count(*) filter (where ${personal} and ${inbox.documentId} = ${documentId} and ${inbox.kind} = 'mention'))::int` }),
      observedAt: cursorTime(sql`now()`),
      mention: latest(sql`${inbox.kind} in ('mention', 'task_assigned')`),
      reminder: latest(sql`${inbox.kind} = 'task_reminder'`),
      message: latest(sql`${inbox.kind} = 'comment_reply' and exists (
        select 1 from document_comments c where c.id = ${inbox.commentId} and c.actor_kind = 'agent')`),
    }).from(inbox).innerJoin(documents, eq(documents.id, inbox.documentId)).where(and(owned(actor), isNull(inbox.readAt)));
    const { unread, mentions, ...signals } = row;
    return { unread, mentions, signals };
  },
  async list(actor: Actor, raw: unknown = {}): Promise<NotificationPage> {
    const input = notificationPageInput.parse(raw);
    const [rows, count] = await Promise.all([documentRows(actor, input, 'all'), summary(actor)]);
    const page = timelinePage(rows, input.limit);
    return { ...page, ...count, items: page.items.map(({ message: _message, taskStatus: _status, originKnown: _known, ...entry }) => entry) };
  },
  async webList(actor: Actor, raw: unknown, sessionKey: string): Promise<InboxPage> {
    requirePerson(actor);
    const input = webPageInput.parse(raw);
    const { filter, agentId, limit, cursor } = input;
    const state = input.state === 'all' && input.unreadOnly ? 'unread' : input.state;
    const includeRequests = filter !== 'agent' && !agentId && state !== 'pending' && !(input.unreadOnly && state === 'read');
    const [documentsPage, requestsPage, counts, facets, agents, unreadRequest] = await Promise.all([
      documentRows(actor, input, state, agentId),
      includeRequests ? requestRows(actor.userId, sessionKey, state, limit, cursor) : [],
      summary(actor),
      getDb().select({ hasPending: sql<boolean>`coalesce(bool_or(${pendingTask}), false)`,
        canMark: sql<boolean>`coalesce(bool_or(${inbox.recipientKind} = 'human' and ${inbox.readAt} is null and ${stateFilter(state) ?? sql`true`}), false)`,
      }).from(inbox).innerJoin(documents, eq(documents.id, inbox.documentId))
        .where(and(owned(actor, filter), agentId ? eq(inbox.clientId, agentId) : undefined)),
      filter === 'agent' ? authorizedAgents(actor.userId) : [],
      includeRequests && state !== 'read' ? hasUnreadRequest(actor.userId, sessionKey) : false,
    ]);
    const rows = [...documentsPage, ...requestsPage].sort((a, b) => a.time === b.time
      ? (a.sequence < b.sequence ? 1 : -1) : (a.time < b.time ? 1 : -1));
    return { ...timelinePage<InboxEntry>(rows, limit), ...counts, hasPending: facets[0].hasPending, canMarkPersonal: facets[0].canMark || unreadRequest, agents };
  },
  async mark(actor: Actor, raw: unknown) {
    const input = markInput.parse(raw);
    await getDb().transaction(tx => markDocuments(tx, actor, input, 'all', input.read ? new Date() : null));
    return { success: true, ...await summary(actor) };
  },
  async webMark(actor: Actor, raw: unknown, sessionKey: string) {
    requirePerson(actor);
    const input = webMarkInput.parse(raw);
    const readAt = input.read ? new Date() : null;
    await getDb().transaction(async tx => {
      if (!input.id?.startsWith('request:') && !input.agentId) await markDocuments(tx, actor, input, input.state, readAt);
      if (input.filter !== 'agent' && !input.agentId && input.state !== 'pending' && (!input.id || input.id.startsWith('request:'))) {
        await markRequests(tx, actor.userId, sessionKey, readAt, input.state, input.id?.slice(8));
      } else if (input.id && (input.id.startsWith('request:') || input.agentId)) throw missing();
    });
    return { success: true, ...await summary(actor) };
  },
  async snooze(actor: Actor, raw: unknown) {
    requirePerson(actor);
    const { id, minutes } = z.strictObject({ id: z.uuid(), minutes: z.union([z.literal(60), z.literal(1440)]) }).parse(raw);
    await getDb().transaction(async tx => {
      const ids = tx.select({ id: inbox.id }).from(inbox).innerJoin(documents, eq(documents.id, inbox.documentId))
        .where(and(ownInbox(actor), eq(inbox.id, id), eq(inbox.kind, 'task_reminder'), pendingTask));
      const [row] = await tx.update(inbox).set({ createdAt: sql`now() + ${minutes} * interval '1 minute'`, readAt: null })
        .where(and(inArray(inbox.id, ids), lte(inbox.createdAt, sql`now()`))).returning({ due: inbox.createdAt });
      if (!row) throw missing();
      // Fence a claimed email that has not started sending. Already sent jobs keep their original receipt.
      await tx.update(notificationEmails).set({ status: 'pending', leaseUntil: null,
        nextAttemptAt: sql`greatest(${notificationEmails.nextAttemptAt}, ${row.due.toISOString()}::timestamptz)` }).where(and(eq(notificationEmails.notificationId, id),
        or(eq(notificationEmails.status, 'pending'), and(eq(notificationEmails.status, 'sending'), isNull(notificationEmails.firstAttemptAt)))));
    });
    return { success: true, ...await summary(actor) };
  },
  async preferences(actor: Actor): Promise<NotificationPreferences> {
    requirePerson(actor);
    const [row] = await getDb().select().from(notificationPreferences).where(eq(notificationPreferences.userId, actor.userId));
    return { emailMentions: row?.emailMentions ?? false, emailAgentMentions: row?.emailAgentMentions ?? false, emailTaskReminders: row?.emailTaskReminders ?? false, locale: row?.locale ?? 'es' };
  },
  async savePreferences(actor: Actor, raw: unknown): Promise<NotificationPreferences> {
    requirePerson(actor); const input = notificationPreferenceInput.parse(raw);
    await getDb().transaction(async tx => {
      await tx.insert(notificationPreferences).values({ userId: actor.userId, ...input }).onConflictDoUpdate({ target: notificationPreferences.userId, set: input });
      const kinds = [!input.emailMentions ? 'human' : null, !input.emailAgentMentions ? 'agent' : null].filter((value): value is 'human' | 'agent' => !!value);
      if (kinds.length) await tx.update(notificationEmails).set({ status: 'cancelled', payload: null }).where(and(
        inArray(notificationEmails.status, ['pending', 'sending']), inArray(notificationEmails.notificationId,
          tx.select({ id: inbox.id }).from(inbox).where(and(eq(inbox.userId, actor.userId), eq(inbox.kind, 'mention'), inArray(inbox.recipientKind, kinds)))),
      ));
      if (input.emailTaskReminders === false) await tx.update(notificationEmails).set({ status: 'cancelled', payload: null }).where(and(
        inArray(notificationEmails.status, ['pending', 'sending']), inArray(notificationEmails.notificationId,
          tx.select({ id: inbox.id }).from(inbox).where(and(eq(inbox.userId, actor.userId), eq(inbox.kind, 'task_reminder')))),
      ));
    });
    return this.preferences(actor);
  },
};
