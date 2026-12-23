import { serverMode } from './community';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  agentNameSql, documentTasks, documents, getDb, notificationEmails, notificationPreferences, notifications, oauthClient,
  readableDocument, resolveBlockEditorActor, taskAssignees, taskStatuses, user, workspaces, type Database,
} from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { access as workspaceAccess, assertRole, documentAccess, service, workspaceLock, workspaceScope, type Actor } from './service';
import { currentAgentGrant, documentActorKey, findMentionTargets } from './document-participants';
import type { Locale } from '../i18n/locale';
import { AppError, conflict } from './errors';
import { taskColors, TASK_TITLE_LIMIT, type DocumentTask, type PersonalTask, type TaskAssignee, type TaskLabels, type TaskPage, type TaskSettings } from './task-types';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Store = Database | Tx;
type Row = typeof documentTasks.$inferSelect;
type Recipient = Pick<typeof taskAssignees.$inferSelect, 'key' | 'userId' | 'clientId'>;
const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value))).nullable();
const assigneeKeys = z.array(z.string().min(1).max(2500)).max(20).transform(keys => [...new Set(keys)].sort());
const blockId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const fields = {
  title: z.string().trim().min(1).max(TASK_TITLE_LIMIT),
  assigneeKeys, dueAt: timestamp, remindAt: timestamp,
};
// assignToMe:false leaves a task with no assignee instead of the caller, so someone can pick it up later.
// It stays optional (not defaulted) so the idempotency fingerprint of existing clients does not change.
const assignToMe = z.boolean().optional();
export const taskCreateInput = z.object({
  id, ...fields, assigneeKeys: assigneeKeys.default([]), dueAt: timestamp.default(null), remindAt: timestamp.default(null),
  blockId: blockId.nullable().default(null), assignToMe,
}).strict();
export const taskRevisionInput = z.object({ expectedRevision: z.number().int().nonnegative() }).strict();
export const taskEditInput = z.object(fields).partial().extend({ ...taskRevisionInput.shape, status: z.enum(taskStatuses).optional(), assignToMe }).strict();
const optionId = z.string().regex(/^[a-z_]+\.[0-9a-f-]{36}$/);
export const webStatus = z.union([z.enum(taskStatuses), optionId]);
const tagIdsInput = z.array(z.string().min(1).max(60)).transform(ids => [...new Set(ids)].sort()).optional();
const webCreateInput = taskCreateInput.extend({ tagIds: tagIdsInput });
const webEditInput = taskEditInput.extend({ tagIds: tagIdsInput, status: webStatus.optional() });

async function optionFields(tx: Tx, workspaceId: string, status?: string, tagIds?: string[]) {
  const customStatus = status?.includes('.') ? status : null;
  if (customStatus || tagIds?.length) {
    const [space] = await tx.select({ labels: workspaces.taskLabels }).from(workspaces).where(eq(workspaces.id, workspaceId));
    if ((customStatus && !space.labels?.statuses[customStatus]) || tagIds?.some(key => !Object.hasOwn(space.labels?.tags ?? {}, key)))
      throw new AppError('unknown_option', 'Selecciona una opción de este espacio.', 400);
  }
  return {
    ...(status && { status: z.enum(taskStatuses).parse(status.split('.')[0]), statusOption: customStatus }),
    ...(tagIds && { tagIds }),
  };
}
async function readSettings(workspaceId: string, memberRole: Awaited<ReturnType<typeof workspaceScope>>['memberRole']): Promise<TaskSettings> {
  const [space] = await getDb().select({ labels: workspaces.taskLabels }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { labels: space?.labels ?? { statuses: {}, tags: {} }, canEdit: memberRole === 'admin', canOpenSettings: Boolean(memberRole) };
}

export async function workspaceTaskSettings(actor: Actor, workspaceId: string, raw?: unknown) {
  if (raw === undefined) {
    const scope = await workspaceScope(actor, workspaceId);
    return readSettings(workspaceId, scope.memberRole);
  }
  const edit = z.strictObject({
    group: z.enum(['statuses', 'tags']), key: z.string().max(60), name: z.string().trim().min(1).max(40), color: z.enum(taskColors).optional(), emoji: z.string().max(32).refine(text => !text || (/\p{Emoji}/u.test(text) && [...new Intl.Segmenter().segment(text)].length === 1)).optional(), existing: z.boolean().optional(),
  });
  const input = z.union([edit, edit.pick({ group: true, key: true }).extend({ remove: z.literal(true) })]).parse(raw);
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    await workspaceAccess(actor, workspaceId, 'admin', tx);
    const [space] = await tx.select({ labels: workspaces.taskLabels }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const labels: TaskLabels = space.labels ?? { statuses: {}, tags: {} };
    const base = input.key.split('.')[0];
    const isStatus = input.group === 'statuses';
    if (isStatus) z.enum(taskStatuses).parse(base);
    else if (!Object.hasOwn(labels.tags, input.key)) {
      z.literal('custom').parse(base);
      optionId.parse(input.key);
    }
    if (input.key !== base) optionId.parse(input.key);
    if ('remove' in input) {
      if (isStatus && input.key === base) throw new AppError('protected_option', 'Amate necesita esta opción predeterminada.', 400);
      const pages = tx.select({ id: documents.id }).from(documents).where(eq(documents.workspaceId, workspaceId));
      const rows = await tx.update(documentTasks).set({
        ...(isStatus ? { status: 'todo' as const, statusOption: null } : { tagIds: sql`array_remove(${documentTasks.tagIds}, ${input.key})` }),
        revision: sql`${documentTasks.revision} + 1`,
      }).where(and(inArray(documentTasks.documentId, pages), isStatus ? eq(documentTasks.statusOption, input.key) : sql`${input.key} = ANY(${documentTasks.tagIds})`,
        isNull(documentTasks.deletedAt))).returning();
      if (isStatus && base === 'done') {
        for (const task of rows) {
          if (!task.remindAt) continue;
          const people = await tx.select().from(taskAssignees).where(eq(taskAssignees.taskId, task.id));
          await reconcile(tx, task, actor, people, people, true);
        }
      }
      delete labels[input.group][input.key];
      if (!isStatus && labels.emojis) delete labels.emojis[input.key];
      if (labels.colors) delete labels.colors[input.key];
    } else {
      if (input.existing && (!isStatus || input.key !== base) && !labels[input.group][input.key]) throw missing();
      labels[input.group][input.key] = input.name;
      if (!isStatus && input.emoji !== undefined) {
        if (input.emoji) (labels.emojis ??= {})[input.key] = input.emoji;
        else if (labels.emojis) delete labels.emojis[input.key];
      }
      if (input.color) (labels.colors ??= {})[input.key] = input.color;
    }
    await tx.update(workspaces).set({ taskLabels: labels }).where(eq(workspaces.id, workspaceId));
    return { labels, canEdit: true, canOpenSettings: true };
  });
}
export const taskPageInput = z.object({
  cursor: z.string().refine(value => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
}).strict();
export const documentTaskPageInput = taskPageInput.extend({ blockId: blockId.optional() });
export const myTasksInput = taskPageInput.extend({ completed: z.boolean().default(false) });
const missing = () => new AppError('not_found', 'No se encontró la tarea.', 404);

async function pageAccess(actor: Actor, documentId: string, db: Store = getDb()) {
  const access = await documentAccess(actor, documentId, 'viewer', db);
  if (access.document.scribaMemoryOwner) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  if (access.document.kind !== 'page') throw new AppError('folder_tasks', 'Las tareas pertenecen a una página.', 400);
  if (actor.agentClientId) {
    const [grant] = await db.select({ valid: currentAgentGrant(actor.agentClientId, actor.userId, access.document.workspaceId) })
      .from(documents).where(eq(documents.id, documentId));
    if (!grant?.valid) throw new AppError('not_found', 'No se encontró el documento.', 404);
  }
  return access;
}
async function mutate<T>(actor: Actor, documentId: string, run: (tx: Tx, access: Awaited<ReturnType<typeof pageAccess>>) => Promise<T>) {
  const initial = await pageAccess(actor, documentId);
  return getDb().transaction(async tx => {
    await workspaceLock(tx, initial.document.workspaceId);
    const access = await pageAccess(actor, documentId, tx);
    if (!await resolveBlockEditorActor(tx, actor, access.document.workspaceId)) throw new AppError('forbidden', 'Tu autorización cambió.', 403);
    return run(tx, access);
  });
}
async function findTask(db: Store, documentId: string, taskId: string) {
  const [task] = await db.select().from(documentTasks).where(and(eq(documentTasks.documentId, documentId), eq(documentTasks.id, taskId), isNull(documentTasks.deletedAt)));
  if (!task) throw missing();
  return task;
}
async function visibleDetailDocuments(db: Store, rows: Row[], actor: Actor, workspaceId: string) {
  const ids = rows.flatMap(row => row.detailDocumentId ? [row.detailDocumentId] : []);
  if (!ids.length || (actor.allowedWorkspaceIds && !actor.allowedWorkspaceIds.includes(workspaceId))) return new Set<string>();
  const visible = await db.select({ id: documents.id }).from(documents).where(and(inArray(documents.id, ids),
    eq(documents.workspaceId, workspaceId), eq(documents.kind, 'page'), isNull(documents.deletedAt), isNull(documents.purgedAt),
    isNull(documents.scribaMemoryOwner), readableDocument(actor.userId, sql`${documents.id}`, sql`${documents.workspaceId}`, actor.agentClientId ? 'reader' : 'viewer'),
    actor.agentClientId ? currentAgentGrant(actor.agentClientId, actor.userId, workspaceId) : undefined));
  return new Set(visible.map(document => document.id));
}
function taskFields(row: Row, visible: Set<string>) {
  return { id: row.id, documentId: row.documentId, title: row.title, status: row.status, statusOption: row.statusOption, tagIds: row.tagIds, revision: row.revision,
    detailDocumentId: row.detailDocumentId && visible.has(row.detailDocumentId) ? row.detailDocumentId : null,
    dueAt: row.dueAt?.toISOString() ?? null, remindAt: row.remindAt?.toISOString() ?? null };
}
async function entries(db: Store, rows: Row[], actor: Actor, access: Awaited<ReturnType<typeof pageAccess>>): Promise<DocumentTask[]> {
  if (!rows.length) return [];
  const people = await db.select({ taskId: taskAssignees.taskId, key: taskAssignees.key, clientId: taskAssignees.clientId,
    person: user.name, agent: sql<string | null>`case when ${taskAssignees.clientId} is null then null else ${agentNameSql(taskAssignees.clientId, taskAssignees.userId)} end` })
    .from(taskAssignees).innerJoin(user, eq(taskAssignees.userId, user.id))
    .leftJoin(oauthClient, eq(oauthClient.clientId, taskAssignees.clientId)).where(inArray(taskAssignees.taskId, rows.map(row => row.id)))
    .orderBy(asc(user.name), asc(oauthClient.name), asc(taskAssignees.key));
  const byTask = new Map<string, TaskAssignee[]>();
  for (const person of people) {
    const group = byTask.get(person.taskId) ?? [];
    group.push(person.clientId
      ? { key: person.key, kind: 'agent', name: person.agent || 'Agente MCP', ownerName: person.person }
      : { key: person.key, kind: 'human', name: person.person });
    byTask.set(person.taskId, group);
  }
  const visible = await visibleDetailDocuments(db, rows, actor, access.document.workspaceId);
  const canManage = hasRole(access.member.role, 'editor');
  return rows.map(row => {
    const assignees = byTask.get(row.id) ?? [];
    return { ...taskFields(row, visible), blockId: row.blockId, assignees, canManage,
      canChangeStatus: canManage || assignees.some(person => person.key === documentActorKey(actor)) };
  });
}

async function recipients(tx: Tx, page: { id: string; workspaceId: string }, keys: string[]) {
  const people = await findMentionTargets(tx, page, '', keys);
  if (people.length !== keys.length) throw new AppError('invalid_assignee', 'Selecciona responsables con acceso actual a la página.', 400);
  return people.map(({ key, userId, clientId }) => ({ key, userId, clientId }));
}
async function recordEvents(tx: Tx, task: Row, actor: Actor, people: Recipient[], kind: 'task_assigned' | 'task_reminder') {
  if (!people.length) return;
  // The inbox, counters, bulk actions and mail all use this same delivery instant.
  const scheduled = kind === 'task_reminder' ? task.remindAt : null;
  const rows = await tx.insert(notifications).values(people.map(person => ({
    id: randomUUID(), taskId: task.id, documentId: task.documentId, kind, recipientKey: person.key,
    originUserId: actor.userId, originClientId: actor.agentClientId,
    recipientKind: person.clientId ? 'agent' as const : 'human' as const, userId: person.userId, clientId: person.clientId,
    createdAt: scheduled ?? undefined,
  }))).onConflictDoNothing().returning();
  if (!scheduled || !rows.length) return;
  const optedIn = await tx.select({ id: notificationPreferences.userId }).from(notificationPreferences).where(and(
    inArray(notificationPreferences.userId, rows.map(row => row.userId)), eq(notificationPreferences.emailTaskReminders, true)));
  const users = new Set(optedIn.map(row => row.id));
  const jobs = rows.filter(row => users.has(row.userId)).map(row => ({ deliveryMode: serverMode(), notificationId: row.id, nextAttemptAt: scheduled }));
  if (jobs.length) await tx.insert(notificationEmails).values(jobs);
}
async function reconcile(tx: Tx, task: Row, actor: Actor, previous: Recipient[], next: Recipient[], rescheduled: boolean) {
  const oldKeys = new Set(previous.map(person => person.key)), nextKeys = new Set(next.map(person => person.key));
  const added = next.filter(person => !oldKeys.has(person.key));
  const removed = previous.filter(person => !nextKeys.has(person.key)).map(person => person.key);
  if (removed.length) {
    await tx.delete(taskAssignees).where(and(eq(taskAssignees.taskId, task.id), inArray(taskAssignees.key, removed)));
    await tx.delete(notifications).where(and(eq(notifications.taskId, task.id), inArray(notifications.recipientKey, removed)));
  }
  if (added.length) {
    await tx.insert(taskAssignees).values(added.map(person => ({ ...person, taskId: task.id })));
    await recordEvents(tx, task, actor, added.filter(person => person.key !== documentActorKey(actor)), 'task_assigned');
  }
  if (rescheduled) await tx.delete(notifications).where(and(eq(notifications.taskId, task.id), eq(notifications.kind, 'task_reminder')));
  if (task.status !== 'done' && task.remindAt) await recordEvents(tx, task, actor, rescheduled ? next : added, 'task_reminder');
}

/**
 * Finishing a task tells whoever created it, unless they finished it themselves or lost access to the page.
 * Reopening withdraws that notice, so finishing it again notifies once more. There is no email for this event.
 */
async function recordCompletion(tx: Tx, task: Row, actor: Actor, page: { id: string; workspaceId: string }) {
  await tx.delete(notifications).where(and(eq(notifications.taskId, task.id), eq(notifications.kind, 'task_completed')));
  if (task.status !== 'done' || !task.creatorKey || task.creatorKey === documentActorKey(actor)) return;
  const [creator] = await findMentionTargets(tx, page, '', [task.creatorKey]);
  if (!creator) return;
  await tx.insert(notifications).values({
    id: randomUUID(), taskId: task.id, documentId: task.documentId, kind: 'task_completed', recipientKey: creator.key,
    recipientKind: creator.kind, userId: creator.userId, clientId: creator.clientId,
    originUserId: actor.userId, originClientId: actor.agentClientId ?? null,
  }).onConflictDoNothing();
}

export const tasks = {
  async attachDocument(actor: Actor, documentId: string, taskId: string, raw: unknown) {
    const { expectedRevision } = taskRevisionInput.parse(raw);
    return mutate(actor, documentId, async (tx, access) => {
      assertRole(access.member.role, 'editor');
      const row = await findTask(tx, documentId, taskId);
      if (row.detailDocumentId) {
        const [existing] = await tx.select({ id: documents.id }).from(documents)
          .where(and(eq(documents.id, row.detailDocumentId), isNull(documents.deletedAt)));
        if (existing) {
          await documentAccess(actor, existing.id, 'viewer', tx);
          return (await entries(tx, [row], actor, access))[0];
        }
      }
      if (row.revision !== expectedRevision) conflict('La tarea cambió. Vuelve a abrirla para ver la última versión.');
      const page = await service.createDocument(actor, {
        workspaceId: access.document.workspaceId, parentId: documentId, title: row.title.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '').trimEnd(),
      }, undefined, { transaction: tx, privatePage: true });
      const [updated] = await tx.update(documentTasks).set({ detailDocumentId: page.id, revision: row.revision + 1 })
        .where(eq(documentTasks.id, row.id)).returning();
      return (await entries(tx, [updated], actor, access))[0];
    });
  },
  async linkedToDocument(actor: Actor, detailDocumentId: string) {
    const [row] = await getDb().select({ task: documentTasks }).from(documentTasks)
      .innerJoin(documents, eq(documents.id, documentTasks.documentId))
      .where(and(eq(documentTasks.detailDocumentId, detailDocumentId), isNull(documentTasks.deletedAt),
        isNull(documents.deletedAt), isNull(documents.scribaMemoryOwner),
        readableDocument(actor.userId, sql`${documents.id}`, sql`${documents.workspaceId}`))).limit(1);
    if (!row) return null;
    const access = await pageAccess(actor, row.task.documentId);
    const [task] = await entries(getDb(), [row.task], actor, access);
    return task.detailDocumentId === detailDocumentId ? task : null;
  },
  async list(actor: Actor, documentId: string, raw: unknown = {}): Promise<TaskPage<DocumentTask>> {
    const input = documentTaskPageInput.parse(raw);
    const access = await pageAccess(actor, documentId);
    const rows = await getDb().select().from(documentTasks).where(and(eq(documentTasks.documentId, documentId), isNull(documentTasks.deletedAt),
      input.blockId ? eq(documentTasks.blockId, input.blockId) : undefined,
      input.cursor ? lt(documentTasks.sequence, BigInt(input.cursor)) : undefined)).orderBy(desc(documentTasks.sequence)).limit(input.limit + 1);
    const page = rows.slice(0, input.limit);
    return { items: await entries(getDb(), page, actor, access),
      nextCursor: rows.length > input.limit ? page.at(-1)!.sequence.toString() : null };
  },
  async read(actor: Actor, documentId: string, taskId: string) {
    const access = await pageAccess(actor, documentId);
    return (await entries(getDb(), [await findTask(getDb(), documentId, taskId)], actor, access))[0];
  },
  async mine(actor: Actor, workspaceId: string, raw: unknown = {}, status?: string, search?: { q: string; tag: string; locale: Locale }): Promise<TaskPage<PersonalTask>> {
    const input = myTasksInput.parse(raw);
    const statusFilter = status === 'all' ? undefined : status ? (status.includes('.') ? eq(documentTasks.statusOption, status) : and(eq(documentTasks.status, z.enum(taskStatuses).parse(status)), isNull(documentTasks.statusOption)))
      : input.completed ? eq(documentTasks.status, 'done') : ne(documentTasks.status, 'done');
    await workspaceScope(actor, workspaceId);
    const query = getDb().select({ task: documentTasks, documentTitle: documents.title }).from(taskAssignees)
      .innerJoin(documentTasks, eq(documentTasks.id, taskAssignees.taskId)).innerJoin(documents, eq(documents.id, documentTasks.documentId))
      .where(and(eq(taskAssignees.key, documentActorKey(actor)), eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt), isNull(documentTasks.deletedAt),
        readableDocument(actor.userId, sql`${documents.id}`, sql`${documents.workspaceId}`),
        actor.agentClientId ? currentAgentGrant(actor.agentClientId, actor.userId, workspaceId) : undefined,
        statusFilter,
        search?.tag === 'untagged' ? sql`cardinality(${documentTasks.tagIds}) = 0` :
          search?.tag ? sql`${search.tag} = ANY(${documentTasks.tagIds})` : undefined,
        input.cursor && !search?.q ? lt(documentTasks.sequence, BigInt(input.cursor)) : undefined))
      .orderBy(desc(documentTasks.sequence));
    let rows = search?.q ? await query : await query.limit(input.limit + 1);
    if (search?.q) {
      const { searchTaskRows } = await import('./task-search');
      const settings = await workspaceTaskSettings(actor, workspaceId);
      rows = await searchTaskRows(rows, search.q, settings.labels, search.locale);
      if (input.cursor) {
        const offset = rows.findIndex(row => row.task.sequence.toString() === input.cursor);
        rows = offset < 0 ? [] : rows.slice(offset + 1);
      }
    }
    const page = rows.slice(0, input.limit);
    const visible = await visibleDetailDocuments(getDb(), page.map(({ task }) => task), actor, workspaceId);
    return { items: page.map(({ task, documentTitle }) => ({ ...taskFields(task, visible), documentTitle })),
      nextCursor: rows.length > input.limit ? page.at(-1)!.task.sequence.toString() : null };
  },
  async create(actor: Actor, documentId: string, raw: unknown, web = false) {
    const input = web ? webCreateInput.parse(raw) : { ...taskCreateInput.parse(raw), tagIds: undefined };

    return mutate(actor, documentId, async (tx, access) => {
      assertRole(access.member.role, 'editor');
      const key = documentActorKey(actor);
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const [inserted] = await tx.insert(documentTasks).values({ id: input.id, documentId, blockId: input.blockId, title: input.title,
        dueAt: input.dueAt ? new Date(input.dueAt) : null, remindAt: input.remindAt ? new Date(input.remindAt) : null,
        creatorKey: key, fingerprint, ...await optionFields(tx, access.document.workspaceId, undefined, input.tagIds) }).onConflictDoNothing().returning();
      if (!inserted) {
        const existing = await findTask(tx, documentId, input.id);
        if (existing.creatorKey !== key || existing.fingerprint !== fingerprint) conflict('Ese identificador ya se usó para otra tarea.');
        return { ...(await entries(tx, [existing], actor, access))[0], ...(actor.captureChanges && { createdHere: false }) };
      }
      const people = await recipients(tx, access.document, input.assigneeKeys.length || input.assignToMe === false ? input.assigneeKeys : [key]);
      await reconcile(tx, inserted, actor, [], people, false);
      return (await entries(tx, [inserted], actor, access))[0];
    });
  },
  async update(actor: Actor, documentId: string, taskId: string, raw: unknown, afterSave?: (tx: Tx) => Promise<void>, web = false) {
    const { tagIds, ...input } = web ? webEditInput.parse(raw) : { ...taskEditInput.parse(raw), tagIds: undefined };

    if (Object.keys(input).filter(key => key !== 'assignToMe').length < 2 && tagIds === undefined) throw new AppError('invalid_task', 'Elige un cambio para la tarea.', 400);
    return mutate(actor, documentId, async (tx, access) => {
      const row = await findTask(tx, documentId, taskId);
      const previous = await tx.select().from(taskAssignees).where(eq(taskAssignees.taskId, row.id));
      const canManage = hasRole(access.member.role, 'editor');
      if (!canManage && (tagIds !== undefined || Object.keys(input).some(key => key !== 'status' && key !== 'expectedRevision' && key !== 'assignToMe') ||
          !previous.some(person => person.key === documentActorKey(actor)))) assertRole(access.member.role, 'editor');
      if (row.revision !== input.expectedRevision) conflict('La tarea cambió. Vuelve a abrirla para ver la última versión.');
      const next = input.assigneeKeys ? await recipients(tx, access.document, input.assigneeKeys.length || input.assignToMe === false ? input.assigneeKeys : [documentActorKey(actor)]) : previous;
      const date = (value: string | null | undefined, current: Date | null) => value === undefined ? current : value ? new Date(value) : null;
      const [updated] = await tx.update(documentTasks).set({ title: input.title ?? row.title, ...await optionFields(tx, access.document.workspaceId, input.status, tagIds),
        dueAt: date(input.dueAt, row.dueAt), remindAt: date(input.remindAt, row.remindAt), revision: row.revision + 1 })
        .where(eq(documentTasks.id, row.id)).returning();
      const rescheduled = updated.remindAt?.getTime() !== row.remindAt?.getTime() || (updated.status === 'done') !== (row.status === 'done');
      await reconcile(tx, updated, actor, previous, next, rescheduled);
      if ((updated.status === 'done') !== (row.status === 'done')) await recordCompletion(tx, updated, actor, access.document);
      await afterSave?.(tx);
      return (await entries(tx, [updated], actor, access))[0];
    });
  },
  async remove(actor: Actor, documentId: string, taskId: string, raw: unknown, afterSave?: (tx: Tx) => Promise<void>) {
    const { expectedRevision } = taskRevisionInput.parse(raw);
    return mutate(actor, documentId, async (tx, access) => {
      assertRole(access.member.role, 'editor');
      const row = await findTask(tx, documentId, taskId);
      if (row.revision !== expectedRevision) conflict('La tarea cambió. Vuelve a abrirla para ver la última versión.');
      await tx.delete(notifications).where(eq(notifications.taskId, row.id));
      await tx.delete(taskAssignees).where(eq(taskAssignees.taskId, row.id));
      // Keep the ID reserved so a delayed retry cannot recreate the task or send its reminders again.
      await tx.update(documentTasks).set({ deletedAt: new Date(), blockId: null, title: '', status: 'todo',
        dueAt: null, remindAt: null, detailDocumentId: null, tagIds: [], priorityOption: null, priority: 'none', creatorKey: '', fingerprint: '' }).where(eq(documentTasks.id, row.id));
      await afterSave?.(tx);
      return { success: true };
    });
  },
};

export type TemplateTask = Pick<Row, 'id' | 'title' | 'blockId' | 'detailDocumentId' | 'priority' | 'priorityOption' | 'tagIds' | 'dueAt' | 'remindAt'>;

/** Create a new task with the same assignment and inbox rules as a task created on the page. */
export async function createTemplateTask(tx: Tx, actor: Actor, page: { id: string; workspaceId: string }, input: TemplateTask, assigneeKeys: string[]) {
  const key = documentActorKey(actor);
  const [task] = await tx.insert(documentTasks).values({ ...input, documentId: page.id, creatorKey: key,
    fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') }).returning();
  const assigned = await recipients(tx, page, assigneeKeys.length ? assigneeKeys : [key]);
  await reconcile(tx, task, actor, [], assigned, Boolean(task.remindAt));
}
