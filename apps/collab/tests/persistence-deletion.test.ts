import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument } from '@amate/editor';
import * as schema from '../../../packages/db/src/schema';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => ({
  ...await importActual<typeof import('@amate/db')>(), getDb: () => store.db,
}));
import { snapshotDocument } from '../src/persistence';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  }
}, 30_000);
beforeEach(async () => {
  await postgres.exec('ALTER TABLE document_snapshots DROP CONSTRAINT IF EXISTS reject_new_snapshot; TRUNCATE "user" CASCADE');
});
afterAll(async () => { await postgres.close(); });

async function documentFixture() {
  const userId = randomUUID(); const workspaceId = randomUUID(); const documentId = randomUUID();
  await database.insert(schema.user).values({ id: userId, name: 'Ana', email: `${userId}@example.test` });
  await database.insert(schema.workspaces).values({ id: workspaceId, name: 'Equipo', createdBy: userId });
  await database.insert(schema.workspaceMembers).values({ workspaceId, userId, role: 'admin' });
  await database.insert(schema.documents).values({ id: documentId, workspaceId, title: 'Documento', createdBy: userId });
  return { userId, workspaceId, documentId };
}

describe('Snapshots tras eliminar permanentemente un espacio', () => {
  it('ignora el último snapshot de desconexión sin recrear un documento ya eliminado', async () => {
    const { workspaceId, documentId } = await documentFixture();
    const document = createDocument('# Documento\n\nContenido confirmado.');
    try {
      const saved = await snapshotDocument(documentId, document, 'automatic');
      expect(saved).toMatchObject({ id: expect.any(String), revision: expect.any(String) });
      expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, documentId))).toHaveLength(1);

      await database.delete(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
      await expect(snapshotDocument(documentId, document, 'disconnect')).resolves.toBeNull();
      expect(await database.select().from(schema.documents).where(eq(schema.documents.id, documentId))).toEqual([]);
      expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, documentId))).toEqual([]);
      expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, documentId))).toEqual([]);
    } finally { document.destroy(); }
  });

  it('omite la desconexión tardía de una página purgada que conserva su fila de contabilidad', async () => {
    const { documentId } = await documentFixture();
    const doc = createDocument('Texto irrecuperable');
    try {
      await snapshotDocument(documentId, doc, 'manual');
      await database.update(schema.documents).set({ deletedAt: new Date(), purgedAt: new Date() }).where(eq(schema.documents.id, documentId));
      expect(await snapshotDocument(documentId, doc, 'disconnect')).toBeNull();
      expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, documentId))).toEqual([]);
    } finally { doc.destroy(); }
  });

  it('continúa rechazando solicitudes autenticadas cuando se ha eliminado su acceso', async () => {
    const { userId, workspaceId, documentId } = await documentFixture();
    const document = createDocument('Contenido');
    try {
      await database.delete(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
      await expect(snapshotDocument(documentId, document, 'manual', {
        userId, workspaceId, documentId, role: 'admin', name: 'Ana', color: '#42614d', expiresAt: Date.now() / 1000 + 60,
      })).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    } finally { document.destroy(); }
  });

  it('no oculta fallos de persistencia de documentos que siguen existiendo', async () => {
    const { documentId } = await documentFixture();
    const document = createDocument('Contenido que no pudo guardarse');
    try {
      // A real PostgreSQL write failure must not be mistaken for a deleted document.
      await postgres.exec('ALTER TABLE document_snapshots ADD CONSTRAINT reject_new_snapshot CHECK (false)');
      await expect(snapshotDocument(documentId, document, 'automatic')).rejects.toMatchObject({ cause: { code: '23514' } });
      expect(await database.select().from(schema.documents).where(eq(schema.documents.id, documentId))).toHaveLength(1);
      expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, documentId))).toEqual([]);
    } finally { document.destroy(); }
  });
});
