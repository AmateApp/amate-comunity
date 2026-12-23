import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getDb, temporalEvents, temporalTopics, workspaceLock } from '@amate/db';
import { civilDay } from '@amate/editor';
import { z } from 'zod';
import type { Actor } from '../service';
import { AppError, conflict } from '../errors';
import { normalizeKey, sha } from '../knowledge/extract';
import { applies, day, intervals, invalid } from './calendar';
import { blockId, durableSource, lockSource, temporalPage, workspaceZone } from './source';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const validText = (text: string) => !text.includes('\0') && !/\p{Cs}/u.test(text);
const short = z.string().trim().min(1).max(500).refine(validText);
const confirmation = z.strictObject({
  operationId: z.uuid(), kind: z.enum(['set', 'end', 'correct']),
  topicId: z.uuid().optional(), name: z.string().trim().min(1).max(120).refine(validText).optional(),
  expectedTopicRevision: z.number().int().nonnegative(), previousId: z.uuid().optional(),
  value: short.optional(), reason: short.optional(), validFrom: day, validUntil: day.optional(),
  scheduled: z.boolean().default(false), expectedContentRevision: hash, blockId, blockHash: hash,
  quote: z.string().min(1).max(600).refine(text => Boolean(text.trim())), quoteStart: z.number().int().nonnegative(),
});
type Event = typeof temporalEvents.$inferSelect;
const receipt = (event: Event) => ({ eventId: event.id, entryId: event.entryId, topicId: event.topicId,
  topicRevision: event.revision, recordedAt: event.recordedAt.toISOString(), documentId: event.documentId });

export async function confirmTemporal(actor: Actor, documentId: string, raw: unknown) {
  if (actor.agentClientId || actor.allowedWorkspaceIds || actor.companionHighlights) throw new AppError('forbidden', 'Solo una persona puede confirmar la vigencia.', 403);
  const parsed = confirmation.safeParse(raw);
  if (!parsed.success) throw invalid();
  const data = parsed.data;
  const correcting = data.kind === 'correct';
  if (!!data.topicId === !!data.name || (!data.topicId && data.kind !== 'set') ||
    (correcting !== !!data.previousId) || (correcting && !data.reason) ||
    (data.kind === 'end' && data.value) || (data.kind === 'set' && !data.value) ||
    (data.validUntil && (!data.value || data.validUntil <= data.validFrom))) throw invalid();
  const initial = await temporalPage(actor, documentId, 'editor');
  const fingerprint = sha(JSON.stringify([documentId, data]));
  return getDb().transaction(async tx => {
    await workspaceLock(tx, initial.workspaceId);
    await lockSource(tx, documentId, data.operationId);
    const page = await temporalPage(actor, documentId, 'editor', tx);
    if (page.workspaceId !== initial.workspaceId) conflict();
    const [prior] = await tx.select().from(temporalEvents).where(and(eq(temporalEvents.authorId, actor.userId),
      eq(temporalEvents.operationId, data.operationId)));
    if (prior) {
      if (prior.fingerprint !== fingerprint) conflict('Ese identificador de operación ya se utilizó con otros datos.');
      return receipt(prior);
    }
    const normalized = normalizeKey(data.name ?? '');
    if (data.name && !normalized) throw invalid();
    const [topic] = await tx.select().from(temporalTopics).where(and(eq(temporalTopics.documentId, documentId),
      data.topicId ? eq(temporalTopics.id, data.topicId) : eq(temporalTopics.normalized, normalized)));
    if (!!topic !== !!data.topicId) conflict('El concepto cambió o ya existe. Revisa su cronología.');
    const events = topic ? await tx.select({ id: temporalEvents.id, revision: temporalEvents.revision, entryId: temporalEvents.entryId,
      validFrom: temporalEvents.validFrom, validUntil: temporalEvents.validUntil, value: temporalEvents.value,
    }).from(temporalEvents).where(eq(temporalEvents.topicId, topic.id)) : [];
    const revision = events.reduce((max, event) => Math.max(max, event.revision), 0);
    if (revision !== data.expectedTopicRevision) conflict('El concepto cambió o ya existe. Revisa su cronología.');
    const timeline = intervals(events);
    const previous = timeline.find(item => item.id === data.previousId);
    if (correcting && (!previous || (previous.value === null) !== !data.value)) conflict('Revisa la entrada que quieres corregir.');
    if (timeline.some(item => item !== previous && item.validFrom === data.validFrom))
      conflict('Ya hay una entrada en esa fecha. Corrige el registro o elige otro día.');
    if (data.kind === 'end' && !timeline.some(item => applies(item, data.validFrom))) throw invalid();

    const source = await durableSource(tx, documentId);
    const matches = source.paragraphs.filter(block => block.blockId === data.blockId);
    const block = matches[0];
    if (source.revision !== data.expectedContentRevision || (page.contentRevision && page.contentRevision !== source.revision) ||
      matches.length !== 1 || block.blockHash !== data.blockHash) conflict('El párrafo cambió. Revisa la fuente guardada.');
    const quote = block.text.slice(data.quoteStart, data.quoteStart + data.quote.length);
    if (quote !== data.quote || !validText(quote)) throw new AppError('invalid_quote', 'La cita debe coincidir con el párrafo guardado.', 400);

    const timeZone = await workspaceZone(tx, page.workspaceId);
    const recordedAt = new Date();
    if (data.validFrom > civilDay(recordedAt, timeZone) && !data.scheduled) throw invalid();
    const topicId = topic?.id ?? randomUUID();
    if (!topic) await tx.insert(temporalTopics).values({ id: topicId, documentId, name: data.name!.replace(/\s+/g, ' '), normalized });
    const id = randomUUID();
    const [saved] = await tx.insert(temporalEvents).values({
      id, documentId, topicId, revision: revision + 1, kind: data.kind, entryId: previous?.entryId ?? id,
      previousId: previous?.id, value: data.value, reason: data.reason, validFrom: data.validFrom, validUntil: data.validUntil,
      recordedAt, timeZone, authorId: actor.userId, blockId: block.blockId, blockHash: block.blockHash,
      sectionId: block.sectionId, contentRevision: source.revision, quote, quoteStart: data.quoteStart,
      operationId: data.operationId, fingerprint,
    }).returning();
    return receipt(saved);
  });
}
