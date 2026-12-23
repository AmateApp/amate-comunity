import { and, desc, eq, inArray, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { getDb, scribaConversationSettings as settings, scribaTurns as turns, type ScribaStep } from '@amate/db';
import type { ModelMessage } from 'ai';
import { hasRole, workspaceRoles, type Role } from '@amate/db/roles';
import { z } from 'zod';
import { access, workspaceLock, type Actor } from '../service';
import { AppError } from '../errors';
import { presentationText } from './presentation';

export const conversationId = z.union([z.literal('default'), z.uuid()]);
const settingsForTurn = and(eq(settings.workspaceId, turns.workspaceId), eq(settings.userId, turns.userId),
  eq(settings.conversationId, turns.conversationId));
export const visibleTurns = (userId: string, workspace: string, role: Role) => and(
  eq(turns.userId, userId), eq(turns.workspaceId, workspace), ne(turns.question, ''), eq(turns.conversationDeleted, false),
  inArray(turns.role, workspaceRoles.filter(previous => hasRole(role, previous))),
);

type HistoryEntry = { state: string; question: string; answer: string | null; steps: ScribaStep[] };

export function conversationMessages(history: readonly HistoryEntry[], question: string): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: 'user', content: question }];
  let size = 0;
  for (const turn of [...history].reverse()) {
    let answer = turn.answer;
    if (turn.state === 'failed') {
      // Legacy activity has tool names only. Keep the original request even when no receipt survived.
      const recorded = turn.steps.filter(step => step.plan || step.check || step.documentId || step.operationId || step.tool.startsWith('create_'));
      answer = 'This turn was interrupted. Recorded tool activity (other actions may also have committed): ' +
        JSON.stringify(recorded.slice(-80).map(s => ({ tool: s.tool, state: s.state, documentId: s.documentId, blockId: s.blockId, operationId: s.operationId, highlightId: s.receipt?.highlightId, result: s.receipt?.label ?? s.targetTitle, plan: s.plan, check: s.check })));
    }
    if (turn.state === 'working' || !answer) continue;
    if (turn.state === 'done') {
      const writes = turn.steps.filter(s => s.receipt && s.documentId).map(s => ({ documentId: s.documentId, blockId: s.blockId, label: s.receipt!.label, highlightId: s.receipt!.highlightId, undone: s.receipt!.undone }));
      if (writes.length) answer += '\nSaved objects: ' + JSON.stringify(writes.slice(-50));
    }
    const checklist = turn.steps.filter(s => s.plan || s.check).map(s => s.plan ?? s.check);
    if (checklist.length && turn.state !== 'failed') answer += '\nDeliverables: ' + JSON.stringify(checklist);
    const visuals = turn.steps.flatMap(step => step.state === 'done' && step.presentation ? [presentationText(step.presentation)] : []);
    if (visuals.length) answer += '\n\n' + visuals.join('\n\n');
    const available = 20000 - size - turn.question.length;
    if (available <= 0 || (size > 0 && answer.length > available)) break;
    // Even a long first result must preserve the request and its recorded
    // targets on resume. The authoritative full history stays in the thread.
    if (answer.length > available) answer = answer.slice(0, available - 1) + '…';
    size += turn.question.length + answer.length;
    messages.unshift({ role: 'user', content: turn.question }, { role: 'assistant', content: answer });
  }
  return messages;
}

export type ConversationSummary = { id: string; title: string; pinned: boolean; updatedAt: string; result: string | null; state: string };
export type ConversationPage = { items: ConversationSummary[]; nextCursor: string | null };
export const recentConversationCount = 5;
const cursorParts = z.tuple([z.iso.datetime({ precision: 6 }), conversationId]);

export async function conversationPage(actor: Actor, workspace: string, options: { cursor?: string; limit?: number; id?: string; query?: string; from?: string; until?: string } = {}): Promise<ConversationPage> {
  const { role } = await access(actor, workspace);
  const db = getDb(), limit = options.limit ?? 20;
  const visible = visibleTurns(actor.userId, workspace, role);
  const parts = options.cursor?.split('~');
  const pinCursor = parts?.length === 3 ? z.enum(['0', '1']).parse(parts.shift()) : '0';
  const cursor = parts && cursorParts.parse(parts);
  const pinned = sql`bool_or(${turns.conversationPinned})`;
  const content = sql`concat_ws(' ', ${turns.conversationTitle}, ${turns.question}, ${turns.answer}, ${turns.steps}::text)`;
  const matches = options.query ? sql`bool_or(to_tsvector('spanish', ${content}) @@ plainto_tsquery('spanish', ${options.query})
    or strpos(lower(${content}), lower(${options.query})) > 0)` : undefined;
  const latest = sql`max(${turns.createdAt})`;
  // Select the page of IDs first. Only those sessions need the more expensive summaries of tool activity.
  const page = db.select({ id: turns.conversationId }).from(turns)
    .where(and(visible, options.id ? eq(turns.conversationId, options.id) : undefined))
    .groupBy(turns.conversationId)
    .having(and(matches, options.from ? sql`${latest} >= ${options.from}::timestamptz` : undefined,
      options.until ? sql`${latest} < ${options.until}::timestamptz` : undefined,
      cursor ? sql`(${pinned}, ${latest}, ${turns.conversationId}) < (${pinCursor === '1'}::boolean, ${cursor[0]}::timestamptz, ${cursor[1]})` : undefined))
    .orderBy(desc(pinned), desc(latest), desc(turns.conversationId)).limit(limit + 1).as('session_page');
  const rows = await db.select({ id: turns.conversationId, pinned: sql<boolean>`${pinned}`,
    custom: sql<string | null>`max(${turns.conversationTitle})`,
    question: sql<string>`(array_agg(left(${turns.question}, 500) order by ${turns.createdAt}, ${turns.id}))[1]`,
    result: sql<string | null>`(array_remove(array_agg((select coalesce(s->'plan'->'items'->>0, s->'receipt'->>'label', s->'presentation'->>'title') from jsonb_array_elements(${turns.steps}) s where s->>'state'='done' and (s ? 'plan' or s ? 'receipt' or s ? 'presentation') limit 1) order by ${turns.createdAt} desc, ${turns.id} desc),null))[1]`,
    stamp: sql<string>`to_char(${latest} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    state: sql<string>`(array_agg(${turns.state} order by ${turns.createdAt} desc, ${turns.id} desc))[1]`,
  }).from(turns).innerJoin(page, eq(page.id, turns.conversationId)).where(visible).groupBy(turns.conversationId)
    .orderBy(desc(pinned), desc(latest), desc(turns.conversationId));
  const items = rows.slice(0, limit).map(({ custom, question, stamp, ...r }) => {
    const quoted = question.match(/[“«"]([^”»"]{3,76})[”»"]/u)?.[1];
    const tokens = question.trim().split(/\s+/);
    const words = tokens.length > 10 ? tokens.slice(0, 6).join(' ') + ' … ' + tokens.slice(-4).join(' ') : question;
    return { ...r, updatedAt: new Date(stamp).toISOString(), title: custom ?? (question.length <= 68 ? question : quoted || r.result || words).slice(0, 80) };
  });
  const last = rows[limit - 1];
  return { items, nextCursor: rows.length > limit ? Number(last.pinned) + '~' + last.stamp + '~' + last.id : null };
}
export async function listConversations(actor: Actor, workspace: string) {
  return (await conversationPage(actor, workspace, { limit: 60 })).items;
}

export async function latestConversationId(actor: Actor, workspace: string) {
  const { role } = await access(actor, workspace);
  const [latest] = await getDb().select({ id: turns.conversationId }).from(turns)
    .where(visibleTurns(actor.userId, workspace, role))
    .orderBy(desc(turns.createdAt), desc(turns.id)).limit(1);
  return latest?.id ?? null;
}
export async function updateSession(actor: Actor, workspace: string, id: string, changes: { conversationPinned: boolean } | { conversationDeleted: true } | { conversationTitle: string }) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspace);
    const { role } = await access(actor, workspace, 'viewer', tx);
    const rows = await tx.update(turns).set(changes).where(and(visibleTurns(actor.userId, workspace, role), eq(turns.conversationId, id))).returning({ id: turns.id });
    if (!rows.length) throw new AppError('not_found', 'No se encontró la conversación.', 404);
    if ('conversationDeleted' in changes) {
      // A role change can leave older turns outside the member's current view.
      const remaining = tx.select({ id: turns.id }).from(turns).where(and(settingsForTurn, eq(turns.conversationDeleted, false), ne(turns.question, '')));
      await tx.delete(settings).where(and(eq(settings.workspaceId, workspace), eq(settings.userId, actor.userId),
        eq(settings.conversationId, id), notExists(remaining)));
    }
    return { id };
  });
}

export async function renameConversation(actor: Actor, workspace: string, id: string, title: string) {
  await updateSession(actor, workspace, id, { conversationTitle: title });
  return { title };
}

/** Recall the member's words. Workspace facts referenced in past conversations must be looked up afresh. */
export async function recallQuestions(actor: Actor, workspace: string, currentRequest: string, query: string) {
  const { role } = await access(actor, workspace);
  const words = sql`plainto_tsquery('simple', ${query})`;
  const text = sql`to_tsvector('simple', ${turns.question})`;
  return getDb().select({ question: sql<string>`left(${turns.question}, 900)`, date: turns.createdAt })
    .from(turns).leftJoin(settings, settingsForTurn)
    .where(and(visibleTurns(actor.userId, workspace, role), eq(turns.state, 'done'), eq(turns.memoryEnabled, true),
      or(isNull(settings.memoryEnabled), eq(settings.memoryEnabled, true)),
      sql`${turns.requestId} <> ${currentRequest}`, query ? sql`${text} @@ ${words}` : undefined))
    .orderBy(desc(query ? sql`ts_rank(${text}, ${words})` : turns.createdAt), desc(turns.createdAt)).limit(5);
}
