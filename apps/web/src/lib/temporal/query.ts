import { createHmac, randomBytes } from 'node:crypto';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { getDb, KNOWLEDGE_FOLD_FROM, KNOWLEDGE_FOLD_TO, readableDocument, temporalEvents, temporalTopics, user } from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { z } from 'zod';
import { AppError } from '../errors';
import { currentAgentGrant } from '../document-participants';
import { foldText } from '../knowledge/extract';
import { documentAccess, workspaceScope, type Actor } from '../service';
import { temporalEventPath } from '../workspace-links';
import { applies, day, instant, invalid, temporalCut } from './calendar';
import { durableSource, temporalPage, unavailable, workspaceZone, type Tx } from './source';

const id = z.string().min(1).max(200).refine(s => !s.includes('\0'));
const dates = { validAt: day.optional(), knownAt: instant.optional(), knownThrough: day.optional() };
export const temporalQuery = z.strictObject({
  workspaceId: id, documentId: id.optional(), folderId: id.optional(), topicId: z.uuid().optional(),
  query: z.string().trim().min(2).max(160).regex(/^[^\0]+$/).optional(),
  startsFrom: day.optional(), startsBefore: day.optional(),
  mode: z.enum(['as_of', 'timeline']).default('as_of'), ...dates,
  cursor: z.string().max(1024).optional(), limit: z.number().int().min(1).max(40).default(10),
});
type Query = z.infer<typeof temporalQuery>;
type Cut = ReturnType<typeof temporalCut>;
const fallbackSecret = randomBytes(32);
const position = z.strictObject({ topic: z.uuid(), from: day, cut: instant, signature: z.string() });

function pagination(actor: Actor, input: Query, zone: string) {
  const { cursor, limit: _limit, ...filters } = input;
  function sign(topic: string, from: string, cut: string) {
    return createHmac('sha256', process.env.BETTER_AUTH_SECRET || fallbackSecret)
      .update(JSON.stringify(['temporal-v1', actor.userId, actor.agentClientId, zone, filters, topic, from, cut])).digest('base64url');
  }
  const encode = (topic: string, from: string, cut: string) =>
    Buffer.from(JSON.stringify({ topic, from, cut, signature: sign(topic, from, cut) })).toString('base64url');
  if (!cursor) return { encode };
  try {
    const after = position.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
    if (sign(after.topic, after.from, after.cut) !== after.signature) throw invalid();
    return { encode, after };
  } catch { throw new AppError('invalid_cursor', 'Repite la consulta con los mismos filtros.', 400); }
}

type Row = {
  id: string; topic_id: string; document_id: string; title: string; name: string; topic_revision: number;
  start_day: string; end_day: string | null; gap: boolean; gap_after: boolean; ambiguous: boolean; discrepancy: boolean;
};

// All windows operate on authorized events within the cutoff. Even a match on
// the old quote must not resurrect a corrected or expired value. Windowing in
// SQL keeps the web worker bounded to one page, including long-lived topics.
async function selectPage(tx: Tx, actor: Actor, input: Query, cut: Cut, after?: z.infer<typeof position>) {
  const { workspaceId, documentId, topicId, folderId, query } = input;
  const scope = await workspaceScope(actor, workspaceId, tx);
  if (!hasRole(scope.memberRole, 'reader') && ![...scope.shares.values()].some(role => hasRole(role, 'reader')))
    throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  if (documentId && (await temporalPage(actor, documentId, 'reader', tx)).workspaceId !== workspaceId) throw unavailable();
  if (folderId) {
    const { document } = await documentAccess(actor, folderId, 'reader', tx);
    if (document.workspaceId !== workspaceId || document.kind !== 'folder' || document.scribaMemoryOwner) throw unavailable();
  }
  const at = sql`${cut.validAt}::date`;
  const timeline = input.mode === 'timeline';
  const searchable = sql`concat_ws(' ', name, title, case when not gap then concat_ws(' ', value, quote, reason) end)`;
  const terms = query ? [...new Set(foldText(query).split(/\s+/))] : [];
  if (terms.length > 20) throw invalid();
  const match = terms.map(term => sql`strpos(translate(lower(${searchable}), ${KNOWLEDGE_FOLD_FROM}, ${KNOWLEDGE_FOLD_TO}), ${term}) > 0`);
  if (input.startsFrom && input.startsBefore) match.push(sql`valid_from >= ${input.startsFrom}::date and valid_from < ${input.startsBefore}::date`);
  const result = await tx.execute<Row>(sql`
    with recursive ${folderId ? sql`subtree(id) as (
      select ${folderId}::text union select n.id from documents n join subtree s on s.id=n.parent_id
      where n.workspace_id=${workspaceId} and n.deleted_at is null
    ),` : sql``}
    visible as (
      select distinct on (e.topic_id,e.entry_id) e.id, e.topic_id, e.document_id, d.title, t.name, e.value, e.reason, e.quote,
        e.valid_from, e.valid_until, max(e.revision) over (partition by e.topic_id) as topic_revision
      from document_temporal_events e join document_temporal_topics t on t.id=e.topic_id
      join documents d on d.id=e.document_id
      where d.workspace_id=${workspaceId} and d.kind='page' and d.scriba_memory_owner is null
        and d.skill_format is null and d.deleted_at is null and d.purged_at is null
        and e.recorded_at <= ${cut.knownAt}::timestamptz
        ${hasRole(scope.memberRole, 'reader') ? sql`` : sql`and ${readableDocument(actor.userId, sql`e.document_id`, sql`${workspaceId}::text`, 'reader')}`}
        ${documentId ? sql`and e.document_id=${documentId}` : sql``}
        ${topicId ? sql`and e.topic_id=${topicId}` : sql``}
        ${folderId ? sql`and e.document_id in (select id from subtree)` : sql``}
      order by e.topic_id,e.entry_id,e.revision desc
    ), ordered as (
      select *, lead(valid_from) over (partition by topic_id order by valid_from) as following,
        row_number() over (partition by topic_id order by (valid_from <= ${at}) desc, valid_from desc) as rank_at
      from visible
    ), slices as (
      select *, least(following, valid_until) as until,
        ${timeline ? sql`false` : sql`(value is null or valid_from > ${at} or coalesce(valid_until <= ${at},false))`} as gap
      from ordered ${timeline ? sql`` : sql`where rank_at=1`}
    ), matches as (
      select * from slices ${match.length ? sql`where ${sql.join(match, sql` and `)}` : sql``}
    ), flags as (
      select min(topic_id::text) <> max(topic_id::text) as ambiguous,
        ${timeline ? sql`false` : sql`exists(select 1 from matches where not gap group by lower(name) having count(distinct value)>1)`} as discrepancy
      from matches
    )
    select id, topic_id, document_id, name, title, topic_revision, valid_from::text as start_day, until::text as end_day, gap,
      (value is null or (valid_until is not null and (following is null or valid_until < following))) as gap_after,
      ambiguous, discrepancy from matches cross join flags
    ${after ? sql`where (topic_id,valid_from) > (${after.topic}::uuid, ${after.from}::date)` : sql``}
    order by topic_id,valid_from limit ${input.limit + 1}`);
  return result.rows;
}

const fields = {
  eventId: temporalEvents.id, entryId: temporalEvents.entryId, previousId: temporalEvents.previousId,
  kind: temporalEvents.kind, value: temporalEvents.value, reason: temporalEvents.reason, validFrom: temporalEvents.validFrom,
  validUntil: temporalEvents.validUntil, recordedAt: temporalEvents.recordedAt, timeZone: temporalEvents.timeZone,
  revision: temporalEvents.revision, author: user.name, quote: temporalEvents.quote, quoteStart: temporalEvents.quoteStart,
  contentRevision: temporalEvents.contentRevision, blockId: temporalEvents.blockId, blockHash: temporalEvents.blockHash, sectionId: temporalEvents.sectionId,
};
async function evidence(tx: Tx, ids: string[]) {
  return tx.select(fields).from(temporalEvents).leftJoin(user, eq(user.id, temporalEvents.authorId)).where(inArray(temporalEvents.id, ids));
}
type Evidence = Awaited<ReturnType<typeof evidence>>[number];
function present(event: Evidence, workspaceId: string, documentId: string, cut: Cut, until: string | null) {
  return { ...event, recordedAt: event.recordedAt.toISOString(), author: event.author?.slice(0, 200) ?? null,
    until, scheduled: event.validFrom > cut.localDay, applies: applies({ ...event, until }, cut.validAt),
    link: temporalEventPath(workspaceId, documentId, event.eventId, cut.validAt, cut.knownAt) };
}
export type TemporalEntry = ReturnType<typeof present>;
export type TemporalGroup = { topicId: string; topic: string; documentId: string; title: string; topicRevision: number;
  gap: boolean; entries: (TemporalEntry & { gapAfter: boolean })[] };

export async function queryTemporal(actor: Actor, raw: unknown) {
  const now = new Date();
  const parsed = temporalQuery.safeParse(raw);
  if (!parsed.success) throw invalid();
  const input = parsed.data;
  if (input.startsFrom || input.startsBefore) {
    if (!input.startsFrom || !input.startsBefore || input.mode !== 'timeline' || input.startsBefore <= input.startsFrom ||
      Date.parse(input.startsBefore) - Date.parse(input.startsFrom) > 366 * 86400000) throw invalid();
  } else if (!(input.documentId || input.folderId || input.topicId || input.query)) throw invalid();
  return getDb().transaction(async tx => {
    const { workspaceId } = input;
    if (actor.allowedWorkspaceIds && !actor.allowedWorkspaceIds.includes(workspaceId)) throw unavailable();
    if (actor.agentClientId) {
      const grant = currentAgentGrant(actor.agentClientId, actor.userId, workspaceId);
      const result = await tx.execute<{ valid: boolean }>(sql`select ${grant} as valid`);
      if (!result.rows[0]?.valid) throw unavailable();
    }
    const zone = await workspaceZone(tx, workspaceId);
    const { encode, after } = pagination(actor, input, zone);
    const cut = temporalCut(after ? { knownAt: after.cut, validAt: input.validAt } : input, zone, now);
    const rows = await selectPage(tx, actor, input, cut, after);
    const events = await evidence(tx, rows.filter(row => !row.gap).map(row => row.id));
    const byId = new Map(events.map(event => [event.eventId, event]));
    const groups = new Map<string, TemporalGroup>();
    let used = 0, last: Row | undefined;
    for (const row of rows.slice(0, input.limit)) {
      const group: TemporalGroup = groups.get(row.topic_id) ?? { topicId: row.topic_id, topic: row.name, topicRevision: row.topic_revision,
        documentId: row.document_id, title: row.title, gap: row.gap, entries: [] };
      const item = row.gap ? null : { ...present(byId.get(row.id)!, workspaceId, row.document_id, cut, row.end_day), gapAfter: row.gap_after };
      used += JSON.stringify(item).length + (groups.has(row.topic_id) ? 1 : JSON.stringify(group).length + 1);
      if (last && used > 22000) break;
      if (item) group.entries.push(item);
      groups.set(row.topic_id, group);
      last = row;
    }
    const cursor = last && last !== rows.at(-1) ? encode(last.topic_id, last.start_day, cut.knownAt) : null;
    const results = [...groups.values()];
    return { ...cut, mode: input.mode, status: results.some(group => group.entries.length) ? 'ok' : 'no_record',
      ambiguous: rows[0]?.ambiguous ?? false, discrepancy: rows[0]?.discrepancy ?? false,
      results, hasMore: !!cursor, nextCursor: cursor };
  }, { isolationLevel: 'repeatable read' });
}
export type TemporalPage = Awaited<ReturnType<typeof queryTemporal>>;

export async function temporalEvidence(actor: Actor, documentId: string, raw: unknown) {
  const parsed = z.strictObject({ eventId: z.uuid(), ...dates }).safeParse(raw);
  if (!parsed.success) throw invalid();
  const input = parsed.data;
  const now = new Date();
  return getDb().transaction(async tx => {
    const page = await temporalPage(actor, documentId, 'reader', tx);
    const cut = temporalCut(input, await workspaceZone(tx, page.workspaceId), now);
    const [event] = await tx.select({ ...fields, topic: temporalTopics.name, topicId: temporalTopics.id })
      .from(temporalEvents).innerJoin(temporalTopics, eq(temporalTopics.id, temporalEvents.topicId))
      .leftJoin(user, eq(user.id, temporalEvents.authorId))
      .where(and(eq(temporalEvents.documentId, documentId), eq(temporalEvents.id, input.eventId),
        lte(temporalEvents.recordedAt, new Date(cut.knownAt))));
    if (!event) throw unavailable();
    // Keep the confirmed quote available even if the current CRDT cannot be decoded.
    let source: 'missing' | 'unchanged' | 'changed' | 'unavailable' = 'unavailable';
    try {
      const { blocks } = await durableSource(tx, documentId);
      const block = blocks.find(item => item.id === event.blockId);
      source = !block ? 'missing' : block.hash === event.blockHash ? 'unchanged' : 'changed';
    } catch { /* Do not log document data. */ }
    return { ...cut, event: { ...event, recordedAt: event.recordedAt.toISOString() }, source };
  }, { isolationLevel: 'repeatable read' });
}
