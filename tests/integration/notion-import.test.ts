import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeDb, documents, documentSnapshots, getDb, notionConnections, scribaPreferences, user, workspaceMembers, workspaces } from '@amate/db';
import { GET, POST } from '../../apps/web/src/app/api/notion/oauth/route';
import { connectionStatus, connectInternal, disconnect, withNotion } from '../../apps/web/src/lib/notion/connection';
import { findPages } from '../../apps/web/src/lib/notion/api';
import { sendToScriba } from '../../apps/web/src/lib/scriba/service';
import { deliverLocalReply } from '../../apps/web/src/lib/scriba/browser-step';

const session = vi.hoisted(() => ({ user: { id: '' }, session: { id: 'session-one' } }));
vi.mock('../../apps/web/src/lib/auth', async importActual => ({
  ...await importActual<typeof import('../../apps/web/src/lib/auth')>(),
  getAuth: () => ({ api: { getSession: async () => session } }),
}));
const db = getDb();
const { NextRequest }: { NextRequest: new (url: string, init?: RequestInit) => Parameters<typeof POST>[0] } =
  createRequire(new URL('../../apps/web/package.json', import.meta.url))('next/server');
const owner = { userId: randomUUID(), workspaceId: '' };
const other = { userId: randomUUID(), workspaceId: '' };
const pageId = randomUUID();
const page = { id: pageId, object: 'page', properties: { Name: { type: 'title', title: [{ plain_text: 'Notas de campo' }] } }, parent: { type: 'workspace', workspace: true } };
const options = { local: false, locale: 'es' };
const origin = 'http://localhost:3000';
const callback = origin + '/api/notion/oauth';
const filters = () => and(eq(notionConnections.workspaceId, owner.workspaceId), eq(notionConnections.userId, owner.userId));

beforeEach(async () => {
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_MODEL', 'modelo-del-espacio');
  vi.stubEnv('NOTION_CLIENT_ID', 'client-test');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'secret-test');
  owner.workspaceId = other.workspaceId = randomUUID();
  session.user.id = owner.userId;
  session.session.id = 'session-one';
  for (const { userId } of [owner, other]) await db.insert(user).values({ id: userId, name: 'Miembro', email: userId + '@example.test' }).onConflictDoNothing();
  await db.insert(workspaces).values({ id: owner.workspaceId, name: 'Importación', createdBy: owner.userId, scribaModel: 'ollama/modelo-del-espacio' });
  await db.insert(workspaceMembers).values([{ ...owner, role: 'admin' }, { ...other, role: 'editor' }]);
});
afterEach(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, owner.workspaceId));
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});
afterAll(async () => {
  for (const { userId } of [owner, other]) await db.delete(user).where(eq(user.id, userId));
  await closeDb();
});

it('binds OAuth to the initiating member, session and destination, and serializes rotating refresh tokens', async () => {
  const parentId = randomUUID();
  const start = (originHeader: string) => POST(new NextRequest(callback, { method: 'POST', headers: { origin: originHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: owner.workspaceId, parentId }) }));
  expect((await start('https://example.test')).status).toBe(403);
  const begin = await start(origin);
  const cookie = begin.headers.get('set-cookie')!.split(';')[0];
  expect(begin.headers.get('set-cookie')).toContain('HttpOnly');
  const authorize = new URL((await begin.json()).url);
  expect(authorize.origin + authorize.pathname).toBe('https://api.notion.com/v1/oauth/authorize');
  expect(authorize.searchParams.get('redirect_uri')).toBe(callback);
  const state = authorize.searchParams.get('state')!;
  const finish = (query: string) => GET(new NextRequest(callback + '?' + query, { headers: { cookie } }));
  expect((await finish('code=code&state=bad')).status).toBe(400);
  session.session.id = 'another-session';
  expect((await finish('code=code&state=' + state)).status).toBe(400);
  session.session.id = 'session-one';
  expect((await finish('error=access_denied&state=' + state)).headers.get('location')).toContain('notion=cancelled');
  let refreshes = 0, throttled = false;
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (String(url).endsWith('/oauth/token')) {
      expect(new Headers(init.headers).get('authorization')).toBe('Basic ' + Buffer.from('client-test:secret-test').toString('base64'));
      const body = JSON.parse(String(init.body));
      if (body.grant_type === 'authorization_code') {
        expect(body).toEqual({ grant_type: 'authorization_code', code: 'one-use-code', redirect_uri: callback });
        return Response.json({ access_token: 'expired-one', refresh_token: 'old-refresh', workspace_name: 'Equipo' });
      }
      expect(body.refresh_token).toBe('old-refresh');
      refreshes++;
      return Response.json({ access_token: 'current-one', refresh_token: 'next-refresh' });
    }
    expect(String(url)).toBe('https://api.notion.com/v1/search');
    if (new Headers(init.headers).get('authorization') === 'Bearer expired-one') return new Response(null, { status: 401 });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer current-one');
    if (!throttled) { throttled = true; return new Response(null, { status: 429, headers: { 'Retry-After': '0' } }); }
    expect(JSON.parse(String(init.body))).toMatchObject({ query: 'campo', start_cursor: 'cursor', filter: { property: 'object', value: 'page' } });
    return Response.json({ results: [page], next_cursor: null });
  });
  const response = await finish('code=one-use-code&state=' + state);
  const target = new URL(response.headers.get('location')!);
  expect(Object.fromEntries(target.searchParams)).toEqual({ workspace: owner.workspaceId, document: parentId, notion: 'connected' });
  const { connection } = await connectionStatus(owner);
  expect(connection?.name).toBe('Equipo');
  const [stored] = await db.select().from(notionConnections).where(filters());
  expect(stored.credentials).not.toContain('old-refresh');
  expect((await connectionStatus(other)).connection).toBeNull();
  const read = (token: string) => findPages(token, 'campo', 'cursor');
  await expect(withNotion(other, connection!.id, read)).rejects.toMatchObject({ code: 'notion_changed' });
  const [list] = await Promise.all([withNotion(owner, connection!.id, read), withNotion(owner, connection!.id, read)]);
  expect(list.pages).toEqual([{ id: pageId, parentId: null, title: 'Notas de campo' }]);
  expect(refreshes).toBe(1);
});

it('hands a quick import back to the same browser session, workspace, connection and destination only after consent', async () => {
  const parentId = randomUUID();
  const target = { workspaceId: owner.workspaceId, parentId };
  const post = (body: object, cookie = '') => POST(new NextRequest(callback, { method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) }));
  const start = await post({ ...target, quick: true });
  const state = new URL((await start.json()).url).searchParams.get('state');
  const cookie = start.headers.get('set-cookie')!.split(';')[0];
  const finish = (result: string) => GET(new NextRequest(callback + '?state=' + state + '&' + result, { headers: { cookie } }));
  const cancelled = await finish('error=access_denied');
  expect(cancelled.headers.get('location')).toContain('notion=cancelled');
  expect(cancelled.headers.get('set-cookie')).toContain('Max-Age=0');
  expect((await connectionStatus(owner)).connection).toBeNull();
  vi.stubGlobal('fetch', async () => Response.json({ access_token: 'notion-read', refresh_token: 'notion-refresh', workspace_name: 'Equipo' }));
  const accepted = await finish('code=accepted');
  const id = new URL(accepted.headers.get('location')!).searchParams.get('notion');
  const receipt = accepted.headers.get('set-cookie')!.split(';')[0];
  const resume = { ...target, resume: id };
  expect((await post(resume)).status).toBe(400);
  expect((await post(resume, cookie)).status).toBe(400);
  expect((await post({ ...resume, parentId: null }, receipt)).status).toBe(400);
  expect((await post({ ...resume, workspaceId: randomUUID() }, receipt)).status).toBe(400);
  expect((await post({ ...resume, resume: randomUUID() }, receipt)).status).toBe(400);
  session.session.id = 'different-session';
  expect((await post(resume, receipt)).status).toBe(400);
  session.session.id = 'session-one';
  session.user.id = other.userId;
  expect((await post(resume, receipt)).status).toBe(400);
  session.user.id = owner.userId;
  const job = await post(resume, receipt);
  const { connection } = await connectionStatus(owner);
  expect(await job.json()).toEqual({ id, connectionId: connection!.id, parentId });
  expect(job.headers.get('set-cookie')).toContain('Max-Age=0');
  await disconnect(owner, connection!.id);
  expect((await post(resume, receipt)).status).toBe(409);
});

function notionFixture(infer: (prompt: string) => Promise<string> | string) {
  const child = randomUUID();
  const code = '~~~html\n<b>ejemplo</b>\n~~~';
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe('modelo-del-espacio');
      expect(body.tools).toBeUndefined();
      expect(JSON.stringify(body.messages)).not.toContain('internal-token-test');
      const answer = await infer(body.messages.at(-1).content);
      return Response.json({ choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 } });
    }
    expect(new URL(String(url)).origin).toBe('https://api.notion.com');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer internal-token-test');
    if (path === '/v1/users/me') return Response.json({ type: 'bot', bot: { workspace_name: 'Investigación' } });
    if (path.endsWith('/' + pageId)) return Response.json(page);
    if (path.endsWith('/' + pageId + '/markdown')) return Response.json({
      markdown: '# Proyecto\n\n<unknown url="https://www.notion.so/' + child.replaceAll('-', '') + '"/>\n\n' + code +
        '\n\n![Plano](https://example.test/plano.png?X-Amz-Signature=temporary)',
      truncated: true, unknown_block_ids: [child],
    });
    if (path.endsWith('/' + child + '/markdown')) return Response.json({ markdown: '<b>Presupuesto</b> de 42 €', truncated: false, unknown_block_ids: [] });
    throw new Error('Unexpected test request');
  });
}
const input = (connectionId: string) => ({ requestId: randomUUID(), conversationId: randomUUID(), question: 'Importar Notas de campo',
  notionImport: { connectionId, pageId, parentId: null } });

it('creates an adapted, editable snapshot through the actual workspace model and replays a batch without duplicating or billing inference twice', async () => {
  let calls = 0;
  notionFixture(prompt => {
    calls++;
    expect(prompt).toContain('Presupuesto'); expect(prompt).not.toContain('ejemplo');
    return JSON.stringify({ blocks: ['**Presupuesto** de 42 €'] });
  });
  const connection = await connectInternal(owner, { token: 'internal-token-test' });
  const direct = await withNotion(owner, connection.id, token => findPages(token, 'https://www.notion.so/Notas-' + pageId.replaceAll('-', '') + '?source=copy_link'));
  expect(direct.pages.map(p => p.id)).toEqual([pageId]);
  const request = input(connection.id);
  const first = await sendToScriba(owner, owner.workspaceId, request, options);
  expect(first.state).toBe('done');
  const id = first.steps.find(s => s.createdDocumentId)?.createdDocumentId;
  expect(id).toBeTruthy();
  const [snapshot] = await db.select().from(documentSnapshots).where(eq(documentSnapshots.documentId, id!));
  expect(snapshot.state.byteLength).toBeGreaterThan(0);
  expect(snapshot.markdown).toContain('**Presupuesto** de 42 €');
  expect(snapshot.markdown).toContain('<b>ejemplo</b>');
  expect(snapshot.markdown).toContain('[Plano](https://www.notion.so/' + pageId.replaceAll('-', '') + ')');
  expect(snapshot.markdown).not.toContain('X-Amz-Signature');
  const again = await sendToScriba(owner, owner.workspaceId, { ...request, requestId: randomUUID() }, options);
  expect(again.steps.find(s => s.createdDocumentId)?.createdDocumentId).toBe(id);
  expect(calls).toBe(1);
  await expect(sendToScriba(owner, owner.workspaceId, { ...request, notionImport: { ...request.notionImport, pageId: randomUUID() } }, options)).rejects.toMatchObject({ code: 'scriba_conflict' });
});

it('honors a disabled personal model, refuses a partial conversion and rechecks the connection before writing', async () => {
  notionFixture(() => '{"blocks":[]}');
  const connection = await connectInternal(owner, { token: 'internal-token-test' });
  await db.insert(scribaPreferences).values({ ...owner, mode: 'off' });
  const send = () => sendToScriba(owner, owner.workspaceId, input(connection.id), options);
  await expect(send()).rejects.toMatchObject({ code: 'scriba_off' });
  await db.delete(scribaPreferences).where(eq(scribaPreferences.workspaceId, owner.workspaceId));
  await expect(send()).rejects.toMatchObject({ code: 'notion_format' });
  notionFixture(async () => {
    await disconnect(owner, connection.id);
    return JSON.stringify({ blocks: ['**Presupuesto** de 42 €'] });
  });
  await expect(send()).rejects.toMatchObject({ code: 'notion_changed' });
  expect(await db.select({ id: documents.id }).from(documents).where(eq(documents.workspaceId, owner.workspaceId))).toEqual([]);
});

it('uses the member’s browser model for the import and denies further imports after loss of editor access', async () => {
  notionFixture(() => { throw new Error('Unexpected workspace model'); });
  const connection = await connectInternal(other, { token: 'internal-token-test' });
  await db.insert(scribaPreferences).values({ ...other, mode: 'ollama', model: 'personal-model' });
  const request = input(connection.id);
  let selected: string | undefined;
  const turn = await sendToScriba(other, other.workspaceId, request, { ...options, transport: {
    signal: AbortSignal.timeout(10000),
    send(step) {
      if (step.type !== 'ollama') throw new Error('Expected Ollama inference');
      selected = JSON.parse(step.body).model;
      void deliverLocalReply(other, other.workspaceId, { requestId: request.requestId, step: step.step, reply: {
        ok: true, body: JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify({ blocks: ['**Presupuesto** de 42 €'] }) } }] }),
      } });
    },
  } });
  expect(turn.state).toBe('done');
  expect(selected).toBe('personal-model');
  await db.update(workspaceMembers).set({ role: 'reader' })
    .where(and(eq(workspaceMembers.userId, other.userId), eq(workspaceMembers.workspaceId, other.workspaceId)));
  await expect(sendToScriba(other, other.workspaceId, input(connection.id), options)).rejects.toMatchObject({ code: 'forbidden' });
});
