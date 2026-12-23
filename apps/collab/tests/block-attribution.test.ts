import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createDocument, editDocument, getDocumentBlocks, readDocument } from '@amate/editor';
import { recordBlockEdits, resolveBlockEditorActor, type ResolvedBlockEditorActor } from '@amate/db';
import * as schema from '../../../packages/db/src/schema';
import type { Identity } from '../src/auth';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@amate/db', async importActual => ({
  ...await importActual<typeof import('@amate/db')>(), getDb: () => store.db,
}));
import { mutateHighlight } from '../src/highlights';
import { cloneDocument, loadDocument, persistUpdate, snapshotDocument } from '../src/persistence';
import { service } from '../../web/src/lib/service';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;
type AttributionTransaction = Parameters<typeof recordBlockEdits>[0];
type AttributionStore = Parameters<typeof resolveBlockEditorActor>[0];

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  }
}, 30_000);
beforeEach(async () => {
  await postgres.exec('ALTER TABLE document_block_editors DROP CONSTRAINT IF EXISTS reject_block_edits; TRUNCATE "user" CASCADE');
});
afterAll(async () => { await postgres.close(); });

async function fixture() {
  const userId = randomUUID(); const secondId = randomUUID(); const readerId = randomUUID();
  const workspaceId = randomUUID(); const documentId = randomUUID();
  await database.insert(schema.user).values([
    { id: userId, name: 'Ana real', image: 'https://example.test/ana.png', email: `${userId}@example.test` },
    { id: secondId, name: 'Bruno', email: `${secondId}@example.test` },
    { id: readerId, name: 'Lector', email: `${readerId}@example.test` },
  ]);
  await database.insert(schema.workspaces).values({ id: workspaceId, name: 'Equipo', createdBy: userId });
  await database.insert(schema.workspaceMembers).values([
    { workspaceId, userId, role: 'admin' }, { workspaceId, userId: secondId, role: 'editor' }, { workspaceId, userId: readerId, role: 'reader' },
  ]);
  await database.insert(schema.documents).values({ id: documentId, workspaceId, title: 'Documento', createdBy: userId });
  const actor: ResolvedBlockEditorActor = {
    key: `user:${userId}`, kind: 'human', userId, clientId: null, name: 'Ana real', image: 'https://example.test/ana.png',
  };
  const second: ResolvedBlockEditorActor = { key: `user:${secondId}`, kind: 'human', userId: secondId, clientId: null, name: 'Bruno', image: null };
  const identity: Identity = { userId, workspaceId, documentId, role: 'admin', name: 'Nombre falsificado', color: '#42614d', expiresAt: Date.now() / 1000 + 300 };
  return { userId, secondId, readerId, workspaceId, documentId, actor, second, identity };
}

function block(id: string, markdown: string, hash = markdown) { return { id, markdown, hash }; }
async function record(documentId: string, actor: ResolvedBlockEditorActor, before: ReturnType<typeof block>[], after: ReturnType<typeof block>[], sequence: number, at = 1000 + sequence * 1000) {
  await database.transaction(tx => recordBlockEdits(tx as unknown as AttributionTransaction, { documentId, actor, before, after, sequence, now: new Date(at) }));
}
async function rows(documentId: string) {
  return database.select().from(schema.documentBlockEditors).where(eq(schema.documentBlockEditors.documentId, documentId)).orderBy(desc(schema.documentBlockEditors.sequence));
}

describe('durable block authorship', () => {
  it('records actual content or format changes, without inventing editors for existing content or moves', async () => {
    const { documentId, actor } = await fixture();
    const old = [block('one', 'Existente'), block('two', 'Otro bloque')];
    await record(documentId, actor, old, old, 1);
    await record(documentId, actor, old, [old[1], old[0]], 2);
    expect(await rows(documentId)).toEqual([]);

    const formatted = [block('one', 'Existente', 'new-semantic-format'), old[1]];
    await record(documentId, actor, old, formatted, 3);
    expect(await rows(documentId)).toMatchObject([{ blockId: 'one', changeKind: 'format', beforeMarkdown: 'Existente', afterMarkdown: 'Existente' }]);
  });

  it('hides removed blocks while retaining their editors when the same block is restored', async () => {
    const { documentId, actor, second } = await fixture();
    const first = [block('one', 'Original')]; const edited = [block('one', 'Edición de Ana')];
    await record(documentId, actor, first, edited, 1);
    const [originalEditor] = await rows(documentId);

    await record(documentId, second, edited, [], 2);
    expect(await rows(documentId)).toMatchObject([{ id: originalEditor.id, actorKey: actor.key, active: false }]);
    expect(await service.listBlockEditors({ userId: actor.userId }, documentId)).toEqual({ blocks: [] });

    await record(documentId, second, [], edited, 3);
    expect(await rows(documentId)).toMatchObject([
      { actorKey: second.key, active: true },
      { id: originalEditor.id, actorKey: actor.key, active: true },
    ]);
    const summary = await service.listBlockEditors({ userId: actor.userId }, documentId);
    expect(summary.blocks).toHaveLength(1);
    expect(summary.blocks[0].editors.map(editor => editor.actor.key)).toEqual([second.key, actor.key]);

    // Restoring a deleted block is a new action even if its last editor was
    // the same person and less than five seconds elapsed since that edit.
    const changedAgain = [block('one', 'Otro cambio de Bruno')];
    await record(documentId, second, edited, changedAgain, 4, 20_000);
    const [secondEditor] = await rows(documentId);
    expect(secondEditor.beforeMarkdown).toBe('Edición de Ana');
    await record(documentId, second, changedAgain, [], 5, 21_000);
    await record(documentId, second, [], changedAgain, 6, 22_000);
    expect(await rows(documentId)).toMatchObject([
      { id: secondEditor.id, actorKey: second.key, active: true, beforeMarkdown: '', afterMarkdown: 'Otro cambio de Bruno' },
      { id: originalEditor.id, actorKey: actor.key, active: true },
    ]);
  });

  it('keeps one stable row per editor, orders by confirmed edit, and coalesces only uninterrupted bursts', async () => {
    const { documentId, actor, second } = await fixture();
    const initial = [block('one', 'A')]; const first = [block('one', 'AB')]; const next = [block('one', 'ABC')];
    await record(documentId, actor, initial, first, 1);
    const [firstRow] = await rows(documentId);
    await record(documentId, actor, first, next, 2);
    expect(await rows(documentId)).toMatchObject([{ id: firstRow.id, beforeMarkdown: 'A', afterMarkdown: 'ABC', sequence: 2 }]);

    const other = [block('one', 'Texto de Bruno')];
    await record(documentId, second, next, other, 3);
    const final = [block('one', 'Ana después de Bruno')];
    await record(documentId, actor, other, final, 4);
    const latest = await rows(documentId);
    expect(latest).toHaveLength(2);
    expect(latest[0]).toMatchObject({ id: firstRow.id, actorKey: actor.key, beforeMarkdown: 'Texto de Bruno', afterMarkdown: 'Ana después de Bruno' });
    expect(latest[1]).toMatchObject({ actorKey: second.key, beforeMarkdown: 'ABC', afterMarkdown: 'Texto de Bruno' });

    await record(documentId, actor, final, [block('one', 'Nuevo turno tras una pausa')], 5, 20_000);
    expect((await rows(documentId))[0]).toMatchObject({ id: firstRow.id, beforeMarkdown: 'Ana después de Bruno', afterMarkdown: 'Nuevo turno tras una pausa' });
  });

  it('derives human identity from the database and requires current verified OAuth authorization for agents', async () => {
    const { userId, workspaceId } = await fixture();
    const human = await resolveBlockEditorActor(database as unknown as AttributionStore, { userId }, workspaceId);
    expect(human).toMatchObject({ key: `user:${userId}`, kind: 'human', name: 'Ana real', image: 'https://example.test/ana.png' });
    const clientId = 'registered-codex-client';
    await database.insert(schema.oauthClient).values({ id: randomUUID(), clientId, name: 'Codex registrado', icon: 'https://example.test/codex.png', redirectUris: ['https://example.test/callback'] });
    await database.insert(schema.oauthConsent).values({ id: randomUUID(), userId, clientId, scopes: ['documents:read', 'documents:write'], createdAt: new Date(), updatedAt: new Date() });
    await database.insert(schema.oauthWorkspaceGrant).values({ id: randomUUID(), userId, clientId, workspaceIds: [workspaceId] });
    const identity = { userId, agentClientId: clientId };
    const agent = await resolveBlockEditorActor(database as unknown as AttributionStore, identity, workspaceId);
    expect(agent).toMatchObject({ key: `agent:${clientId}:${userId}`, kind: 'agent', name: 'Codex registrado', image: 'https://example.test/codex.png' });
    expect(await resolveBlockEditorActor(database as unknown as AttributionStore, { userId, agentClientId: 'forged-client' }, workspaceId)).toBeUndefined();
    expect(await resolveBlockEditorActor(database as unknown as AttributionStore, identity, randomUUID())).toBeUndefined();
    await database.update(schema.oauthConsent).set({ scopes: ['documents:read'] }).where(eq(schema.oauthConsent.clientId, clientId));
    expect(await resolveBlockEditorActor(database as unknown as AttributionStore, identity, workspaceId)).toBeUndefined();
    await database.update(schema.oauthConsent).set({ scopes: ['documents:read', 'documents:write'] }).where(eq(schema.oauthConsent.clientId, clientId));
    await database.update(schema.oauthClient).set({ disabled: true }).where(eq(schema.oauthClient.clientId, clientId));
    expect(await resolveBlockEditorActor(database as unknown as AttributionStore, identity, workspaceId)).toBeUndefined();
  });

  it('rolls back failed annotation receipts and failed repairs together with content', async () => {
    const { identity, documentId } = await fixture();
    const doc = createDocument('Antes');
    const input = { action: 'create', operationId: randomUUID(), expectedContentRevision: readDocument(doc).revision,
      color: '#F4DF7A', selector: { exact: 'Antes' } };
    await postgres.exec('ALTER TABLE highlight_operations ADD CONSTRAINT fail_receipt CHECK (false)');
    await expect(mutateHighlight(identity, doc, input)).rejects.toThrow();
    expect(await database.select().from(schema.documentHighlights)).toHaveLength(0);
    await postgres.exec('ALTER TABLE highlight_operations DROP CONSTRAINT fail_receipt');
    expect((await mutateHighlight(identity, doc, input)).annotationsRevision).toBe(1);
    const next = cloneDocument(doc);
    editDocument(next, input.expectedContentRevision, 'An tes');
    await postgres.exec('ALTER TABLE document_highlights ADD CONSTRAINT fail_repair CHECK (annotation_revision < 2)');
    await expect(persistUpdate(identity, Y.encodeStateAsUpdate(next, Y.encodeStateVector(doc)), next, undefined, doc)).rejects.toThrow();
    expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, documentId))).toHaveLength(0);
    expect((await database.select().from(schema.documentHighlights))[0].segments[0].exact).toBe('Antes');
    await postgres.exec('ALTER TABLE document_highlights DROP CONSTRAINT fail_repair');
    doc.destroy(); next.destroy();
  });

  it('commits attribution with the durable Yjs update, and rolls both back when attribution fails', async () => {
    const { documentId, identity } = await fixture();
    const document = createDocument('Original');
    const next = cloneDocument(document);
    try {
      await snapshotDocument(documentId, document, 'initial', identity);
      editDocument(next, readDocument(next).revision, 'Cambio confirmado');
      const update = Y.encodeStateAsUpdate(next, Y.encodeStateVector(document));
      await postgres.exec('ALTER TABLE document_block_editors ADD CONSTRAINT reject_block_edits CHECK (false)');
      await expect(persistUpdate(identity, update, next, undefined, document)).rejects.toThrow();
      expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, documentId))).toEqual([]);
      expect(await rows(documentId)).toEqual([]);
      const [stored] = await database.select().from(schema.documents).where(eq(schema.documents.id, documentId));
      expect(stored.searchText).not.toContain('Cambio confirmado');
      expect(readDocument(document).markdown).toContain('Original');

      await postgres.exec('ALTER TABLE document_block_editors DROP CONSTRAINT reject_block_edits');
      await persistUpdate(identity, update, next, undefined, document);
      expect(await rows(documentId)).toMatchObject([{ actorKey: `user:${identity.userId}`, name: 'Ana real', beforeMarkdown: 'Original', afterMarkdown: 'Cambio confirmado' }]);
      expect(readDocument(document).markdown).toContain('Original');
    } finally { document.destroy(); next.destroy(); }
  });

  it('rejects changes to a surviving block identity that do not change its visible content', async () => {
    const { documentId, identity } = await fixture();
    const document = createDocument('Contenido sin cambios');
    const next = cloneDocument(document);
    try {
      await snapshotDocument(documentId, document, 'initial', identity);
      const element = next.getXmlFragment('default').get(0);
      if (!(element instanceof Y.XmlElement)) throw new Error('El fixture debe contener un bloque.');
      element.setAttribute('blockId', randomUUID());
      const [before] = getDocumentBlocks(document); const [after] = getDocumentBlocks(next);
      expect(after.crdtId).toBe(before.crdtId);
      expect(after.hash).toBe(before.hash);
      expect(after.id).not.toBe(before.id);

      const update = Y.encodeStateAsUpdate(next, Y.encodeStateVector(document));
      await expect(persistUpdate(identity, update, next, undefined, document)).rejects.toMatchObject({ code: 'invalid_update', status: 400 });
      expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, documentId))).toEqual([]);
      expect(await rows(documentId)).toEqual([]);
      expect(getDocumentBlocks(document)[0].id).toBe(before.id);
    } finally { document.destroy(); next.destroy(); }
  });

  it('reconciles an unconfirmed block ID on reconnect and commits the other pending edits with their attribution', async () => {
    const { documentId, identity } = await fixture();
    const document = createDocument('Referencia\n\nOtra idea');
    const next = cloneDocument(document);
    const peer = cloneDocument(document);
    try {
      await snapshotDocument(documentId, document, 'initial', identity);
      const [first, second] = getDocumentBlocks(document);
      const fragment = next.getXmlFragment('default');
      (fragment.get(0) as Y.XmlElement).setAttribute('blockId', randomUUID());
      const text = (fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(text.length, ' pendiente');
      const pending = Y.encodeStateAsUpdate(next, Y.encodeStateVector(document));
      const committed = await persistUpdate(identity, pending, next, undefined, document, { reconcileOfflineIds: true });
      Y.applyUpdate(peer, committed);
      Y.applyUpdate(peer, pending);

      const reloaded = await loadDocument(documentId);
      try {
        expect(getDocumentBlocks(reloaded)).toMatchObject([
          { id: first.id, markdown: 'Referencia' }, { id: second.id, markdown: 'Otra idea pendiente' },
        ]);
        expect(readDocument(peer)).toEqual(readDocument(reloaded));
        expect(readDocument(next)).toEqual(readDocument(reloaded));
        expect(await rows(documentId)).toMatchObject([
          { blockId: second.id, actorKey: `user:${identity.userId}`, beforeMarkdown: 'Otra idea', afterMarkdown: 'Otra idea pendiente' },
        ]);
      } finally { reloaded.destroy(); }
    } finally { document.destroy(); next.destroy(); peer.destroy(); }
  });

  it('refuses to transfer attribution from a removed block with different content during reconnect', async () => {
    const { documentId, identity } = await fixture();
    const document = createDocument('Primero\n\nSegundo');
    const next = cloneDocument(document);
    try {
      await snapshotDocument(documentId, document, 'initial', identity);
      const [, second] = getDocumentBlocks(document);
      const fragment = next.getXmlFragment('default');
      fragment.delete(1, 1);
      (fragment.get(0) as Y.XmlElement).setAttribute('blockId', second.id);
      const pending = Y.encodeStateAsUpdate(next, Y.encodeStateVector(document));
      await expect(persistUpdate(identity, pending, next, undefined, document, { reconcileOfflineIds: true }))
        .rejects.toMatchObject({ code: 'invalid_update' });
      expect(await database.select().from(schema.documentUpdates).where(eq(schema.documentUpdates.documentId, documentId))).toEqual([]);
      expect(await rows(documentId)).toEqual([]);
    } finally { document.destroy(); next.destroy(); }
  });

  it('checks current access to summaries and details and scopes a change to its own document', async () => {
    const { documentId, actor, readerId, workspaceId } = await fixture();
    await record(documentId, actor, [block('one', 'Antes')], [block('one', 'Después')], 1);
    const [change] = await rows(documentId);
    const reader = { userId: readerId };
    expect(await service.listBlockEditors(reader, documentId)).toMatchObject({ blocks: [{ blockId: 'one', editors: [{ actor: { key: actor.key, name: 'Ana real' }, changeId: change.id }] }] });
    expect(await service.readBlockEdit(reader, documentId, change.id)).toMatchObject({ id: change.id, beforeMarkdown: 'Antes', afterMarkdown: 'Después' });
    const otherDocument = randomUUID();
    await database.insert(schema.documents).values({ id: otherDocument, workspaceId, title: 'Otro', createdBy: actor.userId });
    await expect(service.readBlockEdit(reader, otherDocument, change.id)).rejects.toMatchObject({ status: 404 });

    await database.delete(schema.workspaceMembers).where(and(eq(schema.workspaceMembers.workspaceId, workspaceId), eq(schema.workspaceMembers.userId, readerId)));
    await expect(service.listBlockEditors(reader, documentId)).rejects.toMatchObject({ status: 404 });
    await expect(service.readBlockEdit(reader, documentId, change.id)).rejects.toMatchObject({ status: 404 });
  });

  it('removes block attribution when a workspace is permanently removed', async () => {
    const { documentId, workspaceId, actor } = await fixture();
    await record(documentId, actor, [block('one', 'Antes')], [block('one', 'Después')], 1);
    expect(await rows(documentId)).toHaveLength(1);
    await database.delete(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
    expect(await rows(documentId)).toEqual([]);
  });
});
