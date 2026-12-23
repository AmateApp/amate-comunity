import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  closeDb,
  documents,
  documentHighlights,
  getDb,
  scribaTurns,
  aiUsage,
  user,
  workspaceMembers,
  workspaces,
} from '../../packages/db/src';
import {
  configureScriba,
  scribaHistory,
  scribaHistoryPage,
  scribaSettings,
  sendToScriba,
  setConversationMemory,
} from '../../apps/web/src/lib/scriba/service';
import { confirmTemporal } from '../../apps/web/src/lib/temporal/commands';
import { sourceOptions } from '../../apps/web/src/lib/temporal/source';
import { service } from '../../apps/web/src/lib/service';
import { captureHighlights } from '../../apps/web/src/lib/highlights';
import { usesLocalCodex } from '../../apps/web/src/lib/scriba/runtime';

vi.mock('../../apps/web/node_modules/next/headers.js', () => ({
  headers: async () => new Headers({host:new URL(process.env.BETTER_AUTH_URL!).host}),
  cookies: async () => ({get:()=>undefined}),
}));
const db = getDb();
const admin = { userId: randomUUID() },
  reader = { userId: randomUUID() };
const w = randomUUID(),
  other = randomUUID(),
  model = 'ollama/qwen3:1.7b';
const prompts: string[] = [];
const modelCalls: string[] = [];
const options = { local: false, locale: 'es' };

beforeAll(async () => {
  vi.stubEnv('KNOWLEDGE_EMBEDDINGS', 'off');
  for (const actor of [admin, reader])
    await db.insert(user).values({ id: actor.userId, email: actor.userId + '@example.test', name: 'Amber QA' });
  for (const id of [w, other]) {
    await db.insert(workspaces).values({ id, name: 'Workspace', createdBy: admin.userId });
    await db.insert(workspaceMembers).values({ workspaceId: id, userId: admin.userId, role: 'admin' });
  }
  await db.insert(workspaceMembers).values({ workspaceId: w, userId: reader.userId, role: 'viewer' });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init?.body));
      body.prompt = body.messages;
      prompts.push(JSON.stringify(body.prompt));
      modelCalls.push('ollama/' + body.model);
      const tool = body.prompt.some((m: { role: string }) => m.role === 'tool');
      const beforeCoverage = JSON.stringify(body.prompt).includes('¿Y en septiembre de 2024?');
      const temporal = beforeCoverage || JSON.stringify(body.prompt).includes('¿Qué plazo aplicaba el 5 de noviembre de 2025?');
      if (tool) expect(JSON.stringify(body.prompt)).toContain(beforeCoverage ? 'no_record' : temporal ? '30 días' : 'Carpeta por Ollama');
      const result = {
        content: tool
          ? [{ type: 'text', text: temporal ? 'El registro indica 30 días.' : 'Creé la carpeta solicitada.' }]
          : [
              {
                type: 'tool-call',
                toolCallId: 'call-1',
                toolName: temporal ? 'query_temporal_memory' : 'create_document',
                input: temporal ? JSON.stringify({ query: 'plazo', validAt: beforeCoverage ? '2024-09-05' : '2025-11-05', workspaceId: other }) : JSON.stringify({ kind: 'folder', title: 'Carpeta por Ollama', workspaceId: other }),
              },
            ],
        finishReason: { unified: tool ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 80 }, outputTokens: { total: 30 } },
        warnings: [],
      };
      const part = result.content[0];
      const message = 'text' in part ? {role:'assistant',content:part.text} : {
        role:'assistant', content:null, tool_calls:[{id:'call-1',type:'function',function:{name:part.toolName,arguments:part.input}}],
      };
      return Response.json({id:randomUUID(), created:1, model:body.model,
        choices:[{index:0, message, finish_reason:tool ? 'stop' : 'tool_calls'}],
        usage:{prompt_tokens:80,completion_tokens:30,total_tokens:110}});
    }
    throw new Error('Unexpected test upstream ' + url.hostname);
  });
});
afterAll(async () => {
  for (const id of [w, other]) await db.delete(workspaces).where(eq(workspaces.id, id));
  for (const actor of [admin, reader]) await db.delete(user).where(eq(user.id, actor.userId));
  await closeDb();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('routes the saved model through Ollama, records both steps and pins MCP writes to the current workspace', async () => {
  expect(modelCalls).toEqual([]);
  expect((await scribaSettings(admin, w, 'US')).models.map((m) => m.id)).toEqual([model]);
  await expect(configureScriba(admin, w, { model: 'test/text-only' })).rejects.toMatchObject({ code: 'model' });
  await configureScriba(admin, w, { model });
  const input = { requestId: randomUUID(), question: 'Crea la carpeta.' };
  const turn = await sendToScriba(admin, w, input, options);
  expect(turn.answer).toContain('Creé');
  expect((await sendToScriba(admin, w, input, options)).answer).toBe(turn.answer);
  expect(modelCalls).toEqual([model, model]);
  const rows = await db.select().from(documents).where(eq(documents.title, 'Carpeta por Ollama'));
  expect(rows.filter((row) => row.workspaceId === w)).toHaveLength(1);
  expect(rows.filter((row) => row.workspaceId === other)).toHaveLength(0);
  const [usage] = await db
    .select()
    .from(aiUsage)
    .where(eq(aiUsage.workspaceId, w));
  expect(usage).toMatchObject({
    inputTokens: 160,
    outputTokens: 60,
    state: 'done',
    reservedMicros: 0,
  });
  expect(usage).not.toHaveProperty('question');
  expect(usage).not.toHaveProperty('answer');
  expect(usage.chargeMicros).toBe(0);
  expect(await scribaHistory(reader, w)).toEqual([]);
  expect(await scribaHistory(admin, other)).toEqual([]);
  await expect(scribaHistory(reader, other)).rejects.toMatchObject({ status: 404 });
  await expect(configureScriba(reader, w, { model })).rejects.toMatchObject({ status: 403 });
  await expect(configureScriba(admin, w, { model: 'test/expensive' })).rejects.toMatchObject({ code: 'model' });
  expect(modelCalls).toHaveLength(2);
});

it('uses authorized highlight evidence in inference, retains it on replay, and checks revocation', async () => {
  const workspaceId = randomUUID(), documentId = randomUUID(), mark = randomUUID();
  const key = 'user:' + admin.userId;
  await db.insert(workspaces).values({ id: workspaceId, name: 'Marcas', createdBy: admin.userId, scribaModel: model });
  try {
    await db.insert(workspaceMembers).values({ workspaceId, userId: admin.userId, role: 'admin' });
    await db.insert(documents).values({ id: documentId, title: 'Evidencia', workspaceId, contentRevision: 'rev1', annotationsRevision: 2, createdBy: admin.userId });
    await db.insert(documentHighlights).values({
      id: mark, documentId, workspaceId, color: '#9FCBE3', annotationRevision: 2,
      author: { key, name: 'Ana', kind: 'human', source: 'member', userId: admin.userId, clientId: null, image: null },
      segments: ['resolved', 'detached'].map((status, i) => ({ blockId: 'paragraph', sectionId: 'preamble',
        start: '1', end: '2', exact: i ? 'descartado-42' : 'evidencia-42', prefix: '', suffix: '', status: status as 'resolved' | 'detached' })),
    });
    const input = { requestId: randomUUID(), question: 'Crea una carpeta según los subrayados.', highlights: { documentId, authorKeys: [key] } };
    await expect(sendToScriba(admin, workspaceId, { ...input, highlights: { ...input.highlights, text: 'inventado' } }, options)).rejects.toThrow();
    const before = prompts.length;
    const turn = await sendToScriba(admin, workspaceId, input, options);
    expect(prompts[before]).toContain('evidencia-42');
    expect(prompts[before]).not.toContain('descartado-42');
    expect(turn.highlights).toMatchObject({ documentId, count: 1, partial: false });
    await db.update(documentHighlights).set({ deletedAt: new Date() }).where(eq(documentHighlights.id, mark));
    const calls = prompts.length;
    expect((await sendToScriba(admin, workspaceId, input, options)).highlights).toEqual(turn.highlights);
    expect(prompts).toHaveLength(calls);
    const [saved] = await db.select().from(scribaTurns).where(eq(scribaTurns.requestId, input.requestId));
    expect(saved.highlightEvidence).toMatchObject({ documentId, contentRevision: 'rev1', annotationsRevision: 2,
      quotes: [{ highlightId: mark, color: '#9FCBE3', text: 'evidencia-42', annotationRevision: 2, weight: 2, author: { key } }] });
    await expect(sendToScriba(admin, workspaceId, { ...input, highlights: { documentId, authorKeys: [] } }, options)).rejects.toMatchObject({ status: 409 });
    // A second page may contain the first usable quote. The reference
    // remains pinned to that mark if the context budget splits its text.
    await db.insert(documentHighlights).values(Array.from({ length: 21 }, (_, i) => ({
      id: randomUUID(), documentId, workspaceId, color: '#9FCBE3', createdAt: new Date(1_700_000_000_000 + i),
      author: { key, name: 'Ana', kind: 'human' as const, source: 'member' as const, userId: admin.userId, clientId: null, image: null },
      segments: [{ blockId: 'a', sectionId: 'preamble', start: '1', end: '2', prefix: '', suffix: '',
        exact: i === 20 ? 'cita '.repeat(3000) : 'excluido', status: i === 20 ? 'resolved' as const : 'ambiguous' as const }],
    })));
    const partial = await db.transaction(tx => captureHighlights(tx, admin, workspaceId, input.highlights, 'es'));
    expect(partial).toMatchObject({ partial: true, nextOffset: 20,
      quotes: [{ weight: 2, truncated: true, text: expect.stringMatching(/^cita /) }] });
    expect(partial.quotes[0].text.length).toBeLessThan(15000);
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, documentId));
    await expect(sendToScriba(admin, workspaceId, input, options)).rejects.toMatchObject({ status: 404 });
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  }
});

it('isolates concurrent requests and removes the private transcript when membership ends', async () => {
  await db
    .insert(scribaTurns)
    .values({
      id: randomUUID(),
      workspaceId: w,
      userId: reader.userId,
      role: 'viewer',
      requestId: randomUUID(),
      question: 'En curso',
    });
  await expect(
    sendToScriba(reader, w, { requestId: randomUUID(), question: 'Otra' }, options),
  ).rejects.toMatchObject({ code: 'scriba_busy' });
  await expect(setConversationMemory(reader, w, 'default', false)).rejects.toMatchObject({ code: 'scriba_busy' });
  await db
    .delete(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, w), eq(workspaceMembers.userId, reader.userId)));
  await db.insert(workspaceMembers).values({ workspaceId: w, userId: reader.userId, role: 'viewer' });
  expect(await scribaHistory(reader, w)).toEqual([]);
});

it('enables the subscription only on loopback development servers', () => {
  vi.stubEnv('AMATE_SCRIBA_RUNTIME', 'codex-local');
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('NODE_ENV', 'development');
  expect(usesLocalCodex('http://localhost:3015', 'http://127.0.0.1:3015')).toBe(true);
  expect(usesLocalCodex('https://app.example', 'http://127.0.0.1:3015')).toBe(false);
  vi.stubEnv('VERCEL', '1');
  expect(usesLocalCodex('http://localhost', 'http://localhost')).toBe(false);
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('NODE_ENV', 'production');
  expect(usesLocalCodex('http://localhost', 'http://localhost')).toBe(false);
});

it('provisions a single private Yjs notebook and erases its pages and edit replays with membership', async () => {
  const { explicitMemoryNote, memoryFolder, readMemoryContext, rememberQuote } = await import('../../apps/web/src/lib/scriba/memory');
  const { resolveDocumentRole, operations, documentSnapshots } = await import('../../packages/db/src');
  const { service } = await import('../../apps/web/src/lib/service');
  const { knowledge } = await import('../../apps/web/src/lib/knowledge');
  const { publicNodes } = await import('../../apps/web/src/lib/publication/publication');
  expect(await readMemoryContext(reader, w, 'es')).toBe('');
  const first = await Promise.all([memoryFolder(reader, w, 'es'), memoryFolder(reader, w, 'en')]);
  expect(first[0].map(page => page.id)).toEqual(first[1].map(page => page.id));
  expect(first.map(pages => pages[0].title)).toEqual(['Memoria Ambar', 'Amber memory']);
  expect(first[0].map(page => page.entry)).toEqual(['folder', 'guide', 'notes']);
  const folder = first[0][0].id;
  await db.update(documents).set({ title: 'Memoria Scriba' }).where(eq(documents.id, folder));
  expect((await memoryFolder(reader, w, 'en'))[0]).toMatchObject({ id: folder, title: 'Amber memory' });
  expect((await service.documentDetails(reader, folder, 'es')).title).toBe('Memoria Ambar');
  const notes = first[0][2].id, guide = first[0][1].id;
  const owner = { userId: reader.userId, workspaceId: w, documentId: notes, pageOnly: true };
  expect(await resolveDocumentRole(db, { ...owner, allowScribaMemory: true })).toBe('editor');
  expect(await resolveDocumentRole(db, { ...owner, documentId: guide, allowScribaMemory: true })).toBe('reader');
  expect(await resolveDocumentRole(db, owner)).toBeUndefined();
  expect(await resolveDocumentRole(db, { ...owner, userId: admin.userId, allowScribaMemory: true })).toBeUndefined();
  expect(await service.listDocuments(admin, w)).not.toContainEqual(expect.objectContaining({ id: notes }));
  await expect(service.readDocument(admin, notes)).rejects.toMatchObject({ status: 404 });
  expect((await knowledge.search(admin, { workspaceId: w, query: 'memoria memory' })).results.map(row => row.documentId)).not.toContain(guide);
  expect(await knowledge.conversationLocations(admin, w, 'Busca Mis recuerdos y Memoria Scriba', notes)).toMatchObject({
    openLocation: undefined, namedLocations: [],
  });
  expect((await publicNodes(w)).map(row => row.id)).not.toContain(notes);
  const [snapshot] = await db.select().from(documentSnapshots).where(eq(documentSnapshots.documentId, guide));
  expect(snapshot.state.length).toBeGreaterThan(25);
  expect(snapshot.markdown).toMatch(/Tu compañero lee|Your companion reads/);
  expect((await memoryFolder(admin, w, 'es'))[2].id).not.toBe(notes);
  await expect(service.editDocument(reader, { id: guide, expectedRevision: snapshot.revision, markdown: 'No permitido', operationId: randomUUID() }))
    .rejects.toMatchObject({ status: 403 });
  for (const id of [first[0][0].id, guide, notes])
    await expect(service.deleteDocument(reader, { id, expectedRevision: 0, operationId: randomUUID() })).rejects.toMatchObject({ status: 404 });
  await expect(memoryFolder(reader, other, 'es')).rejects.toMatchObject({ status: 404 });
  await expect(rememberQuote(reader, w, 'es', 'Otra cosa', 'un dato de una página')).rejects.toMatchObject({ code: 'scriba_quote' });
  expect(explicitMemoryNote('Please remember that I like brief titles. What is next?')).toEqual({ quote: 'I like brief titles', standalone: false });
  expect(explicitMemoryNote('Guarda «los lunes» en mi memoria.')).toEqual({ quote: 'los lunes', standalone: true });
  expect(explicitMemoryNote('Recuerda que leo los lunes. Guarda exactamente «leo los lunes» en mi memoria personal.')).toEqual({ quote: 'leo los lunes', standalone: true });
  expect(explicitMemoryNote('No recuerdes que me gusta el té')).toBeUndefined();
  expect(explicitMemoryNote('¿Recuerdas que lo hablamos?')).toBeUndefined();
  expect(explicitMemoryNote('Recuerda que mi contraseña es secreta')).toBeUndefined();
  const opId = randomUUID();
  await db.insert(operations).values({ id: opId, userId: reader.userId, documentId: notes, kind: 'edit', fingerprint: 'test', result: 'private' });
  await db.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, w), eq(workspaceMembers.userId, reader.userId)));
  expect(await db.select().from(documents).where(eq(documents.id, notes))).toHaveLength(0);
  expect(await db.select().from(documentSnapshots).where(eq(documentSnapshots.documentId, guide))).toHaveLength(0);
  expect(await db.select().from(operations).where(eq(operations.id, opId))).toHaveLength(0);
});

it('recalls past questions across threads within the current member, workspace and role', async () => {
  const { listConversations, recallQuestions, updateSession } = await import('../../apps/web/src/lib/scriba/conversations');
  const actor = { userId: randomUUID() };
  await db.insert(user).values({ id: actor.userId, email: actor.userId + '@example.test', name: 'Notes' });
  try {
    await db.insert(workspaceMembers).values([w, other].map(workspaceId => ({ workspaceId, userId: actor.userId, role: 'reader' as const })));
    const thread = randomUUID();
    const base = { workspaceId: w, userId: actor.userId, state: 'done' as const, conversationId: thread, answer: 'answer' };
    await db.insert(scribaTurns).values([
      { ...base, id: randomUUID(), requestId: randomUUID(), role: 'reader', question: 'Proyecto Boreal' },
      { ...base, id: randomUUID(), requestId: randomUUID(), role: 'admin', question: 'Boreal privado' },
      { ...base, id: randomUUID(), requestId: randomUUID(), role: 'reader', workspaceId: other, question: 'Boreal externo' },
      { ...base, id: randomUUID(), requestId: randomUUID(), role: 'reader', userId: admin.userId, question: 'Boreal ajeno' },
    ]);
    expect((await recallQuestions(actor, w, randomUUID(), 'Boreal')).map(result => result.question)).toEqual(['Proyecto Boreal']);
    expect(await listConversations(actor, w)).toEqual([{ id: thread, pinned: false, title: 'Proyecto Boreal', result: null, state: 'done', updatedAt: expect.stringMatching(/T/) }]);
    expect(await scribaHistory(actor, w, 'default')).toEqual([]);
    expect((await scribaHistoryPage(actor, w, thread)).memoryEnabled).toBe(true);
    await setConversationMemory(actor, w, thread, false);
    expect((await scribaHistoryPage(actor, w, thread)).memoryEnabled).toBe(false);
    expect((await scribaHistoryPage(actor, w, 'default')).memoryEnabled).toBe(true);
    expect((await scribaHistoryPage(actor, other, thread)).memoryEnabled).toBe(true);
    expect((await scribaHistoryPage(admin, w, thread)).memoryEnabled).toBe(true);
    expect(await recallQuestions(actor, w, randomUUID(), 'Boreal')).toEqual([]);

    await db.insert(scribaTurns).values({ ...base, id: randomUUID(), requestId: randomUUID(), role: 'reader',
      question: 'Boreal en modo privado', memoryEnabled: false });
    await setConversationMemory(actor, w, thread, true);
    expect((await recallQuestions(actor, w, randomUUID(), 'Boreal')).map(row => row.question)).toEqual(['Proyecto Boreal']);
    // Another tab enabled memory after this composer showed private mode. Keep its draft out of storage.
    const draft = { requestId: randomUUID(), conversationId: thread, question: 'Borrador privado', expectedMemoryEnabled: false };
    await expect(sendToScriba(actor, w, draft, options)).rejects.toMatchObject({ code: 'scriba_memory_changed' });
    expect(await db.select({ id: scribaTurns.id }).from(scribaTurns).where(eq(scribaTurns.requestId, draft.requestId))).toEqual([]);

    // The first empty chat can reuse the legacy "default" ID after its old session is deleted.
    await setConversationMemory(actor, w, 'default', false);
    await db.insert(scribaTurns).values({ ...base, id: randomUUID(), requestId: randomUUID(), conversationId: 'default',
      role: 'reader', question: 'Primera conversación', memoryEnabled: false });
    await updateSession(actor, w, 'default', { conversationDeleted: true });
    expect(await scribaHistoryPage(actor, w, 'default')).toMatchObject({ memoryEnabled: true, turns: [] });

    await setConversationMemory(actor, w, thread, false);
    await updateSession(actor, w, thread, { conversationDeleted: true });
    expect((await scribaHistoryPage(actor, w, thread)).memoryEnabled).toBe(false); // The admin-only turn still belongs to this chat.
  } finally { await db.delete(user).where(eq(user.id, actor.userId)); }
});

it('pages long conversations in order and scopes the cursor to the same member and thread', async () => {
  const thread = randomUUID();
  const time = new Date();
  const batch = Array.from({ length: 45 }, (_, i) => ({
    id: randomUUID(), userId: admin.userId, workspaceId: other, conversationId: thread, requestId: randomUUID(),
    role: 'admin' as const, state: 'done' as const, question: 'Pregunta ' + i, answer: 'Sí', createdAt: time,
  }));
  await db.insert(scribaTurns).values(batch);
  const page = await scribaHistoryPage(admin, other, thread);
  expect(page.hasOlder).toBe(true);
  expect(page.turns).toHaveLength(40);
  const earlier = await scribaHistoryPage(admin, other, thread, page.turns[0].requestId);
  expect(earlier.hasOlder).toBe(false);
  expect(earlier.turns).toHaveLength(5);
  expect(new Set([...earlier.turns, ...page.turns].map(row => row.requestId)).size).toBe(45);
  await expect(scribaHistoryPage(admin, other, 'default', page.turns[0].requestId)).rejects.toMatchObject({ status: 404 });
});

it('reaches every saved session beyond sixty, with tied timestamps, old default IDs and current role restrictions', async () => {
  const { conversationPage, renameConversation, updateSession } = await import('../../apps/web/src/lib/scriba/conversations');
  const actor = { userId: randomUUID() };
  await db.insert(user).values({ id:actor.userId, name:'Historial', email:actor.userId + '@example.test' });
  try {
    await db.insert(workspaceMembers).values([w, other].map(workspaceId => ({ workspaceId, userId:actor.userId, role:'reader' as const })));
    const ids = ['default', ...Array.from({length:65}, () => randomUUID())];
    const stamp = new Date('2025-05-12T16:00:00Z');
    const make = (id: string, index: number) => ({ id:randomUUID(), requestId:randomUUID(), conversationId:id, createdAt:stamp,
      workspaceId:w, userId:actor.userId, role:'reader' as const, state:'done' as const, question:'Sesión ' + index, answer:'Listo' });
    await db.insert(scribaTurns).values([...ids.map(make),
      { ...make(randomUUID(),66), role:'admin' }, { ...make(randomUUID(),67), workspaceId:other },
      { ...make(randomUUID(),68), userId:admin.userId }, { ...make(randomUUID(),69), question:'' }]);
    const recent = await conversationPage(actor, w, {limit:5});
    expect(recent.items).toHaveLength(5);
    const seen = [...recent.items];
    let cursor = recent.nextCursor;
    while (cursor && seen.length <= ids.length) {
      const page = await conversationPage(actor, w, {cursor});
      seen.push(...page.items); cursor = page.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(seen.map(s => s.id)).toEqual([...ids].sort().reverse());
    const oldest = seen.at(-1)!;
    await renameConversation(actor, w, oldest.id, 'Sesión recuperada');
    expect((await conversationPage(actor,w,{id:oldest.id})).items[0].title).toBe('Sesión recuperada');
    await db.insert(scribaTurns).values({ ...make(oldest.id, 100), answer: 'Buscamos facturas pendientes' });
    expect((await conversationPage(actor,w,{query:'factura pendiente'})).items.map(s => s.id)).toEqual([oldest.id]);
    expect((await conversationPage(actor,w,{from:'2025-05-13T00:00:00Z'})).items).toEqual([]);
    await updateSession(actor,w,oldest.id,{conversationPinned:true});
    const first = await conversationPage(actor,w,{limit:1});
    expect(first.items[0]).toMatchObject({id:oldest.id, pinned:true});
    expect((await conversationPage(actor,w,{cursor:first.nextCursor!})).items[0].id).toBe(seen[0].id);
    await updateSession(actor,w,oldest.id,{conversationDeleted:true});
    expect((await conversationPage(actor,w,{query:'facturas'})).items).toEqual([]);
    await expect(conversationPage(actor,w,{cursor:'incorrecto'})).rejects.toThrow();
    await expect(renameConversation(actor,w,randomUUID(),'Ajena')).rejects.toMatchObject({status:404});
  } finally { await db.delete(user).where(eq(user.id,actor.userId)); }
});

it('uses only temporal evidence for past validity in a private chat and cites the returned event', async () => {
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: 'Historial', createdBy: admin.userId, scribaModel: model });
  try {
    await db.insert(workspaceMembers).values({ workspaceId, userId: admin.userId, role: 'admin' });
    const { id } = await service.createDocument(admin, { workspaceId, title: 'Las condiciones', markdown: '# Actualmente 99 días\n\nEl plazo aplicable era de 30 días. Actualmente 99 días.' });
    const source = await sourceOptions(admin, id, {});
    const { blockId, blockHash } = source.paragraphs[0];
    const saved = await confirmTemporal(admin, id, { kind: 'set', name: 'Plazo', value: '30 días', operationId: randomUUID(),
      expectedTopicRevision: 0, validFrom: '2025-01-01', quote: 'El plazo aplicable era de 30 días.', quoteStart: 0,
      blockId, blockHash, expectedContentRevision: source.revision });
    const question = '¿Qué plazo aplicaba el 5 de noviembre de 2025?';
    const start = prompts.length;
    await setConversationMemory(admin, workspaceId, 'default', false);
    const result = await sendToScriba(admin, workspaceId, { requestId: randomUUID(), documentId: id, question, expectedMemoryEnabled: false }, options);
    expect(result.answer).toContain('30 días');
    expect(result.answer).toContain('temporalEvent=' + saved.eventId);
    expect(result.answer).toContain('validAt=2025-11-05');
    expect(prompts.slice(start).join(' ')).not.toContain('99 días');
    expect(result.steps.map(step => step.tool)).toContain('query_temporal_memory');
    expect(result.steps.map(step => step.tool)).not.toContain('search_knowledge');
    const ask = (question: string) => sendToScriba(admin, workspaceId, {
      requestId: randomUUID(), documentId: id, question, expectedMemoryEnabled: false,
    }, options);
    const missing = await ask('¿Y en septiembre de 2024?');
    expect(missing.answer).toBe('Sin registro para esa fecha en las fuentes consultadas.');
    expect(missing.steps.map(step => step.tool)).toContain('query_temporal_memory');
    expect(prompts.slice(start).join(' ')).not.toContain('99 días');
    const count = prompts.length;
    expect((await ask('¿Qué plazo aplicaba el 11/05/2025?')).answer).toContain('AAAA-MM-DD');
    expect(prompts.length).toBe(count);
  } finally { await db.delete(workspaces).where(eq(workspaces.id, workspaceId)); }
});
