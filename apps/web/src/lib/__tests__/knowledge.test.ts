import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../../../packages/db/src/schema';
import { createDocument as createYDocument, databaseBlock, newDatabase, readDocument as readYDocument, serializeMarkdown } from '../../../../../packages/editor/src';

const store = vi.hoisted(() => ({ db: undefined as unknown }));
// Only the collaboration transport is replaced; SQL, Yjs, extraction and ranking are real.
vi.mock('../collaboration', async importActual => {
  const actual = await importActual<typeof import('../collaboration')>();
  return { ...actual, callCollaboration: vi.fn(async ({ documentId }: { documentId: string }, action: string) => {
    if (action !== 'read') return { success: true };
    const { loadStoredDocument } = await import('../stored-document');
    const doc = await (store.db as import('@amate/db').Database).transaction(tx => loadStoredDocument(tx, documentId));
    try { return readYDocument(doc!); } finally { doc?.destroy(); }
  }), invalidatePermissions: vi.fn(async () => undefined) };
});
vi.mock('@amate/db', async importActual => {
  const actual = await importActual<typeof import('../../../../../packages/db/src/index')>();
  return { ...actual, getDb: () => store.db };
});
import { service } from '../service';
import { knowledge, setBackground, syncWorkspace } from '../knowledge';
import { analyzeDocument, isEntity, linkedDocumentId } from '../knowledge/extract';
import { dequantize, quantize, setEmbedder, similarity, type Embedder } from '../knowledge/embeddings';

const postgres = new PGlite();
const database = drizzle(postgres, { schema });
store.db = database;

/** Deterministic stand-in for the model: texts sharing a concept share a direction. */
const concepts: Record<string, string[]> = {
  auth: ['oauth', 'autoriza', 'authorized', 'consent', 'permiso', 'permission'],
  food: ['paella', 'receta', 'arroz'],
  lock: ['lock', 'propietario', 'owner', 'bloqueo'],
};
const calls = { passages: 0 };
const fake: Embedder = {
  model: 'fake-concepts',
  async embed(texts, kind) {
    if (kind === 'passage') calls.passages += texts.length;
    return texts.map(text => {
      const lower = text.toLowerCase();
      return Float32Array.from([...Object.values(concepts).map(words => words.some(word => lower.includes(word)) ? 1 : 0), 0.05]);
    });
  },
};

const admin = { userId: randomUUID() };
const viewer = { userId: randomUUID() };
const outsider = { userId: randomUUID() };
let workspaceId: string;
let otherWorkspaceId: string;
const deferred: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  for (const file of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort()) await postgres.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
  for (const actor of [admin, viewer, outsider]) await database.insert(schema.user).values({ id: actor.userId, name: 'Ana Agente', email: `${actor.userId}@example.test` });
});
beforeEach(async () => {
  setEmbedder(fake); setBackground(work => { deferred.push(work); }); deferred.length = 0; calls.passages = 0;
  workspaceId = (await service.createWorkspace(admin, `Conocimiento ${randomUUID()}`)).id;
  otherWorkspaceId = (await service.createWorkspace(outsider, `Ajeno ${randomUUID()}`)).id;
  await database.insert(schema.workspaceMembers).values({ workspaceId, userId: viewer.userId, role: 'viewer' });
});
afterAll(async () => { setEmbedder(undefined); setBackground(undefined); await postgres.close(); });

const page = (title: string, markdown: string, parentId?: string) => service.createDocument(admin, { workspaceId, title, markdown, parentId });
/** What the collaboration server does on an edit: a newer snapshot and `updated_at`. */
async function rewrite(id: string, markdown: string) {
  const ydoc = createYDocument(markdown);
  const view = readYDocument(ydoc);
  await database.insert(schema.documentSnapshots).values({ id: randomUUID(), documentId: id, state: Buffer.from((await import('yjs')).encodeStateAsUpdate(ydoc)), revision: view.revision, markdown: view.markdown, reason: 'manual', createdAt: new Date(Date.now() + 1000) });
  await database.update(schema.documents).set({ searchText: view.markdown, updatedAt: new Date(Date.now() + 1000) }).where(eq(schema.documents.id, id));
}

describe('extraction', () => {
  it('indexes database names, visible values and notes without indexing the serialized configuration', () => {
    const projects = newDatabase('table');
    projects.name = 'Proyectos editoriales';
    projects.properties.push({ id: 'status', name: 'Estado', type: 'select', options: ['En curso'] });
    projects.rows = [{ id: 'row-internal-id', title: 'Editar el atlas', notes: 'Revisar el índice', values: { status: 'En curso' } }];
    const sprint = newDatabase('board', 'tasks');
    const markdown = serializeMarkdown({ type: 'doc', content: [databaseBlock(projects), databaseBlock(sprint)] });
    const doc = createYDocument(markdown);
    const analysis = analyzeDocument('Planificación', readYDocument(doc).sections);
    const content = analysis.chunks.map(chunk => chunk.content).join('\n');
    expect(analysis.summary).toBe(projects.name);
    for (const term of [projects.name, 'Editar el atlas', 'En curso', 'Revisar el índice', sprint.name]) expect(content).toContain(term);
    expect(content).not.toMatch(/row-internal-id|amate-db|"views"/);
    doc.destroy();
  });

  it('derives fields, typed relations, links, entities and heading paths from Markdown', () => {
    const ydoc = createYDocument([
      '- type:: Decision', '- status:: accepted', '- tags:: auth, MCP', '- supersedes:: [[ADR 1 — Cookies]]', '- owner:: plataforma', '',
      'Elegimos OAuth 2.1 para los agentes.', '',
      '# Contexto', '', 'Ver [[Arquitectura]] y `assertRole` en [el diseño](/app?workspace=w&document=doc-9). Fuente: [RFC](https://example.com/rfc#s2).', '',
      '## Detalle', '', 'Código `[[no es enlace]]`.', '', '```ts', 'const x = "[[tampoco]]";', '```',
    ].join('\n'));
    const analysis = analyzeDocument('ADR 2', readYDocument(ydoc).sections);
    expect(analysis).toMatchObject({ docType: 'decision', status: 'accepted', tags: ['auth', 'MCP'], summary: 'Elegimos OAuth 2.1 para los agentes.' });
    expect(analysis.fields.owner).toBe('plataforma');
    const edges = analysis.edges.map(edge => `${edge.relation}>${edge.targetKind}:${edge.targetKey}`);
    expect(edges).toEqual(expect.arrayContaining([
      'supersedes>title:adr 1 — cookies', 'links_to>title:arquitectura', 'links_to>document:doc-9', 'mentions>code:assertrole',
      'links_to>url:https://example.com/rfc', 'tagged>tag:auth', 'tagged>tag:mcp',
    ]));
    expect(edges.some(edge => edge.includes('no es enlace') && edge.includes('title:'))).toBe(false);
    expect(edges.some(edge => edge.includes('tampoco'))).toBe(false);
    expect(analysis.outline.map(entry => [entry.title, entry.level])).toEqual([['', 0], ['Contexto', 1], ['Detalle', 2]]);
    expect(analysis.chunks.at(-1)).toMatchObject({ headingPath: 'Contexto › Detalle' });
    // Retrieval text is unescaped Markdown.
    expect(analysis.chunks.map(chunk => chunk.content).join('\n')).toContain('[[Arquitectura]]');
  });
  it('reads the agent block exactly like the legacy field list, without taking it for the page text', () => {
    const body = ['Elegimos OAuth 2.1 para los agentes.', '', '# Contexto', '', 'Ver [[Arquitectura]].'];
    const analyze = (head: string[]) => analyzeDocument('ADR 2', readYDocument(createYDocument([...head, '', ...body].join('\n'))).sections);
    const block = analyze(['```amate', 'type:: Decision', 'status:: accepted', 'tags:: auth, MCP', 'supersedes:: [[ADR 1 — Cookies]]', 'depends-on:: [Diseño](/app?workspace=w&document=doc-9)', 'repo:: `acme/api`', '```']);
    const list = analyze(['- type:: Decision', '- status:: accepted', '- tags:: auth, MCP', '- supersedes:: [[ADR 1 — Cookies]]', '- depends-on:: [Diseño](/app?workspace=w&document=doc-9)', '- repo:: `acme/api`']);
    const shape = (analysis: typeof block) => ({ docType: analysis.docType, status: analysis.status, tags: analysis.tags, summary: analysis.summary, fields: analysis.fields, edges: analysis.edges.map(edge => `${edge.relation}>${edge.targetKind}:${edge.targetKey}`).sort() });
    expect(shape(block)).toEqual(shape(list));
    expect(block).toMatchObject({ docType: 'decision', status: 'accepted', tags: ['auth', 'MCP'], summary: 'Elegimos OAuth 2.1 para los agentes.' });
    expect(shape(block).edges).toEqual(expect.arrayContaining(['supersedes>title:adr 1 — cookies', 'depends-on>document:doc-9', 'mentions>code:acme/api', 'links_to>title:arquitectura', 'tagged>tag:mcp']));
    // The block stays in the retrieval text agents read.
    expect(block.chunks[0]!.content).toContain('type:: Decision');

    const summary = (markdown: string) => analyzeDocument('Página', readYDocument(createYDocument(markdown)).sections).summary;
    expect(summary('```amate\nsummary:: Declarado.\n```\n\nTexto.')).toBe('Declarado.');
    // A page that is only metadata is described by nothing rather than by its fields.
    expect(summary('```amate\ntype:: note\nowner:: plataforma\n```')).toBe('');
    // Only a top-level block is metadata; the same fence inside a list is an ordinary code sample.
    expect(analyzeDocument('Página', readYDocument(createYDocument('- Ejemplo:\n\n  ```amate\n  type:: guide\n  ```')).sections).docType).toBeNull();
    // Content that is not valid Markdown still yields its fields.
    expect(analyzeDocument('Página', readYDocument(createYDocument('```amate\ntype:: spec\nnote:: usa <div> aquí\n```')).sections)).toMatchObject({ docType: 'spec', fields: { note: 'usa <div> aquí' } });
  });
  it('splits long sections and only accepts document links into the app', () => {
    const ydoc = createYDocument(`# Largo\n\n${Array.from({ length: 30 }, (_, index) => `Párrafo ${index} ${'palabra '.repeat(20)}`).join('\n\n')}`);
    const { chunks } = analyzeDocument('Largo', readYDocument(ydoc).sections);
    expect(chunks.length).toBeGreaterThan(3);
    // The heading rides on the first chunk; nothing else may exceed the limit.
    expect(Math.max(...chunks.map(chunk => chunk.content.length))).toBeLessThanOrEqual(1000 + '# Largo\n\n'.length);
    expect(linkedDocumentId('https://app.amate.example/app?workspace=a&document=b')).toBe('b');
    expect(linkedDocumentId('https://example.com/other?document=b')).toBeUndefined();
    expect(analyzeDocument('Vacía', []).chunks).toHaveLength(1);
  });
  it('never emits a heading as a chunk of its own', () => {
    const list = Array.from({ length: 12 }, (_, index) => `- Punto ${index}: ${'detalle '.repeat(14)}`).join('\n');
    const ydoc = createYDocument(`# Decisión\n\n${list}\n\n# Vacía\n\n## Hija\n\nTexto de la subsección.`);
    const { chunks, outline } = analyzeDocument('ADR', readYDocument(ydoc).sections);
    expect(chunks.every(chunk => chunk.content.replace(/^#{1,6} .*$/m, '').trim().length > 0)).toBe(true);
    expect(chunks[0]!.content.startsWith('# Decisión\n\n- Punto 0')).toBe(true);
    // A section without body is kept in the outline and in its children's path, not as a result.
    expect(outline.map(entry => entry.title)).toEqual(['Decisión', 'Vacía', 'Hija']);
    expect(chunks.some(chunk => chunk.headingPath === 'Vacía')).toBe(false);
    expect(chunks.at(-1)).toMatchObject({ headingPath: 'Vacía › Hija' });
    // Only headings: the page stays findable by them.
    expect(analyzeDocument('Esqueleto', readYDocument(createYDocument('# Uno\n\n# Dos')).sections).chunks.map(chunk => chunk.content)).toEqual(['Esqueleto\nUno\nDos']);
  });
  it('summarizes with the opening paragraph, else the headings, never a table cell', () => {
    const table = '| Componente | Rol |\n| --- | --- |\n| web | Interfaz |';
    const summary = (markdown: string) => analyzeDocument('Página', readYDocument(createYDocument(markdown)).sections).summary;
    expect(summary(`${table}\n\nLa arquitectura separa web y colaboración.`)).toBe('La arquitectura separa web y colaboración.');
    expect(summary(`# Página\n\n> Aviso inicial.\n\n${table}`)).toBe('Aviso inicial.');
    // A sentence from the middle of a page would misdescribe it; its sections do not.
    expect(summary(`# Página\n\n${table}\n\n## Comandos\n\nUn único test:\n\n## Runners\n\nTexto.`)).toBe('Comandos · Runners');
    expect(summary(`${table}\n\n- Solo una lista`)).toBe('Solo una lista');
    expect(summary(table)).toBe('Componente | Rol');
    expect(summary(`- summary:: Declarado.\n\nTexto.`)).toBe('Declarado.');
  });
  it('keeps identifiers as entities and drops colours, numbers, Markdown samples and sentences', () => {
    const kept = ['assertRole', 'apps/web/src/lib/service.ts', 'DATABASE_URL', 'pnpm db:migrate', '.env.local', '/health', '127.0.0.1:55432', 'admin', 'AppError(code, mensaje, status)'];
    const dropped = ['#151512', '#AB4C42', '#fff', '---', '1.', '- [ ]', '200', '2025-03-26', ':1234', '# Título', '- elemento', '> cita', '**negrita**', '| a | b |', '[texto](url)', 'esto es una frase entera escrita entre comillas invertidas'];
    expect(kept.filter(term => !isEntity(term))).toEqual([]);
    expect(dropped.filter(isEntity)).toEqual([]);
    const { edges } = analyzeDocument('Marca', readYDocument(createYDocument('Usa `#151512` con `assertRole` y `---`.')).sections);
    expect(edges.filter(edge => edge.targetKind === 'code').map(edge => edge.label)).toEqual(['assertRole']);
  });
  it('keeps ranking through int8 quantization', () => {
    const a = dequantize(quantize(Float32Array.from([1, 0, 0.2]))), b = dequantize(quantize(Float32Array.from([0.9, 0.1, 0.2]))), c = dequantize(quantize(Float32Array.from([0, 1, 0])));
    expect(similarity(a, b)).toBeGreaterThan(0.95);
    expect(similarity(a, c)).toBeLessThan(0.2);
  });
});

describe('knowledge engine', () => {
  it('answers a question semantically across languages and by keyword, at section granularity', async () => {
    const auth = await page('Acceso de agentes', '# OAuth\n\nEach MCP client must be authorized with OAuth consent per workspace.\n\n# Otros\n\nNada relevante aquí.');
    await page('Cocina', 'Receta de paella con arroz.');
    const semantic = await knowledge.search(admin, { query: '¿cómo se autoriza un agente?', workspaceId });
    expect(semantic.semantic).toBe(true);
    expect(semantic.results[0]).toMatchObject({ documentId: auth.id, heading: 'OAuth', matched: ['semantic'], path: 'Acceso de agentes' });
    expect(semantic.results[0]!.sectionId).toBe(auth.sections.find(section => section.title === 'OAuth')!.id);
    expect(semantic.results.some(result => result.title === 'Cocina')).toBe(false);
    const keyword = await knowledge.search(admin, { query: 'paella', workspaceId });
    expect(keyword.results[0]).toMatchObject({ title: 'Cocina', matched: expect.arrayContaining(['keywords']) });
  });

  it('matches keywords without accents, in headings too, and returns each section once', async () => {
    setEmbedder(null);
    const list = Array.from({ length: 12 }, (_, index) => `- Migración ${index}: ${'detalle '.repeat(14)}`).join('\n');
    const adr = await page('ADR migraciones', `# Decisión técnica\n\n${list}`);
    const other = await page('Otra', '# Operación\n\n## Reversión\n\nSe redespliega el build anterior.');
    const found = await knowledge.search(admin, { workspaceId, query: 'decision migracion' });
    expect(found.results.map(result => result.documentId)).toEqual([adr.id]);
    // The long section was indexed as several chunks and comes back as one result, in reading order.
    expect(found.results[0]!.text.startsWith('# Decisión técnica\n\n- Migración 0')).toBe(true);
    expect(found.results[0]!.text).toContain('Migración 11');
    // A word that only appears in a parent heading finds the subsection under it.
    const nested = await knowledge.search(admin, { workspaceId, query: 'OPERACION' });
    expect(nested.results.map(result => [result.documentId, result.heading])).toEqual([[other.id, 'Operación › Reversión']]);
  });
  it('enriches fresh sections only, keeps default ranking and uses max weight with explicit authors', async () => {
    const doc = await page('Cocina', '# Receta\n\nPaella con verduras.\n\n# Apéndice\n\nUna nota.');
    await page('Otro recetario', 'Arroz y paella.');
    const search = (authorKeys?: string[]) => knowledge.search(admin, { query: 'paella', workspaceId, authorKeys });
    const initial = await search();
    const baseline = initial.results.map(r => [r.documentId, r.score]);
    const embedded = calls.passages;
    const key = 'user:' + admin.userId;
    const make = (color: string, live: boolean) => ({
      documentId: doc.id, workspaceId, id: randomUUID(), color,
      author: { key, kind: 'human' as const, source: 'member' as const, name: 'Ana', image: null, userId: admin.userId, clientId: null },
      segments: [{ sectionId: doc.sections[0].id, blockId: 'a', start: '1', end: '2', exact: 'Paella', prefix: '', suffix: '',
        status: live ? 'resolved' as const : 'ambiguous' as const }],
    });
    await database.insert(schema.documentHighlights).values([make('#000000', true), make('#FFFFFF', true), make('#9FCBE3', false)]);
    await database.update(schema.documents).set({ annotationsRevision: 3 }).where(eq(schema.documents.id, doc.id));
    const unchanged = await search();
    expect(unchanged.results.map(r => [r.documentId, r.score])).toEqual(baseline);
    const item = (await search([key])).results.find(r => r.documentId === doc.id)!;
    expect(item.highlights?.items.map(m => m.segments[0].weight).sort()).toEqual([1, 2, 2]);
    expect(item.text).toContain('verduras');
    expect((await search(['user:other'])).results.find(r => r.documentId === doc.id)?.highlights?.items).toEqual([]);
    expect(calls.passages).toBe(embedded);
    const context = await knowledge.context(admin, doc.id);
    expect(context.highlights?.continuation).toMatchObject({ documentId: doc.id, offset: 1, expectedAnnotationsRevision: 3 });
    const { listHighlights } = await import('../highlights');
    const { documentId, ...next } = context.highlights!.continuation!;
    expect((await listHighlights(admin, documentId, next)).items).toHaveLength(2);
    await expect(listHighlights(viewer, doc.id)).rejects.toMatchObject({ status: 403 });
    await expect(listHighlights(outsider, doc.id)).rejects.toMatchObject({ status: 404 });
    await database.update(schema.documents).set({ deletedAt: new Date(), purgedAt: new Date() }).where(eq(schema.documents.id, doc.id));
    expect(await database.select().from(schema.documentHighlights).where(eq(schema.documentHighlights.documentId, doc.id))).toEqual([]);
  });

  it('degrades to keywords when embeddings are unavailable and backfills vectors later', async () => {
    setEmbedder({ model: fake.model, embed: async () => { throw new Error('modelo no disponible'); } });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await page('Cocina', 'Receta de paella con arroz.');
    const result = await knowledge.search(admin, { query: 'paella', workspaceId });
    expect(result).toMatchObject({ semantic: false, results: [{ title: 'Cocina', matched: ['keywords'] }] });
    errors.mockRestore();
    setEmbedder(fake);
    expect(await syncWorkspace(workspaceId)).toEqual({ indexed: 1, pending: 0 });
    expect((await knowledge.search(admin, { query: 'receta', workspaceId })).results[0]!.matched).toEqual(expect.arrayContaining(['semantic']));
  });

  it('reindexes only what changed, reuses vectors of unchanged chunks and forgets trashed pages', async () => {
    const doc = await page('Bloqueo', '# Uno\n\nEl propietario toma un lock.\n\n# Dos\n\nTexto estable.');
    await page('Otra', 'Sin relación.');
    expect(await syncWorkspace(workspaceId)).toEqual({ indexed: 2, pending: 0 });
    expect(await syncWorkspace(workspaceId)).toEqual({ indexed: 0, pending: 0 });
    const embeddedBefore = calls.passages;
    // Section ids are heading attributes that Markdown cannot carry, so this
    // rewrite makes new sections with identical text: vectors must be reused.
    await rewrite(doc.id, '# Uno\n\nEl propietario toma un lock.\n\n# Dos\n\nTexto estable.\n\n# Tres\n\nNueva receta de paella.');
    expect(await syncWorkspace(workspaceId)).toEqual({ indexed: 1, pending: 0 });
    expect(calls.passages - embeddedBefore).toBe(1);
    expect((await knowledge.search(admin, { query: 'paella', workspaceId })).results[0]).toMatchObject({ documentId: doc.id, heading: 'Tres' });

    await service.deleteDocument(admin, { id: doc.id, expectedRevision: 0, operationId: randomUUID() });
    expect((await knowledge.search(admin, { query: 'paella lock', workspaceId })).results).toEqual([]);
    expect(await database.select().from(schema.knowledgeChunks).where(eq(schema.knowledgeChunks.documentId, doc.id))).toEqual([]);
  });

  it('indexes within a budget and defers the remainder', async () => {
    for (let index = 0; index < 15; index += 1) await page(`Página ${index}`, `Contenido ${index}`);
    const result = await knowledge.search(admin, { query: 'contenido', workspaceId });
    expect(result.index.pendingDocuments).toBe(3);
    expect(deferred).toHaveLength(1);
    await deferred[0]!();
    expect((await knowledge.search(admin, { query: 'contenido', workspaceId })).index.pendingDocuments).toBe(0);
  });

  it('builds the graph: typed relations, backlinks by id and by title, missing pages and similar pages', async () => {
    const first = await page('ADR 1', '- type:: decision\n- status:: superseded\n\nUsar cookies para el permiso.');
    const second = await page('ADR 2', `- type:: decision\n- tags:: auth\n- supersedes:: [[adr 1]]\n\nUsar OAuth. Ver [diseño](/app?workspace=${workspaceId}&document=${first.id}) y [[Glosario]]. Usa \`assertRole\`.`);
    const context = await knowledge.context(admin, first.id);
    expect(context.document).toMatchObject({ type: 'decision', status: 'superseded', path: 'ADR 1' });
    expect(context.backlinks.map(edge => [edge.relation, edge.from.id]).sort()).toEqual([['links_to', second.id], ['supersedes', second.id]]);
    expect(context.similar[0]).toMatchObject({ id: second.id });
    const outgoing = (await knowledge.context(admin, second.id)).outgoing;
    expect(outgoing).toEqual(expect.arrayContaining([expect.objectContaining({ relation: 'supersedes', targets: [expect.objectContaining({ id: first.id })] }), expect.objectContaining({ missingPage: 'Glosario' })]));

    // Renaming the target does not break the id link, and title links follow current titles.
    await service.updateDocument(admin, { id: first.id, title: 'ADR 1 (cookies)', expectedRevision: 0, operationId: randomUUID() });
    expect((await knowledge.context(admin, first.id)).backlinks.map(edge => edge.relation)).toEqual(['links_to']);

    const guide = await knowledge.guide(admin, workspaceId);
    expect(guide.protocol.markdown).toContain('```amate\ntype:: decision');
    expect(guide.map).toContain(`- ADR 2 [decision] (id: ${second.id}) — Usar OAuth.`);
    expect(guide.stats).toMatchObject({ pages: 2, types: { decision: 2 }, tags: { auth: 1 } });
    expect(guide.hubs[0]).toMatchObject({ id: first.id, linkedFrom: 1 });
    expect(guide.missingPages.map(entry => entry.title)).toEqual(expect.arrayContaining(['Glosario', 'adr 1']));
    expect(guide.recentChanges[0]).toMatchObject({ created: true, editors: [expect.objectContaining({ key: `user:${admin.userId}`, name: 'Ana Agente', kind: 'human' })] });

    expect((await knowledge.entities(admin, { workspaceId })).entities).toEqual(expect.arrayContaining([{ kind: 'code', name: 'assertRole', pages: 1 }, { kind: 'tag', name: 'auth', pages: 1 }]));
    expect((await knowledge.entities(admin, { workspaceId, name: 'assertrole' })).entities[0]).toMatchObject({ name: 'assertRole', mentions: [{ document: expect.objectContaining({ id: second.id }) }] });
    expect((await knowledge.search(admin, { query: 'oauth cookies', workspaceId, type: 'decision', tag: 'auth' })).results.map(result => result.documentId)).toEqual([second.id]);
  });

  it('returns the root AGENTS page as workspace instructions', async () => {
    await page('AGENTS', 'Escribe siempre en español y registra cada cambio.');
    const guide = await knowledge.guide(admin, workspaceId);
    expect(guide.workspaceInstructions).toMatchObject({ markdown: 'Escribe siempre en español y registra cada cambio.', truncated: false });
  });

  it('returns the AGENTS pages of the folders that contain a page, closest first', async () => {
    await page('AGENTS', 'Reglas del espacio.');
    const launch = await service.createDocument(admin, { workspaceId, title: 'Lanzamiento', kind: 'folder' });
    const drafts = await service.createDocument(admin, { workspaceId, title: 'Borradores', kind: 'folder', parentId: launch.id });
    await page('AGENTS', 'Cada dato lleva fuente y fecha.', launch.id);
    await page('agents.md', 'Edita por secciones.', drafts.id);
    const landing = await page('Landing', 'Texto de la landing.', drafts.id);
    const direct = await knowledge.readDocument(admin, landing.id);
    expect(direct.folderInstructions.map(entry => entry.folderId)).toEqual([drafts.id, launch.id]);
    const context = await knowledge.context(admin, landing.id);
    expect(context.folderInstructions.map(entry => [entry.folder, entry.markdown])).toEqual([['Borradores', 'Edita por secciones.'], ['Lanzamiento', 'Cada dato lleva fuente y fecha.']]);
    const guide = await knowledge.guide(admin, workspaceId, landing.id);
    expect(guide.workspaceInstructions).toMatchObject({ markdown: 'Reglas del espacio.' });
    expect(guide.folderInstructions?.map(entry => entry.folderId)).toEqual([drafts.id, launch.id]);
    expect((await knowledge.guide(admin, workspaceId)).folderInstructions).toBeUndefined();
  });

  it('enforces workspace membership, the advanced-reader role and the MCP workspace grant', async () => {
    const secret = await service.createDocument(outsider, { workspaceId: otherWorkspaceId, title: 'Secreto', markdown: 'OAuth consent del otro espacio.' });
    const mine = await page('Mío', `Enlace [ajeno](/app?workspace=${otherWorkspaceId}&document=${secret.id}) sobre OAuth.`);
    await knowledge.search(outsider, { query: 'oauth', workspaceId: otherWorkspaceId });
    // Without a workspace filter the search spans every workspace of the caller, and only those.
    const results = (await knowledge.search(admin, { query: 'oauth consent', limit: 25 })).results;
    expect(results.map(result => result.documentId)).toContain(mine.id);
    expect(results.some(result => result.documentId === secret.id || result.workspaceId === otherWorkspaceId)).toBe(false);
    expect((await knowledge.context(admin, mine.id)).outgoing).toEqual([]);
    await expect(knowledge.context(admin, secret.id)).rejects.toMatchObject({ status: 404 });
    await expect(knowledge.search(admin, { query: 'oauth', workspaceId: otherWorkspaceId })).rejects.toMatchObject({ status: 404 });
    for (const call of [() => knowledge.search(viewer, { query: 'oauth', workspaceId }), () => knowledge.guide(viewer, workspaceId), () => knowledge.context(viewer, mine.id), () => knowledge.entities(viewer, { workspaceId }), () => knowledge.recentChanges(viewer, { workspaceId })]) {
      await expect(call()).rejects.toMatchObject({ status: 403 });
    }
    expect((await knowledge.search(viewer, { query: 'oauth' })).results).toEqual([]);
    const restricted = { ...admin, allowedWorkspaceIds: [] as string[] };
    await expect(knowledge.guide(restricted, workspaceId)).rejects.toMatchObject({ status: 404 });
    expect((await knowledge.search(restricted, { query: 'oauth' })).results).toEqual([]);
  });
});
