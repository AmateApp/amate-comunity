import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';
import { createDocument, readDocument } from '@amate/editor';
import { encodeStateAsUpdate } from 'yjs';
import { service } from '../service';
import { sourceOptions } from '../temporal/source';
import { confirmTemporal } from '../temporal/commands';
import { queryTemporal, temporalEvidence, temporalQuery } from '../temporal/query';
import { dayBoundary, day, instant, temporalCut } from '../temporal/calendar';
import { syncWorkspace } from '../knowledge';
import { setEmbedder } from '../knowledge/embeddings';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => ({ ...await importActual<typeof import('@amate/db')>(), getDb: () => store.db }));
const postgres = new PGlite();
const db = drizzle(postgres, { schema });
store.db = db;
const human = { userId: randomUUID() };
const guest = { userId: randomUUID() };
const viewer = { userId: randomUUID() };
const zone = 'America/Mexico_City';
const concept = 'Plazo de pago';
const text = (days: number) => `El plazo de pago es de ${days} días.`;
const title = 'Condiciones de Cliente A';
let workspaceId: string;
const at = (date: string) => date + 'T16:00:00.000Z';
const when = (date: string) => vi.setSystemTime(new Date(at(date)));
beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort())
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  for (const actor of [human, guest, viewer]) await db.insert(schema.user).values({ id: actor.userId, name: 'Eva', email: actor.userId + '@example.test' });
  vi.useFakeTimers({ toFake: ['Date'] });
  when('2026-09-01');
  workspaceId = (await service.createWorkspace(human, 'Pruebas')).id;
  await db.update(schema.workspaces).set({ formats: { locale: 'es', timeZone: zone, weekStart: 1 } }).where(eq(schema.workspaces.id, workspaceId));
  await db.insert(schema.workspaceMembers).values({ workspaceId, userId: viewer.userId, role: 'viewer' });
  setEmbedder(null);
});
beforeEach(() => { when('2027-01-09'); });
afterAll(async () => { vi.useRealTimers(); setEmbedder(undefined); await postgres.close(); });

const page = (parentId?: string) => service.createDocument(human, { workspaceId, title, parentId, markdown: '# Acuerdo\n\n' + text(30) + '\n\n```amate\nstatus:: draft\n```' });
async function replace(id: string, markdown: string) {
  const doc = createDocument(markdown);
  const view = readDocument(doc);
  await db.delete(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, id));
  await db.insert(schema.documentSnapshots).values({ id: randomUUID(), documentId: id, state: Buffer.from(encodeStateAsUpdate(doc)),
    revision: view.revision, markdown: view.markdown, reason: 'manual' });
  await db.update(schema.documents).set({ contentRevision: view.revision, searchText: markdown }).where(eq(schema.documents.id, id));
  doc.destroy();
}
async function draft(documentId: string, validFrom = '2026-10-01') {
  const { revision, paragraphs } = await sourceOptions(human, documentId, {});
  const { text, blockId, blockHash } = paragraphs[0];
  return { name: concept, kind: 'set', expectedTopicRevision: 0, operationId: randomUUID(), validFrom, value: '30 días',
    expectedContentRevision: revision, blockId, blockHash, quote: text, quoteStart: 0 };
}

it('reconstructs 30/15/20, with original evidence and no future endpoint at an early cutoff', async () => {
  when('2026-10-01');
  const { id } = await page();
  const first = await draft(id);
  const a = await confirmTemporal(human, id, first);
  expect(a.recordedAt).toBe(at('2026-10-01'));
  when('2026-11-12');
  await replace(id, text(15));
  const second = { ...await draft(id, '2026-11-01'), name: undefined, topicId: a.topicId, expectedTopicRevision: 1, value: '15 días' };
  const b = await confirmTemporal(human, id, second);
  when('2026-11-20');
  await replace(id, text(20));
  const third = { ...await draft(id, '2026-11-01'), name: undefined, topicId: a.topicId, expectedTopicRevision: 2,
    kind: 'correct', reason: 'Error de captura', previousId: b.eventId, value: '20 días' };
  const c = await confirmTemporal(human, id, third);
  expect(c.entryId).toBe(b.entryId);
  expect(await confirmTemporal(human, id, first)).toEqual(a);
  when('2026-11-25');
  const input = { workspaceId, documentId: id, query: 'plazo DE pago', validAt: '2026-11-05' };
  expect((await queryTemporal(human, { ...input, knownAt: at('2026-09-30') })).results).toEqual([]);
  for (const [cut, days, event] of [['05',30,a],['15',15,b],['21',20,c]] as const) {
    const knownAt = at('2026-11-' + cut);
    const result = await queryTemporal(human, { ...input, knownAt });
    expect(result.results[0].entries[0]).toMatchObject({ eventId: event.eventId, value: days + ' días', quote: text(days), author: 'Eva',
      recordedAt: event.recordedAt, until: null, link: expect.stringContaining('temporalEvent=' + event.eventId) });
    if (days !== 20) expect(JSON.stringify(result)).not.toContain('Error de captura');
    const october = await queryTemporal(human, { ...input, validAt: '2026-10-31', knownAt });
    expect(october.results[0].entries[0]).toMatchObject({ value: '30 días', until: cut === '05' ? null : '2026-11-01' });
  }
  expect((await queryTemporal(human, { ...input, query: '30 dias' })).results).toEqual([]);
  expect((await queryTemporal(human, { ...input, validAt: '2026-11-01' })).results[0].entries[0].eventId).toBe(c.eventId);
  expect(await temporalEvidence(human, id, { eventId: b.eventId })).toMatchObject({ source: 'missing', event: { quote: text(15) } });
  await expect(temporalEvidence(human, id, { eventId: c.eventId, knownAt: at('2026-11-15') })).rejects.toMatchObject({ status: 404 });
  await replace(id, 'Texto contradictorio.');
  await db.update(schema.documents).set({ title: 'Contrato renombrado' }).where(eq(schema.documents.id, id));
  await syncWorkspace(workspaceId);
  await db.delete(schema.knowledgeDocuments).where(eq(schema.knowledgeDocuments.documentId, id));
  await syncWorkspace(workspaceId);
  expect((await queryTemporal(human, input)).results[0].entries[0]).toMatchObject({ quote: text(20), previousId: b.eventId });
});

it('uses local day boundaries and validates instants and dates', () => {
  expect(dayBoundary('2026-03-08', 'America/New_York') - dayBoundary('2026-03-07', 'America/New_York')).toBe(23 * 3600000);
  expect(dayBoundary('2026-11-01', 'America/New_York') - dayBoundary('2026-10-31', 'America/New_York')).toBe(25 * 3600000);
  expect(temporalCut({}, zone, new Date('2026-11-06T05:59:59Z')).validAt).toBe('2026-11-05');
  expect(temporalCut({ knownThrough: '2026-11-05' }, zone, new Date('2026-12-01')).knownAt).toBe('2026-11-06T05:59:59.999Z');
  expect(day.safeParse('2026-02-29').success).toBe(false);
  expect(instant.safeParse('2026-01-01T12:00:00+18:00').success).toBe(false);
  expect(temporalQuery.safeParse({ workspaceId, knownAt: '2026-11-01T00:00' }).success).toBe(false);
});

it('orders effective days before paging, moves a correction and leaves gaps after an end', async () => {
  when('2026-11-25');
  const { id } = await page();
  const data = await draft(id);
  const first = await confirmTemporal(human, id, data);
  const next = { ...data, name: undefined, topicId: first.topicId, expectedTopicRevision: 1, validFrom: '2026-12-01',
    validUntil: '2026-12-21', value: '10 días', operationId: randomUUID() };
  await expect(confirmTemporal(human, id, next)).rejects.toMatchObject({ status: 400 });
  await confirmTemporal(human, id, { ...next, scheduled: true });
  const middle = { ...next, operationId: randomUUID(), validFrom: '2026-11-10', expectedTopicRevision: 2, validUntil: undefined, value: '18 días' };
  const b = await confirmTemporal(human, id, middle);
  await confirmTemporal(human, id, { ...middle, operationId: randomUUID(), validFrom: '2026-11-09', expectedTopicRevision: 3,
    kind: 'correct', previousId: b.eventId, reason: 'Día correcto' });
  await confirmTemporal(human, id, { ...middle, operationId: randomUUID(), validFrom: '2026-11-20', expectedTopicRevision: 4, kind: 'end', value: undefined });
  const input = { workspaceId, topicId: first.topicId };
  for (const validAt of ['2026-09-20','2026-11-20','2026-12-21']) {
    expect((await queryTemporal(human, { ...input, validAt })).status).toBe('no_record');
  }
  const list = { ...input, mode: 'timeline', limit: 2 };
  const result = await queryTemporal(human, list);
  expect(result.results[0].entries.map(e => e.until)).toEqual(['2026-11-09','2026-11-20']);
  when('2027-01-09');
  const more = await queryTemporal(human, { ...list, cursor: result.nextCursor });
  expect(more.knownAt).toBe(result.knownAt);
  expect(more.results[0].entries.map(e => e.kind)).toEqual(['end', 'set']);
  expect(more.results[0].entries[1]).toMatchObject({ scheduled: true, until: '2026-12-21' });
  await expect(queryTemporal(human, { ...list, query: 'otro', cursor: result.nextCursor })).rejects.toMatchObject({ status: 400 });
});

it('guards evidence, ownership, retries, topic revision and collisions', async () => {
  const { id } = await page();
  const data = await draft(id);
  expect((await sourceOptions(human, id, {})).paragraphs).toHaveLength(1);
  for (const forged of [{ quote: 'Inventado' }, { authorId: viewer.userId }, { recordedAt: new Date().toISOString() }, { validUntil: data.validFrom }])
    await expect(confirmTemporal(human, id, { ...data, ...forged })).rejects.toMatchObject({ status: 400 });
  await expect(confirmTemporal({ ...human, allowedWorkspaceIds: [workspaceId] }, id, data)).rejects.toMatchObject({ status: 403 });
  const first = await confirmTemporal(human, id, data);
  await expect(confirmTemporal(human, id, { ...data, value: 'otro' })).rejects.toMatchObject({ status: 409 });
  await expect(confirmTemporal(human, id, { ...data, operationId: randomUUID(), name: ' PLAZO    de Pago ' })).rejects.toMatchObject({ status: 409 });
  const change = { ...data, operationId: randomUUID(), name: undefined, topicId: first.topicId, expectedTopicRevision: 1 };
  await expect(confirmTemporal(human, id, change)).rejects.toMatchObject({ status: 409 });
  await expect(confirmTemporal(human, id, { ...change, validFrom: '2026-10-02', expectedTopicRevision: 0 })).rejects.toMatchObject({ status: 409 });
  await replace(id, 'Cambio concurrente');
  await expect(confirmTemporal(human, id, { ...change, validFrom: '2026-10-02' })).rejects.toMatchObject({ status: 409 });
});

it('filters before aggregation, rechecks inherited access, and erases the history only at purge', async () => {
  const hidden = await page();
  await confirmTemporal(human, hidden.id, await draft(hidden.id));
  const folder = await service.createDocument(human, { workspaceId, title: 'Carpeta', kind: 'folder' });
  const { id } = await page(folder.id);
  const input = { workspaceId, query: concept };
  const data = await draft(id);
  const event = await confirmTemporal(human, id, { ...data, value: 'Otro' });
  expect(await queryTemporal(human, input)).toMatchObject({ ambiguous: true, discrepancy: true });
  await expect(queryTemporal(viewer, input)).rejects.toMatchObject({ status: 403 });
  const share = randomUUID();
  await db.insert(schema.documentShares).values({ id: share, workspaceId, documentId: folder.id, userId: guest.userId, email: 'guest@example.test', role: 'reader' });
  const allowed = await queryTemporal(guest, input);
  expect(allowed).toMatchObject({ ambiguous: false, discrepancy: false, nextCursor: null, results: [{ documentId: id }] });
  expect((await queryTemporal(human, { workspaceId, folderId: folder.id })).results).toEqual(allowed.results);
  await expect(confirmTemporal(guest, id, data)).rejects.toMatchObject({ status: 403 });
  await db.delete(schema.documentShares).where(eq(schema.documentShares.id, share));
  await expect(temporalEvidence(guest, id, { eventId: event.eventId })).rejects.toMatchObject({ status: 404 });
  await expect(queryTemporal({ ...human, allowedWorkspaceIds: [randomUUID()] }, input)).rejects.toMatchObject({ status: 404 });
  await db.update(schema.documents).set({ deletedAt: new Date() }).where(eq(schema.documents.id, id));
  await expect(temporalEvidence(human, id, { eventId: event.eventId })).rejects.toMatchObject({ status: 404 });
  await db.update(schema.documents).set({ deletedAt: null }).where(eq(schema.documents.id, id));
  expect((await temporalEvidence(human, id, { eventId: event.eventId })).source).toBe('unchanged');
  await db.update(schema.documents).set({ deletedAt: new Date(), purgedAt: new Date() }).where(eq(schema.documents.id, id));
  expect(await db.select().from(schema.temporalEvents).where(eq(schema.temporalEvents.documentId, id))).toEqual([]);
  expect(await db.select().from(schema.temporalTopics).where(eq(schema.temporalTopics.documentId, id))).toEqual([]);
});

it('searches workspace decisions by effective month without including amendments that began outside it', async () => {
  const { id } = await page();
  const base = await draft(id, '2026-03-25');
  const receipt = await confirmTemporal(human, id, base);
  const change = { ...base, name: undefined, topicId: receipt.topicId, expectedTopicRevision: 1,
    value: 'Abril', validFrom: '2026-04-01', operationId: randomUUID() };
  await confirmTemporal(human, id, change);
  const dates = { workspaceId, mode: 'timeline', startsFrom: '2026-03-01', startsBefore: '2026-04-01' };
  const pageOfMarch = await queryTemporal(human, dates);
  expect(pageOfMarch.results).toMatchObject([{ documentId: id, entries: [{ eventId: receipt.eventId, until: '2026-04-01' }] }]);
  await expect(queryTemporal(human, { ...dates, startsBefore: '2030-01-01' })).rejects.toMatchObject({ status: 400 });
  await expect(queryTemporal(human, { workspaceId })).rejects.toMatchObject({ status: 400 });
  await expect(queryTemporal(human, { workspaceId, documentId: id, knownAt: at('2026-10-01'), knownThrough: '2026-10-05' })).rejects.toMatchObject({ status: 400 });
});

it('keeps payloads bounded, bills only retained text, and supports nullable authors after account deletion', async () => {
  const { id } = await page();
  const member = { userId: randomUUID() };
  await db.insert(schema.user).values({ id: member.userId, name: 'Editora', email: member.userId + '@example.test' });
  await db.insert(schema.workspaceMembers).values({ workspaceId, userId: member.userId, role: 'editor' });
  const size = async () => Number((await postgres.query<{ used_bytes: string }>('select used_bytes from support_storage where workspace_id=$1', [workspaceId])).rows[0].used_bytes);
  const before = await size();
  const [original] = await db.select().from(schema.documents).where(eq(schema.documents.id, id));
  const base = await draft(id);
  let expected = before;
  for (let i = 0; i < 15; i++) {
    const data = { ...base, operationId: randomUUID(), name: 'Descuento ' + i, value: 'á'.repeat(500), reason: 'x'.repeat(500) };
    await confirmTemporal(member, id, data);
    expected += Buffer.byteLength(data.name + data.value + data.reason + data.quote);
  }
  expect(await size()).toBe(expected);
  await db.delete(schema.user).where(eq(schema.user.id, member.userId));
  expect(await size()).toBe(expected);
  const filters = { workspaceId, documentId: id, limit: 40 };
  const result = await queryTemporal(human, filters);
  expect(result.hasMore).toBe(true);
  expect(JSON.stringify(result).length).toBeLessThan(24000);
  expect(result.results[0].entries[0].author).toBeNull();
  const page2 = await queryTemporal(human, { ...filters, cursor: result.nextCursor });
  expect(new Set([...result.results, ...page2.results].map(item => item.topicId)).size).toBe(15);
  await db.update(schema.documents).set({ deletedAt: new Date(), purgedAt: new Date() }).where(eq(schema.documents.id, id));
  expect(await size()).toBe(before - Buffer.byteLength(original.title + original.searchText));
});

it('rejects private memory, folders, portable files and stale grants even at historical cutoffs', async () => {
  const { id } = await page();
  const { topicId } = await confirmTemporal(human, id, await draft(id));
  const folder = await service.createDocument(human, { workspaceId, title: 'Origen', kind: 'folder' });
  const skill = await service.createDocument(human, { workspaceId, title: 'SKILL.md', fileFormat: 'markdown', markdown: 'No incluir' });
  const [memory] = (await db.select().from(schema.documents).where(eq(schema.documents.workspaceId, workspaceId))).filter(row => row.scribaMemoryEntry === 'notes');
  for (const item of [folder, skill, memory]) {
    await expect(queryTemporal(human, { workspaceId, documentId: item.id })).rejects.toMatchObject({ status: 404 });
  }
  await expect(queryTemporal({ ...human, agentClientId: 'revoked', allowedWorkspaceIds: [workspaceId] },
    { workspaceId, topicId })).rejects.toMatchObject({ status: 404 });
  const different = await service.createWorkspace(human, 'Diferente');
  expect((await queryTemporal(human, { workspaceId: different.id, topicId })).results).toEqual([]);
});

it('preserves the recorded zone and evidence if the reference zone changes and the Y.Doc is unreadable', async () => {
  const { id } = await page();
  const data = await draft(id);
  const saved = await confirmTemporal(human, id, data);
  await db.update(schema.workspaces).set({ formats: { locale: 'en', timeZone: 'Asia/Tokyo', weekStart: 0 } }).where(eq(schema.workspaces.id, workspaceId));
  try {
    const result = await queryTemporal(human, { workspaceId, topicId: saved.topicId });
    expect(result.timeZone).toBe('Asia/Tokyo');
    expect(result.results[0].entries[0].timeZone).toBe(zone);
    await db.delete(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, id));
    expect(await temporalEvidence(human, id, { eventId: saved.eventId })).toMatchObject({ event: { quote: data.quote }, source: 'unavailable' });
    await expect(confirmTemporal(human, id, { ...data, operationId: randomUUID(), name: 'Otra' })).rejects.toMatchObject({ status: 409 });
    expect((await queryTemporal(human, { workspaceId, documentId: id })).results).toHaveLength(1);
  } finally { await db.update(schema.workspaces).set({ formats: { locale: 'es', timeZone: zone, weekStart: 1 } }).where(eq(schema.workspaces.id, workspaceId)); }
});

it('distinguishes decisions, follow-up cutoffs and editing activity', async () => {
  const { temporalQuestion, ambiguousDay } = await import('../scriba/temporal');
  expect(temporalQuestion('¿Qué decisión se tomó en marzo?')).toBe(true);
  expect(temporalQuestion('¿Qué política regía ayer?')).toBe(true);
  expect(temporalQuestion('¿Quién editó ayer?')).toBe(false);
  expect(temporalQuestion('¿Y en septiembre?', true)).toBe(true);
  expect(temporalQuestion('¿Y al cierre del 15 de noviembre?', true)).toBe(true);
  expect(temporalQuestion('¿Y quiénes tienen acceso?', true)).toBe(false);
  expect(temporalQuestion('Por favor, actualiza las fechas de vigencia')).toBe(false);
  expect(temporalQuestion('What was on record on November 5?')).toBe(true);
  expect(ambiguousDay('¿Qué aplicaba el 11/05/2026?')).toBe(true);
  expect(ambiguousDay('¿Qué aplicaba el 2026-11-05?')).toBe(false);
});
