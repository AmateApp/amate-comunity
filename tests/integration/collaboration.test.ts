import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from 'dotenv';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { SignJWT } from 'jose';
import * as Y from 'yjs';
import { closeDb, getDb, getPool, pruneDocumentSnapshots, type HighlightReceipt } from '../../packages/db/src';
import { createDocument, DOCUMENT_FIELD, EDITOR_PROTOCOL_VERSION, isDurable, readDocument, type DocumentView } from '../../packages/editor/src';
import { createCollaborationServer } from '../../apps/collab/src';
import { APP_ENGINE, APP_UI_CATALOG, type SharedSnapshot, type AppReceipt, type AppSnapshot, type AppSource } from '../../packages/editor/src/application';
import { listHighlights, writeHighlight } from '../../apps/web/src/lib/highlights';
import { knowledge } from '../../apps/web/src/lib/knowledge';
import { confirmTemporal } from '../../apps/web/src/lib/temporal/commands';
import { sourceOptions } from '../../apps/web/src/lib/temporal/source';
import { temporalEvidence, queryTemporal } from '../../apps/web/src/lib/temporal/query';
import { service } from '../../apps/web/src/lib/service';
import { connectScriba } from '../../apps/web/src/lib/scriba/mcp';
import { loadDocument } from '../../apps/collab/src/persistence';

config({ path: '.env.local', quiet: true });
const namespace = `collab-test-${randomUUID()}`;
const workspaceId = `${namespace}-space`;
const users = { admin: `${namespace}-admin`, editor: `${namespace}-editor`, reader: `${namespace}-reader`, viewer: `${namespace}-viewer`, revoked: `${namespace}-revoked` };
const activeClients = new Set<HocuspocusProvider>();
type CollaborationServer = ReturnType<typeof createCollaborationServer>;
let server: CollaborationServer | undefined;
let httpUrl = '';
let wsUrl = '';
let fixtureCreated = false;
const publishedInvalidations: string[] = [];
const previousPort = process.env.PORT;
const secret = process.env.COLLABORATION_SECRET || 'integration-collaboration-secret-at-least-32-characters';

async function until(condition: () => boolean | Promise<boolean>, description: string, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!await condition()) {
    if (Date.now() >= deadline) throw new Error(`Tiempo agotado: ${description}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function start() {
  process.env.PORT = '0';
  server = createCollaborationServer({ publishInvalidation: async id => { publishedInvalidations.push(id); } });
  await server.listen();
  const port = server.address.port;
  httpUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}`;
}

async function createFixtureDocument(markdown = '# A\n\nTexto A\n\n# B\n\nTexto B') {
  const id = `${namespace}-${randomUUID()}`;
  const document = createDocument(markdown);
  const view = readDocument(document);
  await getPool().query('INSERT INTO documents (id, workspace_id, title, created_by) VALUES ($1,$2,$3,$4)', [id, workspaceId, 'Documento de prueba', users.admin]);
  await getPool().query('INSERT INTO document_snapshots (id,document_id,state,revision,markdown,reason) VALUES ($1,$2,$3,$4,$5,$6)', [randomUUID(), id, Buffer.from(Y.encodeStateAsUpdate(document)), view.revision, view.markdown, 'integration-fixture']);
  document.destroy();
  return id;
}

async function sign(id: string, role: keyof typeof users = 'admin', expiresIn = '60s', companionWriter = false) {
  return new SignJWT({ documentId: id, workspaceId, role: role === 'revoked' ? 'editor' : role, name: `Prueba ${role}`, color: '#687ca0', ...(companionWriter && { companionWriter }) })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(users[role]).setAudience('amate-collab').setIssuedAt().setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

async function call<T = DocumentView>(id: string, action: string, body: unknown = {}, role: keyof typeof users = 'admin') {
  const response = await fetch(`${httpUrl}/documents/${id}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${await sign(id, role)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  return { status: response.status, body: await response.json() as T & { code?: string } };
}

async function connect(id: string, role: keyof typeof users = 'editor', expiresIn = '60s', protocol = EDITOR_PROTOCOL_VERSION, companionWriter = false) {
  const document = new Y.Doc();
  let acknowledgement: { revision: string; stateVector: string } | undefined;
  let disconnected = false;
  const provider = new HocuspocusProvider({
    url: wsUrl + '?editorProtocol=' + protocol, name: id, document, token: await sign(id, role, expiresIn, companionWriter),
    onStateless({ payload }) {
      const value = JSON.parse(payload) as { type: string; revision: string; stateVector: string };
      if (value.type === 'durable') acknowledgement = value;
    },
    onDisconnect() { disconnected = true; },
    onClose() { disconnected = true; },
  });
  activeClients.add(provider);
  await until(() => provider.isSynced, 'sincronización inicial');
  return {
    document, provider,
    get disconnected() { return disconnected; },
    async saved() {
      await until(() => Boolean(acknowledgement
        && acknowledgement.revision === readDocument(document).revision
        && isDurable(Y.encodeStateVector(document), Buffer.from(acknowledgement.stateVector, 'base64'))), 'confirmación duradera');
    },
    close() { provider.destroy(); activeClients.delete(provider); document.destroy(); },
  };
}

function append(document: Y.Doc, value: string) {
  const paragraph = document.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement;
  const content = paragraph.get(0) as Y.XmlText;
  content.insert(content.length, value);
}

describe('real PostgreSQL + Hocuspocus collaboration', () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL es obligatoria. Ejecuta migraciones en una base de pruebas PostgreSQL antes de test:integration.');
    process.env.COLLABORATION_SECRET = secret;
    await getPool().query('SELECT 1');
    for (const [role, id] of Object.entries(users)) {
      await getPool().query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [id, `Prueba ${role}`, `${id}@example.invalid`]);
    }
    await getPool().query('INSERT INTO workspaces (id,name,created_by) VALUES ($1,$2,$3)', [workspaceId, namespace, users.admin]);
    fixtureCreated = true;
    for (const [role, id] of Object.entries(users)) {
      await getPool().query('INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,$3)', [workspaceId, id, role === 'revoked' ? 'editor' : role]);
    }
    await start();
  });

  afterAll(async () => {
    for (const provider of activeClients) provider.destroy();
    activeClients.clear();
    await server?.destroy();
    if (fixtureCreated) {
      await getPool().query('DELETE FROM operations WHERE document_id IN (SELECT id FROM documents WHERE workspace_id=$1)', [workspaceId]);
      await getPool().query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
    }
    if (process.env.DATABASE_URL) {
      await getPool().query('DELETE FROM "user" WHERE id=ANY($1::text[])', [Object.values(users)]).catch(() => undefined);
      await closeDb();
    }
    if (previousPort === undefined) delete process.env.PORT; else process.env.PORT = previousPort;
  });

  it('persists before durable acknowledgements and recovers after restart', async () => {
    const health = await fetch(`${httpUrl}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION, features: ['document-shares'], releaseFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const id = await createFixtureDocument();
    const editor = await connect(id);
    append(editor.document, ' confirmado');
    await editor.saved();
    // Recovery from the incremental log must work before graceful shutdown creates a snapshot.
    const recovered = await loadDocument(id);
    expect(readDocument(recovered).markdown).toContain('Texto A confirmado');
    recovered.destroy();
    editor.close();
    await until(async () => {
      const { rows } = await getPool().query<{ count: string }>('SELECT count(*) AS count FROM document_snapshots WHERE document_id=$1', [id]);
      return Number(rows[0]!.count) >= 2;
    }, 'versión al cerrar el documento');
    await server!.destroy();
    await start();
    const reopened = await connect(id);
    expect(readDocument(reopened.document).markdown).toContain('Texto A confirmado');
    reopened.close();
  });

  it.each(['<u>subrayado</u>', '<span style="color:#397354">verde</span>'])('protects a tab with the previous schema when an agent writes %s', async markdown => {
    const id = await createFixtureDocument();
    const current = await connect(id);
    const older = await connect(id, 'editor', '60s', 8);
    try {
      const expectedRevision = readDocument(current.document).revision;
      const result = await call(id, 'edit', { expectedRevision, markdown, operationId: randomUUID() });
      expect(result.status).toBe(200);
      await until(() => older.disconnected, 'cierre del editor anterior antes de enviarle el formato');
      expect(readDocument(older.document).markdown).toContain('Texto A');
      await until(() => readDocument(current.document).markdown === markdown, 'formato visible en el editor actual');
      expect((await call(id, 'read')).body.markdown).toBe(markdown);
    } finally { older.close(); current.close(); }
  });

  it('uses one contribution per author and live range across tabs, selectors and colors', async () => {
    const documentId = await createFixtureDocument('# A\n\nTexto A\n\n# B\n\nTexto A');
    const { revision, sections } = (await call(documentId, 'read')).body;
    const create = (color: string, section = 0) => ({
      action: 'create', color, operationId: randomUUID(), expectedContentRevision: revision,
      selector: { exact: 'Texto A', sectionId: sections[section].id },
    });
    const paint = (input: object) => call<HighlightReceipt>(documentId, 'highlights', input);
    const first = create('#F4DF7A');
    const results = await Promise.all([paint(first), paint(create('#f4df7a'))]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(results.map(r => r.body.effect).sort()).toEqual(['created', 'unchanged']);
    const { highlightId } = results[0].body;
    expect(results[1].body).toMatchObject({ highlightId, annotationRevision: 1, annotationsRevision: 1 });
    const again = { ...create('#C9B8E8'), selector: [
      { exact: 'Texto', sectionId: sections[0].id }, { exact: ' A', sectionId: sections[0].id },
    ] };
    expect((await paint(again)).body).toMatchObject({ highlightId, effect: 'updated', annotationRevision: 2, annotationsRevision: 2 });
    expect((await paint(first)).body).toEqual(results[0].body);
    const elsewhere = (await paint(create('#9FCBE3', 1))).body;
    expect(elsewhere.highlightId).not.toBe(highlightId);
    expect((await paint({ action: 'update', highlightId: elsewhere.highlightId, operationId: randomUUID(), expectedAnnotationRevision: 1,
      expectedContentRevision: revision, selector: first.selector })).status).toBe(409);
    const page = await listHighlights({ userId: users.reader }, documentId);
    expect(page.items).toHaveLength(2);
    expect(page.items.find(m => m.highlightId === highlightId)?.color).toBe('#C9B8E8');
  });

  it('serializes human confirmations on a legacy page and preserves evidence through Yjs updates, compaction and restore', async () => {
    const documentId = await createFixtureDocument();
    const browser = await connect(documentId);
    const editor = { userId: users.editor };
    const copilot = await connectScriba(users.reader, workspaceId, 'reader', new AbortController().signal);
    try {
      const source = await sourceOptions(editor, documentId, {});
      const { blockId, blockHash, text } = source.paragraphs[0];
      const first = { operationId: randomUUID(), kind: 'set', name: 'Acuerdo', value: 'Inicial', validFrom: '2025-01-01',
        expectedTopicRevision: 0, expectedContentRevision: source.revision, blockId, blockHash, quote: text, quoteStart: 0 };
      const saved = await confirmTemporal(editor, documentId, first);
      const change = { ...first, operationId: randomUUID(), name: undefined, topicId: saved.topicId,
        value: 'Nuevo', expectedTopicRevision: 1, validFrom: '2025-02-01' };
      const racing = await Promise.allSettled([confirmTemporal(editor, documentId, change),
        confirmTemporal({ userId: users.admin }, documentId, { ...change, operationId: randomUUID(), value: 'Otro' })]);
      expect(racing.filter(item => item.status === 'fulfilled')).toHaveLength(1);
      expect(racing.find(item => item.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
      const snap = await call<{ id: string }>(documentId, 'snapshot', { reason: 'manual' });
      append(browser.document, ' modificado');
      await browser.saved();
      const evidence = () => temporalEvidence(editor, documentId, { eventId: saved.eventId });
      expect(await evidence()).toMatchObject({ source: 'changed', event: { quote: text } });
      await expect(confirmTemporal(editor, documentId, { ...first, name: 'Tarde', operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
      const revision = readDocument(browser.document).revision;
      expect((await call(documentId, 'snapshot', { reason: 'manual' })).status).toBe(200);
      expect((await call(documentId, 'restore', { snapshotId: snap.body.id, expectedRevision: revision })).status).toBe(200);
      expect(await evidence()).toMatchObject({ source: 'unchanged', event: { quote: text, contentRevision: source.revision } });
      expect(await confirmTemporal(editor, documentId, first)).toEqual(saved);
      const input = { workspaceId, documentId, mode: 'timeline', knownAt: new Date().toISOString() };
      const history = await queryTemporal(editor, input);
      expect(history.results[0].entries).toHaveLength(2);
      const result = await copilot.tools.query_temporal_memory.execute!({ ...input, workspaceId: 'forged' },
        { toolCallId: randomUUID(), messages: [], context: {} });
      expect(JSON.parse(String(result))).toEqual(history);
    } finally { browser.close(); await copilot.close(); }
  });

  it('retains a corrected decision across snapshot pruning and trash recovery until the page is purged', async () => {
    const previousUrl = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    try {
      const id = await createFixtureDocument();
      const actor = { userId: users.admin };
      const source = await sourceOptions(actor, id, {});
      const { blockId, blockHash, text } = source.paragraphs[0];
      const data = { validFrom: '2025-03-01', blockId, blockHash, quote: text, quoteStart: 0, expectedContentRevision: source.revision };
      const first = await confirmTemporal(actor, id, { ...data, operationId: randomUUID(), name: 'Equipo', value: 'Uno',
        kind: 'set', expectedTopicRevision: 0 });
      const second = await confirmTemporal(actor, id, { ...data, operationId: randomUUID(), topicId: first.topicId, value: 'Dos',
        kind: 'correct', previousId: first.eventId, reason: 'Transcripción', expectedTopicRevision: 1 });
      await getPool().query(`insert into document_snapshots (id,document_id,state,revision,markdown,reason,created_at)
        select s.id || n,document_id,state,revision,markdown,'automatic','2020-01-01'::date + n * interval '1 minute'
        from document_snapshots s cross join generate_series(1,2) n where s.document_id = $1`, [id]);
      expect(await getDb().transaction(tx => pruneDocumentSnapshots(tx, id))).toBe(1);
      const operation = (expectedRevision: number) => ({ id, expectedRevision, operationId: randomUUID() });
      await service.deleteDocument(actor, operation(0));
      await expect(temporalEvidence(actor, id, { eventId: first.eventId })).rejects.toMatchObject({ status: 404 });
      await service.recoverDocument(actor, operation(1));
      expect((await temporalEvidence(actor, id, { eventId: second.eventId })).event).toMatchObject({
        quote: text, value: 'Dos', previousId: first.eventId, recordedAt: second.recordedAt,
      });
      await service.deleteDocument(actor, operation(2));
      await service.recoverDocument(actor, operation(3), true);
      for (const table of ['document_temporal_topics', 'document_temporal_events'])
        expect((await getPool().query('select 1 from ' + table + ' where document_id = $1', [id])).rowCount).toBe(0);
    } finally {
      if (previousUrl === undefined) delete process.env.COLLABORATION_HTTP_URL;
      else process.env.COLLABORATION_HTTP_URL = previousUrl;
    }
  });

  it('serializes author-scoped ink, retries and content repairs on a live page, through compaction', async () => {
    const previous = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    const documentId = await createFixtureDocument('# A\n\nTexto A\n\n# B\n\nTexto A');
    const browser = await connect(documentId);
    const member = { userId: users.editor }, other = { userId: users.admin };
    const scriba = await connectScriba(users.editor, workspaceId, 'editor', new AbortController().signal);
    const run = async (name: string, args: Record<string, unknown>) => JSON.parse(String(
      await scriba.tools[name]!.execute!(args, { toolCallId: randomUUID(), messages: [], context: {} })));
    let changes = 0;
    browser.provider.on('stateless', ({ payload }: { payload: string }) => {
      if (JSON.parse(payload).type === 'highlights-changed') changes++;
    });
    try {
      const { revision, sections } = readDocument(browser.document);
      const selector = { exact: 'Texto A', sectionId: sections[0].id };
      const input = { action: 'create', operationId: randomUUID(), selector, expectedContentRevision: revision, color: '#F4DF7A' };
      await expect(run('create_highlight', { documentId, expectedContentRevision: revision, color: input.color, selector: { exact: 'Texto A' } }))
        .rejects.toThrow(/ambiguous_quote.*candidates/);
      expect((await call(documentId, 'highlights', { ...input, actorKey: 'user:fake' })).status).toBe(400);
      expect((await call(documentId, 'highlights', input, 'reader')).status).toBe(403);
      await expect(listHighlights({ userId: users.viewer }, documentId)).rejects.toMatchObject({ status: 403 });
      const [mine, theirs] = await Promise.all([writeHighlight(member, documentId, input), writeHighlight(other, documentId, input)]);
      expect(mine.highlightId).not.toBe(theirs.highlightId);
      const agent = await run('create_highlight', { documentId, selector, color: input.color, expectedContentRevision: revision });
      expect(agent.annotationsRevision).toBe(3);
      await until(() => changes >= 3, 'invalidaciones de subrayados');
      const page = await listHighlights({ userId: users.reader }, documentId);
      expect(page.items.map(x => x.author.key).sort()).toEqual(['user:' + users.editor, 'user:' + users.admin, 'companion:' + users.editor].sort());
      expect(page.items.find(x => x.highlightId === agent.highlightId)?.author).toMatchObject({ source: 'companion', kind: 'agent', userId: users.editor });
      expect((await run('read_document', { id: documentId })).highlights.items).toHaveLength(3);
      expect((await knowledge.readSections(member, { id: documentId, sectionIds: [sections[1].id] })).highlights?.items).toHaveLength(0);
      expect((await run('list_document_highlights', { documentId, authorKeys: ['user:' + users.editor] })).items)
        .toMatchObject([{ highlightId: mine.highlightId, segments: [{ text: 'Texto A', weight: 2 }] }]);
      expect((await getPool().query('select id from document_block_editors where document_id=$1', [documentId])).rows).toHaveLength(0);
      const update = { action: 'update', operationId: randomUUID(), highlightId: mine.highlightId, color: '#E7ACC2', expectedAnnotationRevision: 1 };
      await expect(writeHighlight(other, documentId, update)).rejects.toMatchObject({ status: 403 });
      await expect(writeHighlight(member, documentId, { ...update, duplicates: [
        { highlightId: theirs.highlightId, expectedAnnotationRevision: 1 },
      ] })).rejects.toMatchObject({ status: 409 });
      await expect(writeHighlight(member, documentId, update)).resolves.toMatchObject({ contentRevision: revision, annotationRevision: 2 });
      await expect(writeHighlight(member, documentId, { ...update, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
      await expect(listHighlights(member, documentId, { offset: 1, expectedContentRevision: revision, expectedAnnotationsRevision: 3 })).rejects.toMatchObject({ status: 409 });
      await writeHighlight(member, documentId, { action: 'delete', operationId: randomUUID(), highlightId: mine.highlightId, expectedAnnotationRevision: 2 });
      expect(await writeHighlight(member, documentId, input)).toEqual(mine);
      await expect(writeHighlight(member, documentId, { ...input, color: '#000000' })).rejects.toMatchObject({ status: 409 });
      const current = await listHighlights(member, documentId);
      expect(current.items).toHaveLength(2);
      expect(current.items.every(x => x.color === input.color)).toBe(true);
      expect(current.annotationsRevision).toBe(5);
      const xml = (browser.document.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement).get(0) as Y.XmlText;
      xml.insert(3, '123');
      const simultaneous = await call(documentId, 'edit-section', { sectionId: sections[1].id, expectedHash: sections[1].hash, markdown: '# B\n\nOtro texto', operationId: randomUUID() });
      expect(simultaneous.status).toBe(200);
      await browser.saved();
      await expect(writeHighlight(member, documentId, { ...input, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
      const repaired = await listHighlights(member, documentId);
      expect(repaired.items.every(item => item.segments[0].text === 'Tex123to A')).toBe(true);
      expect(repaired.contentRevision).toBe(readDocument(browser.document).revision);
      browser.close();
      await until(async () => (await getPool().query('select id from document_updates where document_id=$1', [documentId])).rows.length === 0, 'compactación');
      const reconnected = await connect(documentId);
      expect(readDocument(reconnected.document).revision).toBe(repaired.contentRevision);
      expect((await listHighlights(member, documentId)).items).toEqual(repaired.items);
      reconnected.close();
    } finally {
      await scriba.close();
      if (activeClients.has(browser.provider)) browser.close();
      if (previous === undefined) delete process.env.COLLABORATION_HTTP_URL; else process.env.COLLABORATION_HTTP_URL = previous;
    }
  });

  it('replays a page creation and section edit when the model omits a valid operation ID', async () => {
    const previousUrl = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    const requestId = randomUUID();
    async function run(name: string, args: Record<string, unknown>) {
      const client = await connectScriba(users.editor, workspaceId, 'editor', new AbortController().signal, undefined, undefined, requestId);
      try {
        const reply = await client.tools[name]!.execute!(args, { toolCallId: randomUUID(), messages: [], context: {} });
        return JSON.parse(String(reply));
      } finally { await client.close(); }
    }
    try {
      const newPage = { title: 'Bitácora' };
      const page = await run('create_document', newPage);
      expect((await run('create_document', newPage)).id).toBe(page.id);
      const preamble = page.sections.find((section: { id: string }) => section.id === 'preamble');
      const edit = { id: page.id, sectionId: 'preamble', expectedHash: preamble.hash, markdown: 'Lectura registrada.' };
      const saved = await run('edit_section', { ...edit, operationId: 'registrar-lectura' });
      expect((await run('edit_section', edit)).revision).toBe(saved.revision);
      expect((await run('read_document', { id: page.id })).markdown.trim()).toBe(edit.markdown);
    } finally {
      if (previousUrl === undefined) delete process.env.COLLABORATION_HTTP_URL;
      else process.env.COLLABORATION_HTTP_URL = previousUrl;
    }
  });

  it('Amber creates a database and edits it on the document that an editor has open', async () => {
    const id = await createFixtureDocument();
    const editor = await connect(id);
    const older = await connect(id, 'editor', '60s', 2);
    const previousEditor = await connect(id, 'editor', '60s', 9);
    const previousUrl = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    const scriba = await connectScriba(users.editor, workspaceId, 'editor', new AbortController().signal);
    const run = async (name: string, args: Record<string, unknown>) => {
      const reply = await scriba.tools[name]!.execute!(args, { toolCallId: randomUUID(), messages: [], context: {} });
      return JSON.parse(String(reply));
    };
    try {
      const before = await run('read_database', { id });
      const created = await run('create_database', { id, name: 'Catálogo', operationId: randomUUID(), expectedRevision: before.revision,
        properties: [{ id: 'cost', type: 'number', name: 'Coste' }] });
      expect(created.blockId).toBeTruthy();
      await until(() => older.disconnected, 'el cliente antiguo se cierra antes de recibir el nuevo bloque');
      expect(readDocument(older.document).markdown).not.toContain('amate-db');
      await until(() => readDocument(previousEditor.document).markdown.includes('Coste'), 'una base compatible se mantiene abierta');
      await run('update_database', { id, blockId: created.blockId, expectedHash: created.hash, operationId: randomUUID(),
        changes: [{ op: 'put_property', property: { id: 'tags', name: 'Etiquetas', type: 'multi_select', options: ['Arte'] } },
          { op: 'put_row', row: { id: 'uno', title: 'Papelería', values: { cost: 12, tags: { choices: ['Arte'] } } } }] });
      await until(() => previousEditor.disconnected, 'el protocolo 9 se desconecta antes del nuevo formato');
      expect(readDocument(previousEditor.document).markdown).not.toContain('multi_select');
      await until(() => readDocument(editor.document).markdown.includes('Papelería'), 'registro de Ambar visible en la sesión');
      expect((await run('read_database', { id, blockId: created.blockId })).rows[0]).toMatchObject({ title: 'Papelería', values: { cost: 12 } });
      expect(scriba.changes.documents).toBe(true);
    } finally {
      previousEditor.close(); await scriba.close(); editor.close(); older.close();
      if (previousUrl === undefined) delete process.env.COLLABORATION_HTTP_URL; else process.env.COLLABORATION_HTTP_URL = previousUrl;
    }
  });

  it('saves immutable app revisions directly in the live document with isolated, revocable state', async () => {
    const id = await createFixtureDocument();
    const parent = await createFixtureDocument();
    const guest = randomUUID();
    const db = getPool();
    await db.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [guest, 'Invitado', guest + '@example.test']);
    await db.query("UPDATE documents SET parent_id=$1 WHERE id=$2", [parent,id]);
    await db.query("INSERT INTO document_shares(id,document_id,workspace_id,user_id,email,role) VALUES($1,$2,$3,$4,$5,'viewer')",
      [randomUUID(),parent,workspaceId,guest,guest + '@example.test']);
    const editor = await connect(id);
    const older = await connect(id, 'editor', '60s', 5);
    const previousUrl = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    const scriba = await connectScriba(users.editor, workspaceId, 'editor', new AbortController().signal);
    const run = async <T>(name: string, args: object) => await scriba.tools[name]!.execute!(args, { toolCallId: randomUUID(), messages: [], context: {} }) as T;
    const api = <T>(userId: string, input: unknown, documentId = id) => service.application<T>({ userId }, documentId, input);
    const admin = users.admin, revision = () => readDocument(editor.document).revision;
    const source: AppSource = { format: 1, entry: 'App.tsx', title: 'Medidas', files: [{ path:'App.tsx', content:'export default () => <b>cm</b>' }],
      dependencies: APP_ENGINE.catalog, capabilities: ['personal-state'] };
    try {
      const create = { id, expectedRevision: revision(), operationId: randomUUID(), source };
      const app = await run<AppReceipt>('create_application_draft', create);
      expect(await run('create_application_draft', create)).toEqual(app);
      await until(() => older.disconnected, 'el editor anterior cierra antes de recibir el bloque');
      expect(readDocument(older.document).markdown).not.toContain('amate-app');
      await until(() => revision() === app.revision, 'bloque persistido y visible');
      expect(readDocument(editor.document).markdown).not.toContain(source.files[0].content);
      const target = { applicationId: app.applicationId };
      const example = await run<AppSource>('read_application_pattern', { pattern: 'poll', language: 'es' });
      expect(example.capabilities).toEqual(['shared-state']);
      expect(example.files[0].content).toContain('window.amate.shared');
      const original = await run<AppSnapshot>('read_application_draft', { id, ...target, forEdit:true });
      expect(app.versionId).toEqual(expect.any(String));
      expect(original).toMatchObject({ source, draftId:app.draftId, blockId:app.blockId, versionId:app.versionId });
      expect(original.hash).toBe(createHash('sha256').update(JSON.stringify([app.applicationId, APP_ENGINE, original.source])).digest('hex'));
      expect(await api(guest, { action:'describe', ...target })).not.toHaveProperty('draftId');
      await expect(api(guest, { action:'draft', ...target })).rejects.toMatchObject({ status: 403 });
      expect((await call(id, 'applications', { action:'draft', ...target })).status).toBe(403);
      const version = { ...target, versionId: app.versionId };
      await expect(api(admin, { action:'publish', ...target, expectedRevision:app.revision, expectedDraft:app.draftId, operationId:randomUUID() })).rejects.toMatchObject({ status:409 });
      const firstRevision = readDocument(editor.document).markdown;
      const published = await api(guest, { action:'published', ...version });
      expect(published).toMatchObject({ source, version:{ id:app.versionId, number:1 } });
      expect(published).not.toHaveProperty('draftId');
      await expect(api(guest, { action:'read-state', ...version })).rejects.toMatchObject({ status: 403 });
      await expect(api(guest, { action:'read-shared', ...version })).rejects.toMatchObject({ status: 403 });
      for (const who of [admin,guest]) await api(who, { action:'consent', ...version, enabled:true });
      await api(guest, { action:'write-state', ...version, value:'"solo invitado"' });
      await expect(api(guest, { action:'write-state', ...version, value:JSON.stringify('á'.repeat(8192)) })).rejects.toMatchObject({ status:413 });
      expect(await api(admin, { action:'read-state', ...version })).toEqual({ value:null });
      expect(await api(guest, { action:'read-state', ...version })).toEqual({ value:'"solo invitado"' });
      const changed = { ...source, title:'Medidas nuevas', dependencies:APP_UI_CATALOG };
      const update = { id, ...target, expectedDraft:app.draftId, operationId:randomUUID(), source: changed };
      append(editor.document, ' edición simultánea'); await editor.saved();
      const [next, replayed] = await Promise.all([run<AppReceipt>('update_application_draft', update), run<AppReceipt>('update_application_draft', update)]);
      expect(replayed).toEqual(next);
      const revised = await api<AppSnapshot>(admin, { action:'draft', ...target });
      expect(revised.hash).toBe(createHash('sha256').update(JSON.stringify([app.applicationId, { ...APP_ENGINE, catalog:APP_UI_CATALOG }, revised.source])).digest('hex'));
      expect(await run('update_application_draft', update)).toEqual(next);
      await expect(api(admin, { ...target, action:'update', expectedDraft:app.draftId, operationId:randomUUID(), source })).rejects.toMatchObject({ status:409 });
      const nextVersion = { ...target, versionId:next.versionId };
      await expect(api(guest, { action:'published', ...version })).rejects.toMatchObject({ status:404 });
      expect(await api(guest, { action:'published', ...nextVersion })).toMatchObject({ source:changed, version:{ number:2 } });
      expect(await run('application_diagnostics', { id, ...target })).toMatchObject({ compilerMessages:null });
      await api(admin, { action:'report', ...target, draftId:next.draftId, messages:['App.tsx(1): unexpected token'] });
      expect(await run('application_diagnostics', { id, ...target })).toMatchObject({ compilerMessages:['App.tsx(1): unexpected token'] });
      await until(() => revision() === next.revision, 'el guardado actualiza el bloque en el editor conectado');
      expect(readDocument(editor.document).markdown).toContain('edición simultánea');
      await expect(api(guest, { action:'read-state', ...version })).rejects.toMatchObject({ status:404 });
      await expect(api(guest, { action:'read-state', ...nextVersion })).rejects.toMatchObject({ status:403 });
      await api(guest, { action:'consent', ...nextVersion, enabled:true });
      expect(await api(guest, { action:'read-state', ...nextVersion })).toEqual({ value:null });
      await api(guest, { action:'write-state', ...nextVersion, value:'123' });
      await api(guest, { action:'consent', ...nextVersion, enabled:false });
      await api(guest, { action:'consent', ...nextVersion, enabled:true });
      expect(await api(guest, { action:'read-state', ...nextVersion })).toEqual({ value:null });
      const copy = await createFixtureDocument((await service.readDocument({ userId:admin },id)).markdown);
      await expect(api(admin, { action:'published', ...nextVersion }, copy)).rejects.toMatchObject({ status:404 });
      await expect(api(admin, { action:'published', ...nextVersion, applicationId: randomUUID() })).rejects.toMatchObject({ status:404 });
      await expect(service.application({ userId:admin, allowedWorkspaceIds:[randomUUID()] }, id, { action:'draft', ...target })).rejects.toMatchObject({ status:404 });
      await db.query("UPDATE document_shares SET role='editor' WHERE document_id=$1 AND user_id=$2", [parent,guest]);
      expect(await api(guest, { action:'draft', ...target })).toMatchObject({ draftId:next.draftId });
      const guestEdit = await api<AppReceipt>(guest, { action:'update', ...target, expectedDraft:next.draftId, operationId:randomUUID(), source });
      expect(await api(guest, { action:'draft', ...target })).toMatchObject({ draftId:guestEdit.draftId, createdBy:guest });
      const secondEdit = await run<AppReceipt>('update_application_draft', { id, ...target, expectedDraft:guestEdit.draftId, operationId:randomUUID(), source:changed });
      await expect(run('update_application_draft', { id, ...target, expectedDraft:secondEdit.draftId, operationId:randomUUID(), source })).rejects.toMatchObject({ code:'repair_limit' });
      await db.query('DELETE FROM document_shares WHERE document_id=$1 AND user_id=$2',[parent,guest]);
      for (const action of ['published','read-state','write-state'])
        await expect(api(guest, { ...nextVersion, action, ...(action === 'write-state' && { value:'null' }) })).rejects.toMatchObject({ status:404 });
      await service.editDocument({ userId:admin }, { id, markdown:firstRevision, expectedRevision:secondEdit.revision, operationId:randomUUID() });
      expect(await api(admin, { action:'draft', ...target })).toMatchObject({ draftId:app.draftId, source });
      await expect(api(admin, { action:'update', ...target, expectedDraft:secondEdit.draftId, source, operationId:randomUUID() })).rejects.toMatchObject({ status:409 });
      await api(admin, { action:'update', ...target, expectedDraft:app.draftId, source:changed, operationId:randomUUID() });
    } finally {
      editor.close(); older.close(); await scriba.close();
      await db.query('DELETE FROM operations WHERE document_id=$1 AND user_id=$2', [id,guest]);
      await db.query('DELETE FROM "user" WHERE id=$1',[guest]);
      if (previousUrl === undefined) delete process.env.COLLABORATION_HTTP_URL; else process.env.COLLABORATION_HTTP_URL = previousUrl;
    }
  });

  it('shares versioned app data without page edits, cross-participant reads or lost writes', async () => {
    const id = await createFixtureDocument(), previous = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    const observer = await connect(id, 'viewer');
    const events: unknown[] = [];
    observer.provider.on('stateless', ({ payload }: { payload: string }) => {
      const event = JSON.parse(payload);
      if (event.type === 'application-state-changed') events.push(event);
    });
    const source: AppSource = { format: 1, entry: 'App.tsx', title: 'Survey', dependencies: APP_ENGINE.catalog,
      capabilities: ['shared-state'], files: [{ path: 'App.tsx', content: 'export default () => <b>Survey</b>' }] };
    const { admin, editor, reader, viewer } = users;
    const api = <T>(userId: string, input: unknown) => service.application<T>({ userId }, id, input);
    try {
      const app = await api<AppReceipt>(admin, { action: 'create', source, expectedRevision: readDocument(observer.document).revision, operationId: randomUUID() });
      const target = { applicationId: app.applicationId, versionId: app.versionId };
      const read = (who: string) => api<SharedSnapshot>(who, { ...target, action: 'read-shared' });
      const write = (who: string, scope: string, value: unknown, options = {}) => api<{ applied: boolean }>(who, {
        ...target, action: 'write-shared', change: { scope, value: JSON.stringify(value), expectedRevision: 0, ...options },
      });
      expect(await api(viewer, { action: 'describe', applicationId: app.applicationId })).toMatchObject({ canPersist: false, canCollaborate: true });
      await expect(api(viewer, { ...target, action: 'read-state' })).rejects.toMatchObject({ status: 403 });
      const a = await read(viewer), b = await read(reader);
      expect(a).toMatchObject({ canManage: false, shared: { revision: 0, value: null }, entries: {} });
      expect(a.me).not.toBe(viewer);
      expect(a.me).not.toBe(b.me);
      expect((await read(viewer)).me).toBe(a.me);
      expect((await read(editor)).canManage).toBe(true);
      await expect(write(viewer, 'managed', 'bad')).rejects.toMatchObject({ status: 403 });
      await expect(write(reader, 'delivery', 'bad', { recipient: a.me })).rejects.toMatchObject({ status: 403 });
      await expect(write(viewer, 'entry', 'bad', { recipient: b.me })).rejects.toThrow();
      await expect(write(viewer, 'entry', 'á'.repeat(512))).rejects.toMatchObject({ status: 413 });
      await expect(write(viewer, 'shared', 0, { value: '{' })).rejects.toMatchObject({ status: 400 });
      await expect(write(editor, 'delivery', 'bad', { recipient: randomUUID() })).rejects.toMatchObject({ status: 404 });
      await expect(service.application({ userId: admin, agentClientId: 'agent' }, id, { ...target, action: 'read-shared' })).rejects.toThrow();
      const race = await Promise.all([write(viewer, 'shared', 'A'), write(reader, 'shared', 'B')]);
      expect(race.filter(result => result.applied)).toHaveLength(1);
      expect((await read(admin)).shared).toEqual({ revision: 1, value: race[0].applied ? 'A' : 'B' });
      await until(() => events.length > 0, 'app invalidation');
      expect(events).toEqual([{ type: 'application-state-changed', versionId: app.versionId }]);
      expect(await write(editor, 'managed', { round: 1 })).toEqual({ applied: true });
      expect(await write(reader, 'submission', 'late', { managedRevision: 0 })).toEqual({ applied: false });
      await Promise.all([write(reader, 'entry', 'B'), write(viewer, 'entry', 'A'),
        write(viewer, 'submission', 'private A', { managedRevision: 1 }), write(reader, 'submission', 'private B')]);
      await write(admin, 'delivery', 'reply A', { recipient: a.me });
      const result = await read(reader);
      expect(result.entries).toMatchObject({ [a.me]: { value: 'A' }, [b.me]: { value: 'B' } });
      expect(result.submissions).toEqual({ [b.me]: { revision: 1, value: 'private B' } });
      expect(result.deliveries).toEqual({});
      expect((await read(viewer)).deliveries).toEqual({ [a.me]: { revision: 1, value: 'reply A' } });
      expect(Object.keys((await read(editor)).submissions).sort()).toEqual([a.me, b.me].sort());
      // The viewer gets one shared change, one managed change, both public entries,
      // their own submission and their delivery. No invalidation for the other submission.
      await until(() => events.length >= 6, 'participant updates');
      expect(events).toEqual(Array(6).fill({ type: 'application-state-changed', versionId: app.versionId }));
      const originalLimits = process.env.AMATE_APP_LIMITS;
      try {
        process.env.AMATE_APP_LIMITS = JSON.stringify({ messageBytes: 1024 });
        await expect(write(admin, 'shared', 'x'.repeat(900), { expectedRevision: 1 })).rejects.toMatchObject({ status: 413 });
      } finally {
        if (originalLimits === undefined) delete process.env.AMATE_APP_LIMITS; else process.env.AMATE_APP_LIMITS = originalLimits;
      }
      expect((await read(admin)).shared.revision).toBe(1);
      const pool = getPool();
      await pool.query('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, reader]);
      try {
        await expect(read(reader)).rejects.toMatchObject({ status: 404 });
        await expect(write(reader, 'shared', 'revoked', { expectedRevision: 1 })).rejects.toMatchObject({ status: 404 });
      } finally {
        await pool.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'reader')", [workspaceId, reader]);
      }
      expect((await service.readDocument({ userId: admin }, id)).revision).toBe(app.revision);
      const next = await api<AppReceipt>(admin, { action: 'update', applicationId: app.applicationId, source,
        expectedDraft: app.draftId, operationId: randomUUID() });
      await expect(read(admin)).rejects.toMatchObject({ status: 404 });
      await expect(write(viewer, 'entry', 'stale')).rejects.toMatchObject({ status: 404 });
      const empty = await api<SharedSnapshot>(reader, { ...target, action: 'read-shared', versionId: next.versionId });
      expect(empty.me).not.toBe(b.me);
      expect(empty.entries).toEqual({});
      expect(empty.shared.revision).toBe(0);
    } finally {
      observer.close();
      if (previous === undefined) delete process.env.COLLABORATION_HTTP_URL; else process.env.COLLABORATION_HTTP_URL = previous;
    }
  });

  it('accepts a burst of independent responses and limits each reader to their own submission', async () => {
    const id = await createFixtureDocument(), previous = process.env.COLLABORATION_HTTP_URL;
    process.env.COLLABORATION_HTTP_URL = httpUrl;
    const members = Array.from({ length: 30 }, () => randomUUID());
    const pool = getPool();
    try {
      await pool.query(`INSERT INTO "user" (id, name, email) SELECT uid, 'Reader', uid || '@example.invalid' FROM unnest($1::text[]) uid`, [members]);
      await pool.query(`INSERT INTO workspace_members (workspace_id, user_id, role) SELECT $1, uid, 'viewer' FROM unnest($2::text[]) uid`, [workspaceId, members]);
      const owner = { userId: users.admin };
      const { revision } = await service.readDocument(owner, id);
      const { applicationId, versionId } = await service.application<AppReceipt>(owner, id, {
        action: 'create', operationId: randomUUID(), expectedRevision: revision,
        source: { format: 1, title: 'Check-in', entry: 'App.tsx', dependencies: APP_ENGINE.catalog,
          capabilities: ['shared-state'], files: [{ path: 'App.tsx', content: 'export default () => <div />' }] },
      });
      const target = { applicationId, versionId };
      const replies = await Promise.all(members.map((userId, index) => service.application({ userId }, id, {
        ...target, action: 'write-shared', change: { scope: 'submission', expectedRevision: 0, managedRevision: 0, value: String(index) },
      })));
      expect(replies).toEqual(members.map(() => ({ applied: true })));
      const read = (userId: string) => service.application<SharedSnapshot>({ userId }, id, { ...target, action: 'read-shared' });
      const all = await read(users.admin), mine = await read(members[0]);
      expect(Object.keys(all.submissions)).toHaveLength(members.length);
      expect(mine.submissions).toEqual({ [mine.me]: { value: 0, revision: 1 } });
      expect(all.submissions[mine.me]).toEqual(mine.submissions[mine.me]);
    } finally {
      if (previous === undefined) delete process.env.COLLABORATION_HTTP_URL; else process.env.COLLABORATION_HTTP_URL = previous;
      await pool.query('DELETE FROM "user" WHERE id=ANY($1::text[])', [members]);
    }
  });

  it('attaches legacy app sources through the live owner and leaves pinned public copies intact on replay', async () => {
    const appId = randomUUID(), sourceId = randomUUID(), previousSource = randomUUID(), previousVersion = randomUUID();
    const reference = { format:1, title:'Original', applicationId:appId, versionId:previousVersion, height:240 };
    const markdown = 'Contenido de la página\n\n```amate-app\n' + JSON.stringify(reference) + '\n```';
    const page = await createFixtureDocument(markdown);
    const source = { format:1, title:'Actualizada', entry:'App.tsx', dependencies:APP_ENGINE.catalog, capabilities:[], files:[{ path:'App.tsx', content:'export default () => <p>Hola</p>' }] };
    const db = getPool();
    await db.query('insert into document_applications(id,document_id,block_id,draft_id) values($1,$2,$3,$4)', [appId,page,randomUUID(),sourceId]);
    for (const [id,title] of [[sourceId,source.title],[previousSource,reference.title]]) {
      await db.query('insert into application_sources(id,application_id,source,hash) values($1,$2,$3,$4)',
        [id,appId,{ engine:APP_ENGINE, manifest:{ ...source,title } },id]);
    }
    await db.query('insert into application_versions(id,application_id,source_id,number) values($1,$2,$3,1)', [previousVersion,appId,previousSource]);
    await db.query('insert into document_public_releases(document_id,title,markdown) values($1,$2,$3)', [page,'Copia',markdown]);
    const connected = await connect(page);
    const migrate = async (...flags: string[]) => {
      const result = await promisify(execFile)(process.execPath, ['--import','tsx','scripts/migrate-inline-applications.ts',workspaceId,users.admin,...flags],
        { cwd:'apps/web', env:{ ...process.env, COLLABORATION_HTTP_URL:httpUrl } });
      return JSON.parse(result.stdout);
    };
    try {
      expect(await migrate()).toMatchObject({ attached:1, migrated:0 });
      expect(await migrate('--apply')).toMatchObject({ attached:1, migrated:1 });
      await until(() => readDocument(connected.document).markdown.includes(source.title), 'la app migrada llega al documento abierto');
      expect(await migrate('--apply')).toMatchObject({ pending:0, migrated:0 });
      const versions = await db.query('select id,source_id from application_versions where application_id=$1 order by number', [appId]);
      expect(versions.rows.map(v => v.source_id)).toEqual([previousSource,sourceId]);
      expect(readDocument(connected.document).markdown).toContain(versions.rows[1].id);
      expect((await db.query('select markdown from document_public_releases where document_id=$1',[page])).rows[0].markdown).toBe(markdown);
    } finally { connected.close(); }
  });

  it('merges two editing clients and broadcasts authenticated presence', async () => {
    const id = await createFixtureDocument();
    const first = await connect(id, 'editor'); const second = await connect(id, 'admin');
    first.provider.setAwarenessField('user', { id: 'spoofed', name: 'Falso', color: '#000000' });
    await until(() => [...second.provider.awareness!.getStates().values()].some(state => state.user?.id === users.editor), 'presencia verificada');
    append(first.document, ' uno'); append(second.document, ' dos');
    await until(() => readDocument(first.document).revision === readDocument(second.document).revision, 'convergencia de ambos clientes');
    await first.saved(); await second.saved();
    const result = await call(id, 'read');
    expect(result.body.markdown).toContain(' uno'); expect(result.body.markdown).toContain(' dos');
    first.close(); second.close();
  });

  it('only the signed companion can broadcast a live section and its socket cannot persist mutations', async () => {
    const id = await createFixtureDocument();
    const source = (await call(id, 'read')).body;
    const section = source.sections[0];
    const draft = { sectionId: section.id, expectedHash: section.hash, markdown: '# A\n\nTexto en curso' };
    const human = await connect(id, 'editor');
    const reader = await connect(id, 'reader');
    const writer = await connect(id, 'editor', '60s', EDITOR_PROTOCOL_VERSION, true);
    try {
      human.provider.awareness!.setLocalState({ user: { name: 'Amber' }, companionWriting: draft, marker: 'forged' });
      const states = () => [...reader.provider.awareness!.getStates().values()];
      await until(() => states().some(state => state.marker === 'forged'), 'presencia humana');
      expect(states().find(state => state.marker === 'forged')?.companionWriting).toBeUndefined();
      writer.provider.setAwarenessField('companionWriting', draft);
      await until(() => states().some(state => state.companionWriting?.markdown === draft.markdown), 'escritura firmada');
      writer.provider.setAwarenessField('companionWriting', { ...draft, expectedHash: '0'.repeat(64) });
      await until(() => states().every(state => !state.companionWriting), 'rechazo de la sección desactualizada');
      const response = await fetch(httpUrl + '/documents/' + id + '/edit', { method: 'POST',
        headers: { Authorization: 'Bearer ' + await sign(id, 'editor', '60s', true), 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: source.revision, markdown: 'Fuera de la herramienta', operationId: randomUUID() }) });
      expect(response.status).toBe(403);
      append(writer.document, ' Sin confirmar');
      await until(() => writer.disconnected, 'rechazo del cambio directo');
      expect((await call(id, 'read')).body.revision).toBe(source.revision);
    } finally { human.close(); reader.close(); writer.close(); }
  });

  it('rejects reader updates and revocation on an already open connection without persisting them', async () => {
    const id = await createFixtureDocument();
    const reader = await connect(id, 'reader');
    append(reader.document, ' inyección-lector');
    await until(() => reader.disconnected, 'rechazo del lector'); reader.close();
    expect((await call(id, 'read')).body.markdown).not.toContain('inyección-lector');
    const revoked = await connect(id, 'revoked');
    await getPool().query('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, users.revoked]);
    append(revoked.document, ' inyección-revocada');
    await until(() => revoked.disconnected, 'rechazo del acceso revocado'); revoked.close();
    expect((await call(id, 'read')).body.markdown).not.toContain('inyección-revocada');
    expect((await call(id, 'edit', { expectedRevision: 'stale', markdown: 'Forbidden' }, 'reader')).status).toBe(403);
  });

  it('syncs basic readers live while denying Markdown HTTP reads, snapshots and injected writes', async () => {
    const id = await createFixtureDocument();
    const viewer = await connect(id, 'viewer');
    const writer = await connect(id, 'admin');
    try {
      expect(readDocument(viewer.document).markdown).toContain('Texto A');
      append(writer.document, ' visible-al-lector');
      await writer.saved();
      await until(() => readDocument(viewer.document).markdown.includes('visible-al-lector'), 'lectura actualizada');
      expect((await call(id, 'read', {}, 'reader')).status).toBe(200);
      for (const action of ['read', 'edit', 'edit-section', 'restore', 'snapshot']) {
        expect((await call(id, action, {}, 'viewer')).status, action).toBe(403);
      }
      append(viewer.document, ' inyección-básica');
      await until(() => viewer.disconnected, 'rechazo de escritura del lector básico');
      expect((await call(id, 'read')).body.markdown).not.toContain('inyección-básica');
    } finally { viewer.close(); writer.close(); }
  });

  it.each(['invalidation', 'incoming message'] as const)('closes a downgraded advanced reader session through %s and rejects its earlier token', async (trigger) => {
    const id = await createFixtureDocument();
    const token = await sign(id, 'reader');
    const reader = await connect(id, 'reader');
    try {
      // A durable acknowledgement confirms the server has registered the connection.
      await reader.saved();
      await getPool().query("UPDATE workspace_members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2", [workspaceId, users.reader]);
      if (trigger === 'incoming message') {
        // A message already in flight can revalidate permissions before the workspace invalidation runs.
        reader.provider.sendStateless('revalidate');
        // A durable broadcast for a prior sync can still be in flight. Only
        // the close event confirms that this reader lost its negotiated role.
        await until(() => reader.disconnected, 'cierre al revalidar el mensaje');
      } else {
        await server!.invalidateConnections(workspaceId);
        await until(() => reader.disconnected, 'cierre al cambiar al lector básico');
      }
      const response = await fetch(`${httpUrl}/documents/${id}/read`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
      });
      expect(response.status).toBe(403);
    } finally {
      reader.close();
      await getPool().query("UPDATE workspace_members SET role='reader' WHERE workspace_id=$1 AND user_id=$2", [workspaceId, users.reader]);
    }
  });

  it('rejects hidden CRDT data from an editor before persisting or broadcasting it', async () => {
    for (const attack of ['root-map', 'unknown-attribute']) {
      const id = await createFixtureDocument();
      const before = (await call(id, 'read')).body;
      const editor = await connect(id, 'editor');
      if (attack === 'root-map') {
        const malicious = new Y.Doc();
        malicious.getMap(DOCUMENT_FIELD).set('payload', 'hidden');
        Y.applyUpdate(editor.document, Y.encodeStateAsUpdate(malicious));
        malicious.destroy();
      } else {
        const paragraph = editor.document.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement;
        paragraph.setAttribute('payload', 'hidden');
      }
      await until(() => editor.disconnected, `rechazo de ${attack}`);
      editor.close();
      const after = (await call(id, 'read')).body;
      expect(after.revision).toBe(before.revision);
      const recovered = await loadDocument(id);
      expect(recovered.getXmlFragment(DOCUMENT_FIELD)._map.size).toBe(0);
      expect((recovered.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement).getAttribute('payload')).toBeUndefined();
      recovered.destroy();
    }
  });

  it('closes a passive connection when its token expires before delivering later changes', async () => {
    const id = await createFixtureDocument();
    const passive = await connect(id, 'editor', '2s');
    const writer = await connect(id, 'admin');
    const before = readDocument(passive.document).markdown;
    try {
      await until(() => passive.disconnected, 'cierre al caducar el token');
      append(writer.document, ' posterior-a-caducidad');
      await writer.saved();
      expect(readDocument(passive.document).markdown).toBe(before);
    } finally { passive.close(); writer.close(); }
  });

  it('keeps a connection authorized after refreshing its token before expiry', async () => {
    const id = await createFixtureDocument();
    const renewed = await connect(id, 'reader', '2s');
    const writer = await connect(id, 'admin');
    try {
      renewed.provider.setConfiguration({
        token: await sign(id, 'reader'),
        websocketProvider: renewed.provider.configuration.websocketProvider,
      });
      await renewed.provider.sendToken();
      const originalDeadline = Date.now() + 2100;
      await until(() => Date.now() >= originalDeadline, 'vencimiento del token original');
      expect(renewed.disconnected).toBe(false);
      append(writer.document, ' tras-renovar-sesión');
      await writer.saved();
      await until(() => readDocument(renewed.document).markdown.includes('tras-renovar-sesión'), 'entrega con el token renovado');
    } finally { renewed.close(); writer.close(); }
  });

  it('invalidates passive revoked peers before a later authorized edit can reach them', async () => {
    const firstId = await createFixtureDocument(); const secondId = await createFixtureDocument();
    const passiveFirst = await connect(firstId, 'editor'); const passiveSecond = await connect(secondId, 'editor');
    const writer = await connect(firstId, 'admin'); const authorizedReader = await connect(firstId, 'reader');
    const before = readDocument(passiveFirst.document).markdown;
    await getPool().query('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, users.editor]);
    try {
      const permissionToken = await new SignJWT({ workspaceId }).setProtectedHeader({ alg: 'HS256' })
        .setSubject(users.admin).setIssuer('amate-web').setAudience('amate-permissions')
        .setIssuedAt().setExpirationTime('60s').sign(new TextEncoder().encode(secret));
      const response = await fetch(`${httpUrl}/permissions/${workspaceId}/invalidate`, {
        method: 'POST', headers: { Authorization: `Bearer ${permissionToken}`, 'Content-Type': 'application/json' }, body: '{}',
      });
      expect(response.status).toBe(200); expect(await response.json()).toEqual({ invalidated: 2 });
      expect(publishedInvalidations).toContain(workspaceId);
      await until(() => passiveFirst.disconnected && passiveSecond.disconnected, 'cierre de todos los peers pasivos revocados');
      // Neither revoked peer sends another update, awareness message or token refresh.
      append(writer.document, ' secreto-posterior-a-revocación');
      await writer.saved();
      await until(() => readDocument(authorizedReader.document).markdown.includes('secreto-posterior-a-revocación'), 'entrega al lector autorizado');
      expect(readDocument(passiveFirst.document).markdown).toBe(before);
      expect(readDocument(passiveFirst.document).markdown).not.toContain('secreto-posterior-a-revocación');
    } finally {
      passiveFirst.close(); passiveSecond.close(); writer.close(); authorizedReader.close();
      await getPool().query('INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,$3)', [workspaceId, users.editor, 'editor']);
    }
  });

  it('serializes competing section edits, preserves other sections and replays an operation once', async () => {
    const id = await createFixtureDocument();
    const before = (await call(id, 'read')).body;
    const [sectionA, sectionB] = before.sections;
    const bodies = ['primero', 'segundo'].map(text => ({ id, sectionId: sectionA!.id, expectedHash: sectionA!.hash, markdown: `# A\n\n${text}`, operationId: randomUUID() }));
    const results = await Promise.all(bodies.map(body => call(id, 'edit-section', body)));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const winningIndex = results.findIndex(result => result.status === 200);
    const replay = await call(id, 'edit-section', bodies[winningIndex]);
    expect(replay.status).toBe(200); expect(replay.body).toEqual(results[winningIndex]!.body);
    const other = await call(id, 'edit-section', { id, sectionId: sectionB!.id, expectedHash: sectionB!.hash, markdown: '# B\n\nOtra sección', operationId: randomUUID() });
    expect(other.status).toBe(200); expect(other.body.markdown).toContain('Otra sección');
    const { rows } = await getPool().query<{ count: string }>('SELECT count(*) AS count FROM operations WHERE document_id=$1', [id]);
    expect(Number(rows[0]!.count)).toBe(2);
  });
});
