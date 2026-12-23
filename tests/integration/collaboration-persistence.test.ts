import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { SignJWT } from 'jose';
import * as schema from '../../packages/db/src/schema';
import { createDocument, editDocument, readDocument } from '../../packages/editor/src';
import type { Identity } from '../../apps/collab/src/auth';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => {
  const actual = await importActual<typeof import('../../packages/db/src/index')>();
  return { ...actual, getDb: () => store.db };
});
import { authorize, verifyToken } from '../../apps/collab/src/auth';
import { cloneDocument, loadDocument, persistUpdate, replayOperation, snapshotDocument } from '../../apps/collab/src/persistence';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
const userId = randomUUID(); const readerId = randomUUID(); const workspaceId = randomUUID();

function identity(documentId: string, reader = false): Identity {
  return { userId: reader ? readerId : userId, documentId, workspaceId, name: 'Prueba', color: '#687ca0', role: reader ? 'reader' : 'admin', expiresAt: Date.now() / 1000 + 300 };
}

async function fixture() {
  const id = randomUUID();
  const document = createDocument('# Historia\n\nOriginal');
  await database.insert(schema.documents).values({ id, workspaceId, title: 'Prueba', createdBy: userId });
  await snapshotDocument(id, document, 'initial', identity(id));
  return { id, document, actor: identity(id) };
}

function change(document: Y.Doc, markdown: string) {
  const next = cloneDocument(document);
  editDocument(next, readDocument(next).revision, markdown);
  return { next, update: Y.encodeStateAsUpdate(next, Y.encodeStateVector(document)) };
}

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  }
  await database.insert(schema.user).values([
    { id: userId, email: `${userId}@example.invalid`, name: 'Administrador' },
    { id: readerId, email: `${readerId}@example.invalid`, name: 'Lector' },
  ]);
  await database.insert(schema.workspaces).values({ id: workspaceId, name: 'Prueba de persistencia', createdBy: userId });
  await database.insert(schema.workspaceMembers).values([
    { workspaceId, userId, role: 'admin' }, { workspaceId, userId: readerId, role: 'reader' },
  ]);
});
afterAll(async () => { await postgres.close(); });

describe('collaboration persistence against PostgreSQL WASM', () => {
  it('commits the durable log and search projection before the live document is changed', async () => {
    const { id, document, actor } = await fixture();
    const { next, update } = change(document, '# Historia\n\nConfirmado');
    await persistUpdate(actor, update, next);
    expect(readDocument(document).markdown).toContain('Original');
    const recovered = await loadDocument(id);
    expect(readDocument(recovered)).toEqual(readDocument(next));
    const [row] = await database.select().from(schema.documents).where(eq(schema.documents.id, id));
    expect(row!.searchText).toContain('Confirmado');
    Y.applyUpdate(document, update);
    expect(readDocument(document)).toEqual(readDocument(recovered));
    document.destroy(); next.destroy(); recovered.destroy();
  });

  it('retains historical snapshots, compacts the log and replays updates newer than the snapshot', async () => {
    const { id, document, actor } = await fixture();
    const first = change(document, '# Historia\n\nVersión dos');
    await persistUpdate(actor, first.update, first.next); Y.applyUpdate(document, first.update);
    await snapshotDocument(id, document, 'manual', actor);
    expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, id))).toHaveLength(0);
    expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, id))).toHaveLength(2);
    const second = change(document, '# Historia\n\nVersión tres');
    await persistUpdate(actor, second.update, second.next);
    const recovered = await loadDocument(id);
    expect(readDocument(recovered).markdown).toContain('Versión tres');
    const historical = await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, id));
    expect(historical.some(row => row.markdown.includes('Original'))).toBe(true);
    document.destroy(); first.next.destroy(); second.next.destroy(); recovered.destroy();
  });

  it('rolls back update, projection and operation together when an operation ID conflicts', async () => {
    const { id, document, actor } = await fixture();
    const operationId = randomUUID();
    const original = readDocument(document);
    await database.insert(schema.operations).values({ id: operationId, documentId: id, userId, kind: 'edit', fingerprint: 'original', result: JSON.stringify(original) });
    const { next, update } = change(document, '# Historia\n\nNo confirmado');
    await expect(persistUpdate(actor, update, next, { id: operationId, kind: 'edit', fingerprint: 'different', result: readDocument(next) })).rejects.toThrow();
    const recovered = await loadDocument(id);
    expect(readDocument(recovered)).toEqual(original);
    expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, id))).toHaveLength(0);
    const [row] = await database.select().from(schema.documents).where(eq(schema.documents.id, id));
    expect(row!.searchText).not.toContain('No confirmado');
    await expect(replayOperation(actor, operationId, 'edit', 'original')).resolves.toEqual(original);
    await expect(replayOperation(actor, operationId, 'edit', 'different')).rejects.toMatchObject({ status: 409 });
    document.destroy(); next.destroy(); recovered.destroy();
  });

  it('rejects a valid administrator token for a folder before creating any collaborative data', async () => {
    const id = randomUUID();
    await database.insert(schema.documents).values({ id, workspaceId, title: 'Solo una carpeta', createdBy: userId, kind: 'folder' });
    const document = createDocument('# Contenido fabricado\n\nNo debe persistirse.');
    const previousSecret = process.env.COLLABORATION_SECRET;
    process.env.COLLABORATION_SECRET = 'disposable_folder_token_secret_123456789012345678901234567890';
    try {
      const token = await new SignJWT({ documentId: id, workspaceId, role: 'admin', name: 'Administrador', color: '#687ca0' })
        .setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setAudience('amate-collab').setIssuedAt().setExpirationTime('60s')
        .sign(new TextEncoder().encode(process.env.COLLABORATION_SECRET));
      const actor = await verifyToken(token, id);
      expect(actor.role).toBe('admin');
      await expect(authorize(actor)).rejects.toMatchObject({ status: 403 });
      await expect(authorize(actor, true)).rejects.toMatchObject({ status: 403 });
      await expect(persistUpdate(actor, Y.encodeStateAsUpdate(document), document)).rejects.toMatchObject({ status: 403 });
      expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, id))).toHaveLength(0);
      expect(await database.select().from(schema.documentSnapshots).where(eq(schema.documentSnapshots.documentId, id))).toHaveLength(0);
      const [row] = await database.select().from(schema.documents).where(eq(schema.documents.id, id));
      expect(row).toMatchObject({ kind: 'folder', searchText: '', revision: 0 });
    } finally {
      if (previousSecret === undefined) delete process.env.COLLABORATION_SECRET;
      else process.env.COLLABORATION_SECRET = previousSecret;
      document.destroy();
    }
  });

  it('authorizes a person outside the workspace through a share on an ancestor, until it is withdrawn', async () => {
    const guestId = randomUUID(); const folderId = randomUUID();
    await database.insert(schema.user).values({ id: guestId, email: `${guestId}@example.invalid`, name: 'Invitada' });
    await database.insert(schema.documents).values({ id: folderId, workspaceId, title: 'Carpeta compartida', createdBy: userId, kind: 'folder' });
    const { id, document } = await fixture();
    const other = await fixture();
    await database.update(schema.documents).set({ parentId: folderId }).where(eq(schema.documents.id, id));
    const guest = (documentId: string): Identity => ({ ...identity(documentId), userId: guestId, role: 'viewer' });
    const { next, update } = change(document, '# Historia\n\nEscrito por una invitada');
    try {
      await expect(authorize(guest(id))).rejects.toMatchObject({ status: 403 });
      const shareId = randomUUID();
      await database.insert(schema.documentShares).values({ id: shareId, documentId: folderId, workspaceId, email: `${guestId}@example.invalid`, userId: guestId, role: 'reader' });
      // The database decides the role; the one claimed by the token is ignored.
      await expect(authorize(guest(id))).resolves.toBe('reader');
      await expect(persistUpdate(guest(id), update, next)).rejects.toMatchObject({ status: 403 });
      await expect(authorize(guest(other.id))).rejects.toMatchObject({ status: 403 });
      await expect(authorize(guest(folderId))).rejects.toMatchObject({ status: 403 });
      await database.update(schema.documentShares).set({ role: 'editor' }).where(eq(schema.documentShares.id, shareId));
      await persistUpdate(guest(id), update, next);
      const [row] = await database.select().from(schema.documents).where(eq(schema.documents.id, id));
      expect(row!.searchText).toContain('Escrito por una invitada');
      await expect(persistUpdate(guest(other.id), update, next)).rejects.toMatchObject({ status: 403 });
      // Moving the page out of the shared folder withdraws what it inherited.
      await database.update(schema.documents).set({ parentId: null }).where(eq(schema.documents.id, id));
      await expect(authorize(guest(id))).rejects.toMatchObject({ status: 403 });
      await database.update(schema.documents).set({ parentId: folderId }).where(eq(schema.documents.id, id));
      await database.delete(schema.documentShares).where(eq(schema.documentShares.id, shareId));
      await expect(persistUpdate(guest(id), update, next)).rejects.toMatchObject({ status: 403 });
    } finally { document.destroy(); next.destroy(); other.document.destroy(); }
  });

  it('enforces current roles and revocation inside the persistence transaction', async () => {
    const { id, document, actor } = await fixture();
    const { next, update } = change(document, '# Historia\n\nProhibido');
    await expect(authorize(identity(id, true), true)).rejects.toMatchObject({ status: 403 });
    await expect(persistUpdate(identity(id, true), update, next)).rejects.toMatchObject({ status: 403 });
    await database.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userId));
    try {
      await expect(persistUpdate(actor, update, next)).rejects.toMatchObject({ status: 403 });
      expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, id))).toHaveLength(0);
    } finally {
      await database.insert(schema.workspaceMembers).values({ workspaceId, userId, role: 'admin' });
      document.destroy(); next.destroy();
    }
  });
});
