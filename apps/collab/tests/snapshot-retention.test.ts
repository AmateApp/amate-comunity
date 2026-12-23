import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, readDocument } from '@amate/editor';
import * as Y from 'yjs';
import * as schema from '../../../packages/db/src/schema';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => ({
  ...await importActual<typeof import('@amate/db')>(), getDb: () => store.db,
}));
import { loadDocument, snapshotDocument } from '../src/persistence';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
const DAY = 86_400_000;

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  }
}, 30_000);
beforeEach(async () => { await postgres.exec('TRUNCATE "user" CASCADE'); });
afterAll(async () => { await postgres.close(); });

async function documentFixture() {
  const userId = randomUUID(); const workspaceId = randomUUID(); const documentId = randomUUID();
  await database.insert(schema.user).values({ id: userId, name: 'Ana', email: `${userId}@example.test` });
  await database.insert(schema.workspaces).values({ id: workspaceId, name: 'Equipo', createdBy: userId });
  await database.insert(schema.workspaceMembers).values({ workspaceId, userId, role: 'admin' });
  await database.insert(schema.documents).values({ id: documentId, workspaceId, title: 'Documento', createdBy: userId });
  return documentId;
}

async function oldSnapshot(documentId: string, id: string, ageMs: number, reason: string) {
  const document = createDocument(`Versión ${id}`);
  await database.insert(schema.documentSnapshots).values({
    id, documentId, state: Buffer.from(Y.encodeStateAsUpdate(document)), revision: id, markdown: `Versión ${id}\n`,
    reason, createdAt: new Date(Date.now() - ageMs),
  });
  document.destroy();
}

const snapshotIds = async (documentId: string) => (await database.select({ id: schema.documentSnapshots.id })
  .from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, documentId))
  .orderBy(asc(schema.documentSnapshots.id))).map(row => row.id);

it.each([
  ['guide', 'Cómo funciona la memoria', 'Scriba lee «Mis recuerdos».', 'Ambar lee «Mis recuerdos».'],
  ['guide', 'How memory works', 'Scriba reads “My notes”.', 'Amber reads “My notes”.'],
  ['notes', 'Mis recuerdos', 'Scriba lee «Mis recuerdos».', 'Scriba lee «Mis recuerdos».'],
  [null, 'How memory works', 'Scriba reads “My notes”.', 'Scriba reads “My notes”.'],
] as const)('actualiza solo la guía privada de fábrica (%s, %s)', async (entry, title, before, after) => {
  const documentId = await documentFixture();
  const [page] = await database.select().from(schema.documents).where(eq(schema.documents.id, documentId));
  await database.update(schema.documents).set({ title, searchText: before, publication: 'private',
    scribaMemoryOwner: entry ? page.createdBy : null, scribaMemoryEntry: entry }).where(eq(schema.documents.id, documentId));
  const original = createDocument(before);
  try { await snapshotDocument(documentId, original, 'created'); } finally { original.destroy(); }
  for (let load = 0; load < 2; load++) {
    const current = await loadDocument(documentId, { refreshMemoryGuide: true });
    try { expect(readDocument(current).markdown.trim()).toBe(after); } finally { current.destroy(); }
  }
  const history = await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, documentId));
  expect(history.find(row => row.reason === 'created')?.markdown.trim()).toBe(before);
  expect(history).toHaveLength(entry === 'guide' ? 2 : 1);
});

describe('Poda de snapshots al guardar', () => {
  it('reduce el historial automático antiguo y conserva versiones protegidas y el estado actual', async () => {
    const documentId = await documentFixture();
    // Two automatic snapshots taken the same day, ten days ago, at noon UTC.
    const tenDays = new Date(Date.now() - 10 * DAY); tenDays.setUTCHours(12, 0, 0, 0);
    const age = Date.now() - tenDays.getTime();
    await oldSnapshot(documentId, 'auto-older', age + 3_600_000, 'automatic');
    await oldSnapshot(documentId, 'auto-newer', age, 'disconnect');
    await oldSnapshot(documentId, 'manual', age + 7_200_000, 'manual');
    await oldSnapshot(documentId, 'before-delete', age + 5_400_000, 'before-delete');

    const document = createDocument('# Documento\n\nContenido actual.');
    try {
      const saved = await snapshotDocument(documentId, document, 'automatic');
      expect(await snapshotIds(documentId)).toEqual(['auto-newer', 'before-delete', 'manual', saved!.id].sort());
      const loaded = await loadDocument(documentId);
      expect(Y.encodeStateAsUpdate(loaded)).toEqual(Y.encodeStateAsUpdate(document));
      loaded.destroy();
    } finally { document.destroy(); }
  });

  it('protege una versión automática reutilizada antes de eliminar la página', async () => {
    const documentId = await documentFixture();
    const document = createDocument('Contenido sin cambios');
    try {
      const automatic = await snapshotDocument(documentId, document, 'automatic');
      const protectedVersion = await snapshotDocument(documentId, document, 'before-delete');
      expect(protectedVersion!.id).toBe(automatic!.id);
      const [row] = await database.select({ reason: schema.documentSnapshots.reason }).from(schema.documentSnapshots)
        .where(eq(schema.documentSnapshots.id, automatic!.id));
      expect(row.reason).toBe('before-delete');
    } finally { document.destroy(); }
  });
});
