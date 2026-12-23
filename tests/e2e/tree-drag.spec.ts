import { randomUUID } from 'node:crypto';
import { test, expect, type BrowserContext, type Locator, type Page, type Route, type TestInfo } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl) throw new Error('WEB_URL is required for the native file-tree drag tests.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
const tree = (page: Page) => page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
const row = (page: Page, id: string) => tree(page).locator(`[data-document-id="${id}"]`);
const rootDrop = (page: Page) => page.getByRole('group', { name: 'Mover a la raíz del espacio' });
type Item = { id: string; kind: 'page' | 'folder'; parentId: string | null; title: string; revision: number };
type CreatedItem = Omit<Item, 'revision'> & { revision: string; metadataRevision: number };

async function json<T>(context: BrowserContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await context.request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), `Isolated QA request returned HTTP ${response.status()}`).toBeTruthy();
  return await response.json() as T;
}

async function register(context: BrowserContext, label: string) {
  const suffix = randomUUID();
  const identity = {
    name: `QA arrastre ${label}`, email: `tree-drag-${suffix}@example.test`, password: `Amate-tree-drag-${suffix}!`,
  };
  return registerTestAccount(context.request, identity);
}

async function createItem(context: BrowserContext, workspaceId: string, title: string, kind: Item['kind'], parentId: string | null = null, markdown?: string) {
  return json<CreatedItem>(context, '/api/documents', 'POST', { workspaceId, parentId, title, kind, ...(markdown === undefined ? {} : { markdown }) });
}

async function items(context: BrowserContext, workspaceId: string) {
  return json<Item[]>(context, `/api/documents?workspaceId=${workspaceId}`);
}

async function expectParent(context: BrowserContext, workspaceId: string, id: string, parentId: string | null) {
  await expect.poll(async () => (await items(context, workspaceId)).find(item => item.id === id)?.parentId).toBe(parentId);
}

async function capture(page: Page, info: TestInfo, name: string) {
  expect(new URL(page.url()).pathname).toBe('/app');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}

async function startNativeDrag(page: Page, source: Locator) {
  await source.scrollIntoViewIfNeeded();
  const bounds = await source.boundingBox();
  expect(bounds).not.toBeNull();
  const point = { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 12, point.y, { steps: 4 });
  await expect(source).toHaveAttribute('data-dragging', 'true');
}

async function hoverNativeDrag(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  const bounds = await target.boundingBox();
  expect(bounds).not.toBeNull();
  const point = { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 };
  await page.mouse.move(point.x, point.y, { steps: 8 });
  // A second native move produces dragover in browsers that first emit dragenter.
  await page.mouse.move(point.x + 1, point.y);
  await expect(target).toHaveAttribute('data-drop-active', 'true');
}

async function cancelNativeDrag(page: Page) {
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(rootDrop(page)).not.toBeVisible();
}

function mutationResponse(page: Page, id: string) {
  return page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/documents/${id}`);
}

async function dragToItem(page: Page, sourceId: string, targetId: string) {
  const [response] = await Promise.all([mutationResponse(page, sourceId), row(page, sourceId).dragTo(row(page, targetId))]);
  expect(response.status()).toBe(200);
  await expect(row(page, sourceId)).toHaveAttribute('draggable', 'true');
}

async function settleGesture(page: Page) {
  await expect(rootDrop(page)).not.toBeVisible();
  // Let native dragend, React updates and their fetch microtasks finish before
  // checking that an invalid/no-op gesture emitted no mutation request.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('native tree drag moves pages and complete folders, preserves content and refuses self, cycle and no-op drops', async ({ browser, page }, testInfo) => {
  test.setTimeout(300_000);
  const readerContext = await browser.newContext({ locale: 'es-ES', viewport: { width: 1440, height: 1000 } });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await register(page.context(), 'Autora');
    const reader = await register(readerContext, 'Lectora');
    const suffix = randomUUID().slice(0, 8);
    const workspace = await json<{ id: string }>(page.context(), '/api/workspaces', 'POST', { name: `Árbol QA ${suffix}` });
    const first = await createItem(page.context(), workspace.id, `Proyecto primero ${suffix}`, 'folder');
    const nested = await createItem(page.context(), workspace.id, `Guías interiores ${suffix}`, 'folder', first.id);
    const leafText = `Contenido de la página descendiente ${suffix}.`;
    const leaf = await createItem(page.context(), workspace.id, `Guía ${suffix}`, 'page', nested.id, `# Guía\n\n${leafText}`);
    const second = await createItem(page.context(), workspace.id, `Proyecto destino ${suffix}`, 'folder');
    const looseText = `Contenido conservado después de arrastrar la página ${suffix}.`;
    const loose = await createItem(page.context(), workspace.id, `Borrador ${suffix}`, 'page', null, `# Borrador\n\n${looseText}`);
    await page.goto(url(`/app?workspace=${workspace.id}`));
    await expect(row(page, loose.id)).toHaveAttribute('draggable', 'true');
    await expect(row(page, nested.id)).toBeVisible();
    const patches: string[] = [];
    page.on('request', request => {
      if (request.method() === 'PATCH' && /^\/api\/documents\/[^/]+$/.test(new URL(request.url()).pathname)) patches.push(new URL(request.url()).pathname);
    });

    // Capture a genuine native hover, then cancel it without applying a move.
    await startNativeDrag(page, row(page, first.id));
    await hoverNativeDrag(page, row(page, second.id));
    await capture(page, testInfo, 'tree-drag-valid-hover');
    await cancelNativeDrag(page);
    await settleGesture(page);
    expect(patches).toHaveLength(0);

    // Hold a real polling response containing the old hierarchy until after
    // the PATCH and its fresh GET. A late response must not undo the new UI.
    await tree(page).getByRole('button', { name: first.title, exact: true }).click();
    await expect(page.locator('article.folder-view')).toContainText(nested.title);
    const listEndpoint = url(`/api/workspaces/${workspace.id}/sidebar`);
    let captured = false;
    let ready: () => void = () => {};
    let release: () => void = () => {};
    const snapshotReady = new Promise<void>(resolve => { ready = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const holdOldList = async (route: Route) => {
      if (captured) { await route.continue(); return; }
      captured = true;
      const response = await route.fetch();
      ready();
      await released;
      await route.fulfill({ response });
    };
    await page.route(listEndpoint, holdOldList);
    try {
      await snapshotReady;
      await dragToItem(page, loose.id, first.id);
      await expect(page.locator('article.folder-view')).toContainText(loose.title);
      const oldResponse = page.waitForResponse(response => response.request().method() === 'GET' && response.url() === listEndpoint);
      release();
      const { documents: oldItems } = await (await oldResponse).json() as { documents: Item[] };
      expect(oldItems.find(item => item.id === loose.id)).toMatchObject({ parentId: null, revision: 0 });
      await settleGesture(page);
      expect(await page.locator('article.folder-view').textContent()).toContain(loose.title);
    } finally { release(); await page.unroute(listEndpoint, holdOldList); }
    await expectParent(page.context(), workspace.id, loose.id, first.id);
    await dragToItem(page, first.id, second.id);
    let current = await items(page.context(), workspace.id);
    expect(current).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, parentId: second.id }),
      expect.objectContaining({ id: nested.id, parentId: first.id }),
      expect.objectContaining({ id: leaf.id, parentId: nested.id }),
      expect.objectContaining({ id: loose.id, parentId: first.id }),
    ]));

    // The root zone becomes visible only after native dragstart, so start the
    // gesture before resolving that accessible destination.
    await startNativeDrag(page, row(page, first.id));
    await hoverNativeDrag(page, rootDrop(page));
    const [toRoot] = await Promise.all([mutationResponse(page, first.id), page.mouse.up()]);
    expect(toRoot.status()).toBe(200);
    await expectParent(page.context(), workspace.id, first.id, null);
    await expect(row(page, first.id)).toHaveAttribute('draggable', 'true');
    expect(patches).toHaveLength(3);

    const beforeInvalidDrops = await items(page.context(), workspace.id);
    await row(page, first.id).dragTo(row(page, first.id), { sourcePosition: { x: 75, y: 12 }, targetPosition: { x: 175, y: 20 } });
    await settleGesture(page);
    await row(page, first.id).dragTo(row(page, nested.id));
    await settleGesture(page);
    await row(page, loose.id).dragTo(row(page, first.id));
    await settleGesture(page);
    expect(patches).toHaveLength(3);
    current = await items(page.context(), workspace.id);
    expect(current.map(item => [item.id, item.parentId, item.revision])).toEqual(beforeInvalidDrops.map(item => [item.id, item.parentId, item.revision]));

    await page.reload();
    await expect(row(page, first.id)).toBeVisible();
    await expectParent(page.context(), workspace.id, first.id, null);
    const persistedLeaf = await json<{ markdown: string }>(page.context(), `/api/documents/${leaf.id}`);
    const persistedLoose = await json<{ markdown: string }>(page.context(), `/api/documents/${loose.id}`);
    expect(persistedLeaf.markdown).toContain(leafText);
    expect(persistedLoose.markdown).toContain(looseText);
    await tree(page).getByRole('button', { name: first.title, exact: true }).click();
    await expect(page.locator('article.folder-view')).toContainText(nested.title);
    await expect(page.locator('article.folder-view')).toContainText(loose.title);
    await capture(page, testInfo, 'tree-drag-persisted');

    await json(page.context(), `/api/workspaces/${workspace.id}/members`, 'POST', { email: reader.user.email, role: 'reader' });
    await acceptTestInvitation(readerContext.request, reader.user.email);
    const readerPage = await readerContext.newPage();
    await readerPage.goto(url(`/app?workspace=${workspace.id}`));
    await expect(row(readerPage, loose.id)).toBeVisible();
    await expect(tree(readerPage).locator('[data-document-id][draggable="true"]')).toHaveCount(0);
    await expect(row(readerPage, first.id)).not.toHaveAttribute('draggable', 'true');
    const currentLoose = current.find(item => item.id === loose.id)!;
    const denied = await readerContext.request.patch(url(`/api/documents/${loose.id}`), { headers: { Origin: origin }, data: { parentId: second.id, expectedRevision: currentLoose.revision, operationId: randomUUID() } });
    expect(denied.status()).toBe(403);
    await expectParent(page.context(), workspace.id, loose.id, first.id);
    testInfo.annotations.push({ type: 'isolated-qa-workspace', description: workspace.id });
  } finally { await readerContext.close(); }
});

async function holdNextMove(page: Page, id: string) {
  let release: () => void = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  let body: { expectedRevision: number; parentId: string | null; operationId: string } | undefined;
  const endpoint = url(`/api/documents/${id}`);
  const handler = async (route: Route) => {
    if (route.request().method() === 'PATCH' && body === undefined) {
      body = route.request().postDataJSON() as typeof body;
      await released;
    }
    await route.continue();
  };
  await page.route(endpoint, handler);
  return {
    get body() { return body; },
    release,
    async dispose() { release(); await page.unroute(endpoint, handler); },
  };
}

test('tree drag refreshes after a real concurrent metadata conflict and rejects access revoked before the move commits', async ({ browser, page }) => {
  test.setTimeout(240_000);
  const editorContext = await browser.newContext({ locale: 'es-ES', viewport: { width: 1440, height: 1000 } });
  try {
    await register(page.context(), 'Administradora');
    const editor = await register(editorContext, 'Editora');
    const suffix = randomUUID().slice(0, 8);
    const workspace = await json<{ id: string }>(page.context(), '/api/workspaces', 'POST', { name: `Conflicto de árbol ${suffix}` });
    await json(page.context(), `/api/workspaces/${workspace.id}/members`, 'POST', { email: editor.user.email, role: 'editor' });
    await acceptTestInvitation(editorContext.request, editor.user.email);
    const source = await createItem(page.context(), workspace.id, `Origen ${suffix}`, 'folder');
    const destination = await createItem(page.context(), workspace.id, `Destino ${suffix}`, 'folder');
    const concurrentDestination = await createItem(page.context(), workspace.id, `Ubicación concurrente ${suffix}`, 'folder');
    const content = `Texto que ningún movimiento puede sobrescribir ${suffix}.`;
    const document = await createItem(page.context(), workspace.id, `Página original ${suffix}`, 'page', source.id, `# Página\n\n${content}`);
    const editorPage = await editorContext.newPage();
    await editorPage.goto(url(`/app?workspace=${workspace.id}`));
    await expect(row(editorPage, document.id)).toHaveAttribute('draggable', 'true');

    const staleMove = await holdNextMove(editorPage, document.id);
    const concurrentTitle = `Nombre concurrente ${suffix}`;
    try {
      await row(editorPage, document.id).dragTo(row(editorPage, destination.id));
      await expect.poll(() => staleMove.body).toBeDefined();
      expect(staleMove.body).toMatchObject({ expectedRevision: 0, parentId: destination.id });
      await expect(tree(editorPage).locator('[data-document-id][draggable="true"]')).toHaveCount(0);
      await json(page.context(), `/api/documents/${document.id}`, 'PATCH', { title: concurrentTitle, parentId: concurrentDestination.id, expectedRevision: 0, operationId: randomUUID() });
      const conflict = mutationResponse(editorPage, document.id);
      staleMove.release();
      expect((await conflict).status()).toBe(409);
      await expect(editorPage.locator('.toast-error')).toBeVisible();
      await expect(row(editorPage, document.id)).toContainText(concurrentTitle);
      const authoritative = (await items(page.context(), workspace.id)).find(item => item.id === document.id)!;
      expect(authoritative).toMatchObject({ parentId: concurrentDestination.id, title: concurrentTitle, revision: 1 });
    } finally { await staleMove.dispose(); }

    // A new gesture uses the refreshed revision and can move the document.
    await dragToItem(editorPage, document.id, destination.id);
    await expect(editorPage.locator('.toast-error')).toHaveCount(0);
    let authoritative = (await items(page.context(), workspace.id)).find(item => item.id === document.id)!;
    expect(authoritative).toMatchObject({ parentId: destination.id, title: concurrentTitle, revision: 2 });
    const revokedMove = await holdNextMove(editorPage, document.id);
    try {
      await row(editorPage, document.id).dragTo(row(editorPage, concurrentDestination.id));
      await expect.poll(() => revokedMove.body).toBeDefined();
      expect(revokedMove.body).toMatchObject({ expectedRevision: 2, parentId: concurrentDestination.id });
      await json(page.context(), `/api/workspaces/${workspace.id}/members`, 'PATCH', { userId: editor.user.id, role: 'reader' });
      const denied = mutationResponse(editorPage, document.id);
      revokedMove.release();
      expect((await denied).status()).toBe(403);
      await expect(editorPage.locator('.toast-error')).toBeVisible();
      await expect(tree(editorPage).locator('[data-document-id][draggable="true"]')).toHaveCount(0);
      authoritative = (await items(page.context(), workspace.id)).find(item => item.id === document.id)!;
      expect(authoritative).toMatchObject({ parentId: destination.id, title: concurrentTitle, revision: 2 });
    } finally { await revokedMove.dispose(); }
    const persisted = await json<{ markdown: string }>(page.context(), `/api/documents/${document.id}`);
    expect(persisted.markdown).toContain(content);
    await editorPage.reload();
    await expect(row(editorPage, document.id)).toContainText(concurrentTitle);
    await expect(tree(editorPage).locator('[data-document-id][draggable="true"]')).toHaveCount(0);
    await expectParent(page.context(), workspace.id, document.id, destination.id);
  } finally { await editorContext.close(); }
});
