import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import * as Y from 'yjs';
import { MessageType } from '@hocuspocus/provider';
import { test, expect, type APIRequestContext, type Page, type WebSocketRoute } from '@playwright/test';
import { getDocumentBlockIds, readDocument } from '../../packages/editor/src/index';
import { collaborationConnectionTimeoutMs } from '../../apps/web/src/lib/collaboration-timeout';
import { registerTestAccount } from '../support/email-accounts';

// Playwright must intercept the session requests used to simulate server failures.
test.use({ serviceWorkers: 'block' });

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Compatibility regressions require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
const compatibilityMessage = 'El servidor de colaboración necesita actualizarse antes de abrir este documento. Cerrar sesión no lo resuelve. Tus cambios locales se conservan.';
type Content = { id: string; markdown: string; revision: string };

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { data, headers: { Origin: origin } } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

function collaborationOrigin() {
  const publicUrl = process.env.COLLABORATION_PUBLIC_URL;
  if (!publicUrl || !['localhost', '127.0.0.1'].includes(new URL(publicUrl).hostname)) throw new Error('Compatibility socket checks require the local collaboration service.');
  return new URL(publicUrl).origin;
}

async function fixture(page: Page, suffix: string, markdown = 'Una **idea** ya guardada.') {
  const account = await registerTestAccount(page.request, { name: 'Editora de compatibilidad', email: `compatibility-${suffix}@example.test`, password: `Compatibility-${suffix}!` });
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Compatibilidad ${suffix.slice(0, 8)}` });
  const document = await api<Content>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Un documento conservado', markdown });
  return { account, workspace, document, location: url(`/app?workspace=${workspace.id}&document=${document.id}`) };
}

async function pendingCache(documentId: string) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)) throw new Error('Pending cache fixtures require the disposable local database.');
  const database = new Client({ connectionString: databaseUrl });
  const state = new Y.Doc();
  await database.connect();
  try {
    const snapshots = await database.query<{ state: Buffer }>('select state from document_snapshots where document_id = $1 order by created_at desc, id desc limit 1', [documentId]);
    expect(snapshots.rowCount).toBe(1);
    Y.applyUpdate(state, snapshots.rows[0].state);
    const paragraph = state.getXmlFragment('default').get(0) as Y.XmlElement;
    const text = paragraph.toArray().find(node => node instanceof Y.XmlText) as Y.XmlText;
    text.insert(text.length, ' Un cambio pendiente que debe sobrevivir.');
    return { update: Array.from(Y.encodeStateAsUpdate(state)), markdown: readDocument(state).markdown };
  } finally { state.destroy(); await database.end(); }
}

async function seedCache(page: Page, name: string, update: number[]) {
  await page.evaluate(async ({ name, update }) => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name, 1);
      open.onupgradeneeded = () => { open.result.createObjectStore('updates', { autoIncrement: true }); open.result.createObjectStore('custom'); };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction('updates', 'readwrite');
        transaction.objectStore('updates').add(Uint8Array.from(update));
        transaction.onerror = () => { database.close(); reject(transaction.error); };
        transaction.oncomplete = () => { database.close(); resolve(); };
      };
    });
  }, { name, update });
}

async function readCache(page: Page, name: string) {
  return page.evaluate(async name => new Promise<{ keys: IDBValidKey[]; updates: number[][] }>((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const transaction = database.transaction('updates', 'readonly');
      const store = transaction.objectStore('updates');
      const keys = store.getAllKeys();
      const values = store.getAll();
      transaction.onerror = () => { database.close(); reject(transaction.error); };
      transaction.oncomplete = () => {
        database.close();
        resolve({ keys: keys.result, updates: (values.result as Uint8Array[]).map(value => Array.from(value)) });
      };
    };
  }), name);
}

// Hocuspocus document messages use a UTF-8 document name, message type, and
// UTF-8 payload, with lib0 variable-length integer prefixes for each string.
function documentMessage(documentId: string, type: MessageType, payload: string): Buffer {
  const integer = (value: number) => {
    const bytes: number[] = [];
    while (value > 127) { bytes.push((value & 127) | 128); value >>>= 7; }
    return Buffer.from([...bytes, value]);
  };
  const name = Buffer.from(documentId);
  const content = Buffer.from(payload);
  return Buffer.concat([integer(name.length), name, integer(type), integer(content.length), content]);
}

test('an incompatible collaboration session preserves pending local changes and retries against the updated service', async ({ page }, info) => {
  test.setTimeout(90_000);
  const data = await fixture(page, randomUUID());
  const cached = await pendingCache(data.document.id);
  const cacheName = `amate:${data.account.user.id}:${data.document.id}`;
  await page.goto(url(`/app?workspace=${data.workspace.id}&view=all`));
  await seedCache(page, cacheName, cached.update);
  const cacheBefore = await readCache(page, cacheName);
  const sockets: string[] = [];
  page.on('websocket', socket => { if (new URL(socket.url()).origin === collaborationOrigin()) sockets.push(socket.url()); });
  const sessionPath = url(`/api/documents/${data.document.id}/session`);
  await page.route(sessionPath, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'collaboration_version_mismatch', message: compatibilityMessage } }) }));
  await page.goto(data.location);
  const screen = page.getByRole('dialog', { name: 'a·mate', exact: true });
  await expect(screen).toHaveAttribute('data-state', 'error');
  await expect(screen).toContainText(compatibilityMessage);
  await expect(screen).toContainText('No se pudo cargar el editor');
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toHaveCount(0);
  expect(sockets).toEqual([]);
  expect(await readCache(page, cacheName)).toEqual(cacheBefore);
  expect((await api<Content>(page.request, `/api/documents/${data.document.id}`)).markdown).toBe(data.document.markdown);
  await page.screenshot({ path: info.outputPath('collaboration-version-mismatch.png'), fullPage: true, animations: 'disabled' });

  await page.unroute(sessionPath);
  await screen.getByRole('button', { name: 'Reintentar', exact: true }).click();
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Un cambio pendiente que debe sobrevivir.');
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${data.document.id}`)).markdown, { timeout: 30_000 }).toBe(cached.markdown);
  await expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });
  await expect(page.locator('.document-notice')).toHaveCount(0);
  expect(sockets.length).toBeGreaterThan(0);
});

test('a specific save error remains visible after document and WebSocket closure without exposing raw reasons', async ({ page }) => {
  test.setTimeout(90_000);
  const data = await fixture(page, randomUUID());
  let client: WebSocketRoute | undefined;
  let server: WebSocketRoute | undefined;
  await page.routeWebSocket(candidate => candidate.origin === collaborationOrigin(), route => {
    client = route;
    server = route.connectToServer();
  });
  await page.goto(data.location);
  await expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });
  expect(client).toBeDefined();
  expect(server).toBeDefined();
  const message = 'No pudimos guardar este cambio. La versión del servidor debe actualizarse y tus cambios siguen en este dispositivo.';
  const rawReason = 'internal-fixture-details-must-not-be-shown';
  client!.send(documentMessage(data.document.id, MessageType.Stateless, JSON.stringify({ type: 'save-error', message })));
  await expect(page.locator('.document-notice div > span')).toHaveText(message);
  // Match Hocuspocus's document-level close, then close the actual transport.
  client!.send(documentMessage(data.document.id, MessageType.CLOSE, rawReason));
  await expect(page.locator('.document-notice div > span')).toHaveText(message);
  await client!.close({ code: 1000, reason: rawReason });
  await server!.close({ code: 1000, reason: rawReason });
  await expect(page.locator('.document-notice div > span')).toHaveText(message);
  await expect(page.locator('.document-notice strong')).toHaveText('No se pudo guardar');
  const draft = page.getByLabel('Contenido del documento, solo lectura', { exact: true });
  await expect(draft).toContainText('Una idea ya guardada.');
  await expect(draft).toHaveAttribute('contenteditable', 'false');
  await expect(page.locator('body')).not.toContainText(rawReason);
  await expect(page.locator('body')).not.toContainText('El servidor cerró la sesión de este documento.');
});

test('joining two saved empty paragraphs keeps the surviving block when the document reopens', async ({ page }) => {
  const data = await fixture(page, randomUUID(), '');
  const content = () => api<Content>(page.request, `/api/documents/${data.document.id}`);
  await page.goto(data.location);
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  const paragraphs = editor.locator('p');
  const status = page.locator('.document-live-tools .save-status');
  await expect(status).toHaveAttribute('data-state', 'saved');
  await editor.click();
  await editor.press('Enter');
  await expect(paragraphs).toHaveCount(2);
  const rightId = await paragraphs.nth(1).getAttribute('data-block-id');
  expect(rightId).toBeTruthy();
  await expect.poll(async () => (await content()).revision).not.toBe(data.document.revision);
  const splitRevision = (await content()).revision;

  await editor.press('Backspace');
  await expect(paragraphs).toHaveCount(1);
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect.poll(async () => (await content()).revision).not.toBe(splitRevision);
  await page.reload();
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(paragraphs).toHaveCount(1);
  await expect(paragraphs).toHaveAttribute('data-block-id', rightId!);
  await expect(page.locator('.document-notice')).toHaveCount(0);
});

test('an unsent split and join recover from the local cache with the confirmed paragraph ID', async ({ page }) => {
  const data = await fixture(page, randomUUID(), '');
  const cacheName = `amate:${data.account.user.id}:${data.document.id}`;
  let holdUpdates = false;
  await page.routeWebSocket(candidate => candidate.origin === collaborationOrigin(), client => {
    const server = client.connectToServer();
    client.onMessage(message => { if (!holdUpdates) server.send(message); });
  });
  await page.goto(data.location);
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  const paragraphs = editor.locator('p');
  const status = page.locator('.document-live-tools .save-status');
  await expect(status).toHaveAttribute('data-state', 'saved');
  const confirmedId = await paragraphs.getAttribute('data-block-id');
  expect(confirmedId).toBeTruthy();
  await editor.click();
  holdUpdates = true;
  await editor.press('Enter');
  await expect(paragraphs).toHaveCount(2);
  const pendingId = await paragraphs.nth(1).getAttribute('data-block-id');
  expect(pendingId).toBeTruthy();
  expect(pendingId).not.toBe(confirmedId);
  await editor.press('Backspace');
  await expect(paragraphs).toHaveCount(1);
  await expect(status).toHaveAttribute('data-state', 'saving');
  await expect.poll(async () => {
    const { updates } = await readCache(page, cacheName);
    const cached = new Y.Doc();
    try {
      for (const update of updates) Y.applyUpdate(cached, Uint8Array.from(update));
      return getDocumentBlockIds(cached);
    } finally { cached.destroy(); }
  }).toEqual([pendingId]);

  holdUpdates = false;
  await page.reload();
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(paragraphs).toHaveAttribute('data-block-id', confirmedId!);
  await expect(page.locator('.document-notice')).toHaveCount(0);
  await editor.click();
  await page.keyboard.insertText('Edición después de reconectar.');
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${data.document.id}`)).markdown)
    .toBe('Edición después de reconectar.');
});

test('the mobile loading screen covers the viewport through socket retries and offers recovery after a timeout', async ({ page }, info) => {
  const data = await fixture(page, randomUUID());
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => localStorage.setItem('amate-theme', 'dark'));
  await page.clock.install();
  const attempts: WebSocketRoute[] = [];
  let available = false;
  await page.routeWebSocket(candidate => candidate.origin === collaborationOrigin(), socket => {
    attempts.push(socket);
    if (available) socket.connectToServer();
  });
  await page.goto(data.location);
  const status = page.locator('.document-live-tools .save-status');
  const screen = page.getByRole('dialog', { name: 'a·mate', exact: true });
  const disc = screen.locator('.am-loading__disc');
  await expect.poll(() => attempts.length).toBe(1);
  await expect(screen).toHaveAttribute('data-state', 'starting');
  await expect(screen).toHaveCSS('background-color', 'rgb(32, 33, 31)');
  expect(await screen.boundingBox()).toEqual({ x: 0, y: 0, width: 320, height: 740 });
  expect(await screen.evaluate(node => node.matches(':modal'))).toBe(true);
  await expect(screen).toContainText('Preparando tu espacio…');
  await expect(screen.getByRole('button', { name: 'Volver al documento' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(screen).toBeVisible();
  await expect(status).toHaveCount(0);
  await expect(disc).toHaveCSS('animation-name', 'am-loading-human');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(disc).toHaveCSS('animation-name', 'none');
  await attempts[0].close({ code: 1000 });
  await expect.poll(() => attempts.length).toBeGreaterThan(1);
  await expect(screen).toHaveAttribute('data-state', 'starting');
  await page.screenshot({ path: info.outputPath('connecting-mobile.png') });
  await page.clock.fastForward(collaborationConnectionTimeoutMs);
  await expect(screen).toHaveAttribute('data-state', 'error');
  await expect(screen).toContainText('Sin conexión');
  available = true;
  await screen.getByRole('button', { name: 'Reintentar' }).click();
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(screen).toHaveCount(0);
});

test('a session timeout can be retried before a socket has been created', async ({ page }) => {
  const data = await fixture(page, randomUUID());
  const endpoint = url(`/api/documents/${data.document.id}/session`);
  let requests = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    requests++;
    if (requests === 1) return route.fulfill({ status: 504 });
    await gate;
    await route.continue();
  });
  await page.goto(data.location);
  const screen = page.getByRole('dialog', { name: 'a·mate', exact: true });
  await expect(screen).toContainText('Sin conexión');
  await screen.getByRole('button', { name: 'Reintentar' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(screen).toHaveAttribute('data-state', 'reconnecting');
  await expect(screen.getByRole('button', { name: 'Reintentando…' })).toBeDisabled();
  await expect.poll(() => requests).toBe(2);
  release();
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Una idea ya guardada.');
  await expect(screen).toHaveCount(0);
  expect(requests).toBe(2);
});

test('a timed-out session renewal preserves the open editor, selection and focus across a full-screen retry', async ({ page }, info) => {
  const data = await fixture(page, randomUUID(), 'Un párrafo del documento.\n\n'.repeat(40) + 'Una **idea** ya guardada.');
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(candidate => candidate.origin === collaborationOrigin(), route => {
    socket = route;
    route.connectToServer();
  });
  await page.goto(data.location);
  const status = page.locator('.document-live-tools .save-status');
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await expect(status).toHaveAttribute('data-state', 'saved');
  const screen = page.getByRole('dialog', { name: 'a·mate', exact: true });
  await expect(screen).toHaveCount(0);
  await editor.locator('strong').dblclick();
  const selection = () => page.evaluate(() => window.getSelection()?.toString().trim());
  await expect.poll(selection).toBe('idea');
  const scrollY = await page.evaluate(() => window.scrollY);
  expect(scrollY).toBeGreaterThan(0);
  const original = await editor.elementHandle();
  const endpoint = url(`/api/documents/${data.document.id}/session`);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => { await gate; await route.fulfill({ status: 504 }); });
  await socket!.close({ code: 1000 });
  await expect(screen).toHaveAttribute('data-state', 'reconnecting');
  const viewport = page.viewportSize()!;
  expect(await screen.boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
  await expect(screen.locator('.am-loading__disc')).toHaveCSS('animation-name', 'none');
  await expect(screen.locator('.am-loading__ring')).toHaveCSS('animation-name', 'am-loading-reconnect');
  await expect(screen.getByRole('button', { name: 'Volver al documento' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('reconnecting-desktop.png') });
  release();
  await expect(screen).toContainText('Sin conexión');
  await expect(editor).toContainText('Una idea ya guardada.');
  await page.unroute(endpoint);
  await screen.getByRole('button', { name: 'Reintentar' }).click();
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(screen).toHaveCount(0);
  expect(await original!.evaluate(node => node.isConnected)).toBe(true);
  await expect(editor).toBeFocused();
  await expect.poll(selection).toBe('idea');
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollY, 0);
});

test('a delayed durable acknowledgement shows saving until the changes are confirmed', async ({ page }) => {
  const data = await fixture(page, randomUUID());
  let holdAcknowledgement = false;
  const release: (() => void)[] = [];
  await page.routeWebSocket(candidate => candidate.origin === collaborationOrigin(), client => {
    const server = client.connectToServer();
    server.onMessage(message => {
      if (holdAcknowledgement && message.toString().includes('"type":"durable"')) release.push(() => client.send(message));
      else client.send(message);
    });
  });
  await page.goto(data.location);
  const status = page.locator('.document-live-tools .save-status');
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(status).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'a·mate', exact: true })).toHaveCount(0);
  holdAcknowledgement = true;
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText(' Una edición que espera confirmación.');
  await expect.poll(() => release.length).toBeGreaterThan(0);
  await expect(status).toBeVisible();
  await expect(status).toHaveText('Guardando…');
  holdAcknowledgement = false;
  for (const acknowledge of release) acknowledge();
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(status).toBeHidden();
  await expect(page.locator('.document-notice')).toHaveCount(0);
});

test('access and load errors have their own persistent recovery action', async ({ page }) => {
  const data = await fixture(page, randomUUID());
  const endpoint = url('/api/documents/' + data.document.id);
  let status = 403;
  await page.route(endpoint, route => route.fulfill({ status, json: { error: { code: 'fixture', message: 'Reintenta la solicitud.' } } }));
  await page.goto(data.location);
  const notice = page.getByRole('dialog', { name: 'a·mate', exact: true });
  await expect(notice).toContainText('No se pudo acceder al documento');
  status = 503;
  await notice.getByRole('button', { name: 'Reintentar' }).click();
  await expect(notice).toContainText('No se pudo cargar el documento');
  await page.unroute(endpoint);
  await notice.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Una idea ya guardada.');
  await expect(notice).toHaveCount(0);
});

test('successive title edits retain the latest draft and retry a lost acknowledgement once', async ({ page }) => {
  const data = await fixture(page, randomUUID());
  const endpoint = url('/api/documents/' + data.document.id);
  const edits: { title: string; expectedRevision: number; operationId: string }[] = [];
  let releaseFirst!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    edits.push(route.request().postDataJSON());
    if (edits.length === 1) await first;
    if (edits.length === 2) {
      const committed = await route.fetch();
      expect(committed.ok()).toBe(true);
      return route.fulfill({ status: 503, json: { error: { message: 'Se perdió la confirmación.' } } });
    }
    await route.continue();
  });
  await page.goto(data.location);
  const title = page.getByRole('textbox', { name: 'Título de la página' });
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.getByRole('dialog', { name: 'a·mate', exact: true })).toHaveCount(0);
  await title.fill('Primer título');
  await title.press('Enter');
  await expect(page.locator('.save-status')).toBeVisible();
  await title.fill('Título definitivo');
  await title.press('Enter');
  expect(edits).toHaveLength(1);
  releaseFirst();
  const notice = page.locator('.document-notice');
  await expect(notice).toContainText('No se pudo guardar el título');
  await expect(title).toHaveValue('Título definitivo');
  await notice.getByRole('button', { name: 'Reintentar' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  expect(edits).toHaveLength(3);
  expect(edits[1].expectedRevision).toBeGreaterThan(edits[0].expectedRevision);
  expect(edits[2]).toEqual(edits[1]);
  expect((await api<{ title: string }>(page.request, endpoint)).title).toBe('Título definitivo');
});
