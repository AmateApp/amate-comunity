import { createFromSidebar, openSidebarTools } from '../support/sidebar';
import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const url = (path: string) => new URL(path, origin).toString();
const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });

async function openDocument(page: Page, location: string) {
  await page.goto(location);
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  await expect(page.getByRole('dialog', { name: 'a·mate', exact: true })).toBeHidden();
}

async function fixture(page: Page, markdown: string, address: number) {
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': `192.0.2.${address}` });
  const suffix = randomUUID();
  await registerTestAccount(page.request, { name: 'Navegación', email: `navigation-${suffix}@example.test`, password: `Navigation-${suffix}!` });
  const spaces = await page.request.get(url('/api/workspaces'));
  expect(spaces.ok()).toBeTruthy();
  const [workspace] = await spaces.json() as { id: string }[];
  const created = await page.request.post(url('/api/documents'), { headers: { Origin: origin }, data: { workspaceId: workspace.id, title: 'Navegación del documento', markdown } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const document = await created.json() as { id: string };
  const location = url(`/app?workspace=${workspace.id}&document=${document.id}`);
  await openDocument(page, location);
  return { workspaceId: workspace.id, location };
}

test('switching pages keeps document panels separate and renders without duplicate keys', async ({ page }) => {
  const duplicateKeys: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error' && message.text().includes('Encountered two children with the same key')) duplicateKeys.push(message.text());
  });
  const { location } = await fixture(page, 'Texto de la primera página.', 175);
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  const comment = page.getByRole('combobox', { name: 'Tu comentario', exact: true });
  const tasks = page.locator('#document-tasks');
  const comments = page.locator('#document-comments');
  const taskPanel = page.getByRole('region', { name: 'Tareas de la página' });
  await expect(tasks).toHaveJSProperty('open', false);
  await expect(comments).toHaveJSProperty('open', true);
  await tasks.locator('summary').click();
  await expect(taskPanel).toBeVisible();
  await comment.fill('Borrador de la primera página');
  await comments.locator('summary').click();
  await expect(comment).toBeHidden();
  await comments.locator('summary').click();
  await expect(comment).toHaveValue('Borrador de la primera página');
  await createFromSidebar(page, 'Nueva página');
  await expect(page).not.toHaveURL(location);
  await expect(tasks).toHaveJSProperty('open', false);
  await expect(taskPanel).toBeHidden();
  await expect(comments).toHaveJSProperty('open', true);
  await expect(comment).toHaveValue('');
  await sidebar.getByRole('button', { name: 'Navegación del documento', exact: true }).click();
  await expect(page).toHaveURL(location);
  await expect(editor(page)).toContainText('Texto de la primera página.');
  expect(duplicateKeys).toEqual([]);
});

test('the sidebar divider resizes, remembers its width and keeps mobile navigation usable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await fixture(page, 'Una página breve.', 171);
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  await expect(sidebar.getByRole('button', { name: 'Buscar documentos' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const width = () => sidebar.evaluate(element => element.getBoundingClientRect().width);
  const divider = page.getByRole('separator', { name: 'Ancho de la barra lateral' });
  const before = await width();
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 70, box.y + 150, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBe(before + 70);
  await divider.press('ArrowRight');
  await expect.poll(width).toBe(before + 80);
  await page.reload();
  await expect.poll(width).toBe(before + 80);
  expect(await page.locator('#main-content').evaluate(element => element.getBoundingClientRect().left)).toBe(before + 80);
  await expect(page.locator('.workspace-header .access-badge')).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Contraer barra lateral' }).click();
  const reopen = page.getByRole('button', { name: 'Abrir navegación' });
  await expect(reopen).toBeFocused();
  await reopen.press('Enter');
  await expect(sidebar.getByRole('button', { name: 'Contraer barra lateral' })).toBeFocused();
  await expect(sidebar.getByRole('button', { name: 'Importar archivo' })).toHaveCount(0);
  await openSidebarTools(page);
  await expect(sidebar.getByRole('button', { name: 'Importar archivo' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Papelera' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(width).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(width).toBe(before + 80);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(divider).not.toBeVisible();
  await openSidebarTools(page);
  await expect(sidebar.getByRole('button', { name: 'Papelera' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('two-key shortcuts create pages and folders without intercepting text entry', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { workspaceId } = await fixture(page, 'Una página breve.', 174);
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  await sidebar.getByRole('button', { name: 'Crear en Documentos' }).click();
  await expect(page.getByRole('menuitem', { name: 'Nueva página', exact: true })).toHaveAttribute('aria-keyshortcuts', 'Alt+N');
  await page.keyboard.press('Escape');
  await openSidebarTools(page);
  await expect(sidebar.locator('.sidebar-import [data-slot="kbd"]')).toBeVisible();
  await page.keyboard.press('Escape');
  const items = async () => (await (await page.request.get(url(`/api/documents?workspaceId=${workspaceId}`))).json()) as { id: string; parentId: string | null; kind: string; title: string }[];

  await sidebar.getByRole('button', { name: 'Crear en Documentos' }).focus();
  await page.keyboard.press('Alt+KeyC');
  await expect(page.getByLabel('Nombre de la carpeta', { exact: true })).toHaveValue('Carpeta sin título');
  await expect.poll(async () => (await items()).some(item => item.kind === 'folder' && item.title === 'Carpeta sin título')).toBe(true);
  const folder = (await items()).find(item => item.kind === 'folder' && item.title === 'Carpeta sin título')!;
  expect(folder.parentId).toBeNull();
  await expect(page.locator('.folder-actions [data-slot="kbd"]')).toHaveCount(3);
  await expect(page.getByRole('dialog', { name: 'a·mate', exact: true })).toHaveCount(0);
  const folderTitle = page.getByLabel('Nombre de la carpeta', { exact: true });
  await folderTitle.click();
  await expect(folderTitle).toHaveValue('');
  await folderTitle.press('Tab');
  await expect(folderTitle).toHaveValue('Carpeta sin título');
  await sidebar.getByRole('button', { name: 'Crear en Documentos' }).focus();

  await page.keyboard.press('Alt+KeyN');
  await expect.poll(async () => (await items()).filter(item => item.kind === 'page' && item.parentId === folder.id).length).toBe(1);
  await expect(editor(page)).toBeVisible();
  const pageTitle = page.getByRole('textbox', { name: 'Título de la página' });
  await pageTitle.click();
  await expect(pageTitle).toHaveValue('');
  await pageTitle.fill('Mi primera página');
  await pageTitle.press('Enter');
  await pageTitle.click();
  await expect(pageTitle).toHaveValue('Mi primera página');
  await editor(page).click();
  await page.keyboard.type('ñ');
  await expect(editor(page)).toContainText('ñ');

  await sidebar.getByRole('button', { name: 'Buscar documentos' }).focus();
  await page.keyboard.press('Alt+KeyI');
  await expect(page.getByRole('dialog', { name: 'Importar documentos' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Desde un archivo/ }).press('Enter');
  await chooser;
});

test('creating a page keeps early typing, replays a lost response once and opens without a loading screen', async ({ page }) => {
  const { workspaceId } = await fixture(page, 'Inicio.', 196);
  await page.goto(url('/app?workspace=' + workspaceId + '&view=all'));
  const create = page.locator('.overview-actions').getByRole('button', { name: /Nueva página/ });
  await expect(create).toBeEnabled();
  // Desktop Chrome can emulate a different platform from the Playwright host.
  const searchKeys = page.locator('.overview-actions [aria-keyshortcuts*="Meta+K"] kbd');
  await expect(searchKeys).toHaveText(/^(⌘K|Ctrl\+K)$/);
  const openSearch = (await searchKeys.textContent()) === '⌘K' ? 'Meta+KeyK' : 'Control+KeyK';
  const operations: string[] = [];
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/documents', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    operations.push(route.request().postDataJSON().operationId);
    if (operations.length > 1) return route.continue();
    const result = await route.fetch();
    expect(result.ok()).toBeTruthy();
    await response;
    await route.abort('failed');
  });
  const title = page.getByLabel('Título de la página', { exact: true });
  const cover = page.getByRole('dialog', { name: 'a·mate', exact: true });
  await expect(cover).toHaveCount(0);
  await create.click();
  try {
    await expect(title).toBeFocused();
    await expect(cover).toHaveCount(0);
    await page.keyboard.type('Ideas de invierno');
    await title.press('Enter');
  } finally { release(); }
  await expect(editor(page)).toBeVisible();
  await expect(title).toHaveValue('Ideas de invierno');
  await expect(cover).toHaveCount(0);
  expect(operations).toEqual([expect.any(String), operations[0]]);
  const list = async () => (await page.request.get(url('/api/documents?workspaceId=' + workspaceId))).json();
  await expect.poll(async () => (await list()).filter((item: { title: string }) => item.title === 'Ideas de invierno').length).toBe(1);
  const search = page.locator('.search-dialog');
  await editor(page).press(openSearch);
  await expect(search.getByRole('textbox')).toBeFocused();
  await search.getByRole('textbox').fill('Ideas de invierno');
  await expect(search.getByRole('button', { name: 'Ideas de invierno' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(search.getByRole('button', { name: 'Ideas de invierno' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
});

test('underline, saved custom colors, and the menu language and theme controls survive navigation', async ({ page }) => {
  await fixture(page, 'Cielo de invierno', 197);
  const text = editor(page);
  await text.press('ControlOrMeta+a');
  await page.getByRole('button', { name: /^Subrayado ·/ }).click();
  const color = page.getByRole('button', { name: 'Color de texto', exact: true });
  await color.click();
  await page.locator('.text-colors input').fill('#3272ba');
  await page.getByRole('button', { name: 'Aplicar color' }).click();
  await expect(text.locator('u span[data-text-color="#3272ba"]')).toHaveText('Cielo de invierno');
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  await page.reload();
  await expect(text.locator('u span[data-text-color="#3272ba"]')).toHaveText('Cielo de invierno');
  await text.click();
  await color.click();
  await expect(page.getByRole('button', { name: '#3272ba' })).toBeVisible();
  await page.keyboard.press('Escape');
  const menu = page.getByRole('button', { name: 'Opciones del documento', exact: true });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Tema', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Tema oscuro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await menu.click();
  await page.getByRole('menuitem', { name: 'Idioma', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'English' }).click();
  await expect(page.getByRole('button', { name: 'Document options', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('imports shared pages automatically after Notion consent, including later result pages', async ({ page }) => {
  const { workspaceId, location } = await fixture(page, 'Destino de Notion.', 184);
  const destination = new URL(location).searchParams.get('document');
  const job = randomUUID();
  const connection = { id: randomUUID(), name: 'Equipo' };
  const parent = { id: randomUUID(), title: 'Proyecto', parentId: null };
  const child = { id: randomUUID(), title: 'Acuerdos', parentId: parent.id };
  const parentCopy = randomUUID();
  const authorize = 'https://api.notion.com/v1/oauth/authorize';
  let connected = false;
  const searches: (string | null)[] = [];
  const writes: object[] = [];
  await page.route(authorize, route => route.fulfill({ contentType: 'text/html', body:
    '<a href="' + url('/api/notion/oauth?result=allow') + '">Permitir acceso</a> <a href="' + url('/api/notion/oauth?result=cancel') + '">Cancelar</a>' }));
  await page.route('**/api/notion/oauth**', async route => {
    if (route.request().method() === 'GET') {
      connected = new URL(route.request().url()).searchParams.get('result') === 'allow';
      return route.fulfill({ status: 302, headers: { Location: location + '&notion=' + (connected ? job : 'cancelled') } });
    }
    const input = route.request().postDataJSON();
    if (input.resume) {
      expect(input).toEqual({ workspaceId, parentId: destination, resume: job });
      return route.fulfill({ json: { id: job, parentId: destination, connectionId: connection.id } });
    }
    expect(input).toEqual({ workspaceId, parentId: destination, quick: true });
    return route.fulfill({ json: { url: authorize } });
  });
  await page.route('**/workspaces/' + workspaceId + '/notion**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('pages')) return route.fulfill({ json: { oauth: true, connection: connected ? connection : null, model: 'modelo-del-espacio' } });
    expect(connected).toBe(true);
    expect(params.get('connection')).toBe(connection.id);
    searches.push(params.get('cursor'));
    if (searches.length === 1) return route.fulfill({ json: { pages: [], nextCursor: null } });
    return route.fulfill({ json: params.has('cursor') ? { pages: [child, parent], nextCursor: null } : { pages: [child], nextCursor: 'next' } });
  });
  await page.route('**/workspaces/' + workspaceId + '/scriba', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const turn = route.request().postDataJSON();
    if (!turn.notionImport) return route.continue();
    expect(turn.conversationId).toBe(job);
    writes.push(turn.notionImport);
    return route.fulfill({ json: { state: 'done', steps: [{ createdDocumentId: turn.notionImport.pageId === parent.id ? parentCopy : randomUUID() }] } });
  });
  await openSidebarTools(page);
  await page.getByRole('button', { name: 'Importar archivo' }).click();
  await expect(page.getByRole('button', { name: /Notion/ })).toHaveCount(0);
  // The source is hidden, but an outstanding OAuth return still has to work.
  await page.goto(page.url() + '&notion=progress');
  await expect(page.getByLabel('Token de la conexión')).toHaveCount(0);
  await page.getByRole('button', { name: 'Conectar con Notion' }).click();
  await page.getByRole('link', { name: 'Cancelar' }).click();
  await expect(page.getByText('Cancelaste la autorización en Notion.')).toBeVisible();
  expect(searches).toEqual([]);
  expect(writes).toEqual([]);
  await page.getByRole('button', { name: 'Conectar con Notion' }).click();
  await page.getByRole('link', { name: 'Permitir acceso' }).click();
  await expect(page.getByText('2 de 2 páginas importadas')).toBeVisible();
  await page.reload();
  await expect(page.getByText('2 de 2 páginas importadas')).toBeVisible();
  expect(searches).toEqual([null, null, 'next']);
  expect(writes).toEqual([
    { connectionId: connection.id, pageId: parent.id, parentId: destination },
    { connectionId: connection.id, pageId: child.id, parentId: parentCopy },
  ]);
});

test('starts an existing Notion connection on demand and retries an interrupted page listing before writing', async ({ page }) => {
  const { workspaceId } = await fixture(page, 'Destino de Notion.', 185);
  const connection = { id: randomUUID(), name: 'Equipo' };
  const shared = { id: randomUUID(), parentId: null, title: 'Guía' };
  const imported: string[] = [];
  let pageRequests = 0;
  await page.route('**/workspaces/' + workspaceId + '/notion**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('pages')) return route.fulfill({ json: { connection, oauth: false, model: 'modelo-del-espacio' } });
    pageRequests++;
    if (pageRequests === 2) return route.fulfill({ status: 503, json: { error: { message: 'Notion no respondió. Vuelve a intentarlo.' } } });
    return route.fulfill({ json: params.has('cursor') ? { pages: [], nextCursor: null } : { pages: [shared], nextCursor: 'next' } });
  });
  await page.route('**/workspaces/' + workspaceId + '/scriba', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const turn = route.request().postDataJSON();
    if (!turn.notionImport) return route.continue();
    imported.push(turn.notionImport.pageId);
    return route.fulfill({ json: { state: 'done', steps: [{ createdDocumentId: randomUUID() }] } });
  });
  await openSidebarTools(page);
  await page.getByRole('button', { name: 'Importar archivo' }).click();
  await expect(page.getByRole('button', { name: /Notion/ })).toHaveCount(0);
  // The source is hidden, but an outstanding OAuth return still has to work.
  await page.goto(page.url() + '&notion=progress');
  await expect(page.getByRole('button', { name: 'Importar páginas compartidas' })).toBeVisible();
  expect(pageRequests).toBe(0);
  await page.getByRole('button', { name: 'Importar páginas compartidas' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Notion no respondió' })).toBeVisible();
  expect(imported).toEqual([]);
  await page.getByRole('button', { name: 'Volver a buscar páginas' }).click();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Guía' })).toBeVisible();
  expect(imported).toEqual([shared.id]);
});

test('imports selected Notion pages under the current page and retries only unfinished children', async ({ page }) => {
  const { workspaceId, location } = await fixture(page, 'Destino de la importación.', 183);
  const destination = new URL(location).searchParams.get('document');
  const connection = { id: randomUUID(), name: 'Equipo de Notion' };
  const parent = { id: randomUUID(), title: 'Bitácora', parentId: null };
  const child = { id: randomUUID(), title: 'Hallazgos', parentId: parent.id };
  let connected = false;
  await page.route('**/workspaces/' + workspaceId + '/notion**', async route => {
    const req = route.request();
    if (req.method() === 'POST') { connected = true; await route.fulfill({ json: connection }); }
    else if (new URL(req.url()).searchParams.has('pages')) await route.fulfill({ json: { pages: [child, parent], nextCursor: null } });
    else await route.fulfill({ json: { oauth: true, connection: connected ? connection : null, model: 'modelo-del-espacio' } });
  });
  const writes: { pageId: string; parentId: string | null; batch: string }[] = [];
  let parentDocument = '';
  await page.route('**/workspaces/' + workspaceId + '/scriba', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    if (!body.notionImport) return route.continue();
    const { pageId, parentId } = body.notionImport;
    writes.push({ pageId, parentId, batch: body.conversationId });
    if (writes.length === 2) return route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"error","message":"Esta consulta quedó incompleta."}\n' });
    const source = pageId === parent.id ? parent : child;
    const response = await page.request.post(url('/api/documents'), { headers: { Origin: origin }, data: { workspaceId, parentId, title: source.title, markdown: '# ' + source.title } });
    const created = await response.json();
    if (source === parent) parentDocument = created.id;
    await route.fulfill({ json: { state: 'done', steps: [{ tool: 'create_document', state: 'done', createdDocumentId: created.id }] } });
  });
  await openSidebarTools(page);
  await page.getByRole('button', { name: 'Importar archivo' }).click();
  await expect(page.getByRole('button', { name: /Desde un archivo/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Notion/ })).toHaveCount(0);
  // The source is hidden, but an outstanding OAuth return still has to work.
  await page.goto(page.url() + '&notion=progress');
  await expect(page.getByRole('button', { name: 'Conectar con Notion' })).toBeVisible();
  await expect(page.getByLabel('Token de la conexión')).toHaveCount(0);
  await page.getByRole('button', { name: 'Opciones avanzadas', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Conectar y seleccionar en a·mate' })).toBeVisible();
  await page.getByText('Usar una conexión interna de Notion', { exact: true }).click();
  await page.getByLabel('Token de la conexión').fill('fixture-token');
  await page.getByRole('button', { name: 'Vincular Notion' }).click();
  await page.getByLabel('Seleccionar las visibles').check();
  await page.getByRole('button', { name: 'Importar con Ambar (2)' }).click();
  await expect(page.getByText('1 de 2 páginas importadas')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar pendientes' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Reintentar pendientes' }).click();
  await expect(page.getByText('2 de 2 páginas importadas')).toBeVisible();
  expect(writes.map(e => e.parentId)).toEqual([destination, parentDocument, parentDocument]);
  expect(writes.map(e => e.pageId)).toEqual([parent.id, child.id, child.id]);
  expect(new Set(writes.map(e => e.batch)).size).toBe(1);
  await page.getByRole('dialog').getByRole('link', { name: 'Hallazgos' }).click();
  await expect(page.getByLabel('Título de la página', { exact: true })).toHaveValue('Hallazgos');
});

test('the minimap follows long documents, navigates, updates after edits and works for readers', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { workspaceId, location } = await fixture(page, 'Una página breve.', 172);
  const minimap = page.getByRole('slider', { name: 'Posición en el documento' });
  await expect(minimap).toHaveCount(0);
  await editor(page).fill(Array.from({ length: 90 }, (_, index) => `Párrafo ${index + 1}: ideas para un documento extenso.`).join('\n\n'));
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  await expect(minimap).toBeVisible();
  const ticks = minimap.locator('.document-minimap-tick');
  await expect(ticks).toHaveCount(9);
  await expect(minimap.locator('[data-active="true"]')).toHaveCount(1);
  const map = (await minimap.boundingBox())!;
  expect(map.width).toBeLessThanOrEqual(32);
  expect(Math.abs(map.y + map.height / 2 - 450)).toBeLessThan(2);
  await minimap.press('End');
  await expect(minimap).toHaveAttribute('aria-valuenow', '100');
  await expect(ticks.last()).toHaveAttribute('data-active', 'true');
  await minimap.press('Home');
  await expect(minimap).toHaveAttribute('aria-valuenow', '0');
  await expect(ticks.first()).toHaveAttribute('data-active', 'true');
  await minimap.click({ position: { x: map.width / 2, y: map.height / 2 } });
  await expect.poll(async () => Number(await minimap.getAttribute('aria-valuenow'))).toBeGreaterThan(30);
  await expect.poll(async () => Number(await minimap.getAttribute('aria-valuenow'))).toBeLessThan(70);
  await expect(ticks.nth(4)).toHaveAttribute('data-active', 'true');
  await page.mouse.move(700, 400);
  await minimap.evaluate(element => (element as HTMLElement).blur());
  await page.screenshot({ path: info.outputPath('document-minimap.png'), animations: 'disabled' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.screenshot({ path: info.outputPath('document-minimap-dark.png'), animations: 'disabled' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(minimap).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const reader = await browser.newContext({ locale: 'es-ES' });
  try {
    await reader.setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.173' });
    const suffix = randomUUID();
    const email = `navigation-reader-${suffix}@example.test`;
    await registerTestAccount(reader.request, { name: 'Lectura', email, password: `Navigation-${suffix}!` });
    const invite = await page.request.post(url(`/api/workspaces/${workspaceId}/members`), { headers: { Origin: origin }, data: { email, role: 'reader' } });
    expect(invite.ok(), await invite.text()).toBeTruthy();
    await acceptTestInvitation(reader.request, email);
    const readerPage = await reader.newPage();
    await readerPage.goto(location);
    await expect(readerPage.getByLabel('Contenido del documento, solo lectura')).toHaveAttribute('contenteditable', 'false');
    await expect(readerPage.getByRole('slider', { name: 'Posición en el documento' })).toBeVisible();
  } finally { await reader.close(); }
  await editor(page).fill('Vuelve a ser breve.');
  await expect(minimap).toHaveCount(0);
});


test('browser favicons show the Amate dot and open ring', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(url('/sign-in'));
  const icons = await page.evaluate(async () => {
    const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'));
    return Promise.all(links.map(async link => {
      const image = new Image();
      image.src = link.href;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0, 32, 32);
      const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data);
      return {
        path: new URL(link.href).pathname,
        corners: [pixel(0, 0), pixel(31, 0), pixel(0, 31), pixel(31, 31)],
        dot: pixel(10, 22), ring: pixel(22, 4), ringCenter: pixel(22, 10), gap: pixel(16, 16),
      };
    }));
  });
  expect(icons.map(icon => icon.path)).toEqual(expect.arrayContaining(['/favicon.ico', '/icon.svg']));
  for (const icon of icons) {
    const background = icon.path === '/favicon.ico' ? [242, 240, 233, 255] : [0, 0, 0, 0];
    const carbon = [32, 33, 31, 255];
    expect(icon.corners, icon.path).toEqual(Array(4).fill(background));
    expect(icon.dot, icon.path).toEqual(carbon);
    expect(icon.ring, icon.path).toEqual(carbon);
    expect(icon.ringCenter, icon.path).toEqual(background);
    expect(icon.gap, icon.path).toEqual(background);
  }
});

test('personal favorites, pinned tools and account navigation work across desktop and mobile', async ({ page, browser }, info) => {
  await page.context().addCookies([{ name: 'amate_locale', value: 'es', url: origin }]);
  const { location } = await fixture(page, 'Una página para volver a consultar.', 176);
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  const title = 'Navegación del documento';
  const favorites = sidebar.getByRole('navigation', { name: 'Favoritos' });
  const marker = sidebar.locator('.tree-star');
  const tree = sidebar.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
  const pinned = sidebar.getByRole('group', { name: 'Accesos fijados' });
  const menu = sidebar.getByRole('dialog', { name: 'Más del espacio' });
  const starterFolder = tree.getByRole('button', { name: 'Primeros pasos en a·mate', exact: true });
  const memoryFolder = tree.getByRole('button', { name: 'Memoria Ambar', exact: true });
  await expect(marker).toHaveCount(0);
  await expect(starterFolder).toBeVisible();
  await expect(memoryFolder).toBeVisible();
  await expect(pinned.getByRole('link', { name: 'Mis tareas' })).toBeVisible();
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Añadir a favoritos', exact: true }).click();
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Quitar de favoritos', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(marker).toBeVisible();
  await openSidebarTools(page);
  await sidebar.getByRole('button', { name: 'Todos los documentos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Todos los documentos' })).toBeVisible();
  await openSidebarTools(page);
  await favorites.getByRole('button', { name: title }).click();
  await expect(page).toHaveURL(location);
  await sidebar.getByRole('button', { name: 'Personalizar barra lateral' }).click();
  const preferences = page.getByRole('dialog', { name: 'Personalizar barra lateral' });
  const starter = preferences.getByRole('switch', { name: 'Primeros pasos en a·mate', exact: true });
  const memory = preferences.getByRole('switch', { name: 'Memoria Ambar', exact: true });
  const tasks = preferences.getByRole('switch', { name: 'Mis tareas' });
  await expect(preferences.getByRole('button', { name: /Fijar/ })).toHaveCount(0);
  const search = preferences.getByRole('switch', { name: 'Buscar', exact: true });
  for (const toggle of [starter, memory, tasks, search]) await expect(toggle).toBeChecked();
  await expect(preferences.getByRole('switch', { name: 'Agentes' })).toHaveCount(0);
  for (const toggle of [starter, memory, tasks, search]) {
    await toggle.click();
    await expect(toggle).not.toBeChecked();
  }
  await preferences.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(starterFolder).toHaveCount(0);
  await expect(memoryFolder).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Buscar documentos' })).toHaveCount(0);
  await expect(pinned.getByRole('link', { name: 'Mis tareas' })).toHaveCount(0);
  await openSidebarTools(page);
  await expect(menu.getByRole('link', { name: 'Mis tareas', exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Buscar documentos' })).toBeVisible();
  await expect(editor(page)).toContainText('Una página para volver a consultar.');
  await menu.getByRole('link', { name: 'Primeros pasos en a·mate', exact: true }).click();
  await expect(page.getByLabel('Nombre de la carpeta')).toHaveValue('Primeros pasos en a·mate');
  await openSidebarTools(page);
  await menu.getByRole('link', { name: 'Memoria Ambar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Memoria Ambar', exact: true })).toBeVisible();
  await openSidebarTools(page);
  await favorites.getByRole('button', { name: title }).click();
  await expect(page).toHaveURL(location);
  await page.reload();
  await sidebar.getByRole('button', { name: 'Personalizar barra lateral' }).click();
  for (const toggle of [starter, memory, tasks, search]) {
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
  await preferences.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(starterFolder).toBeVisible();
  await expect(memoryFolder).toBeVisible();
  await expect(sidebar.getByRole('group', { name: 'Accesos fijados' }).getByRole('link', { name: 'Mis tareas' })).toBeVisible();
  await sidebar.getByRole('button', { name: 'Menú de cuenta de Navegación' }).click();
  await page.getByRole('menuitem', { name: 'Plan y consumo' }).click();
  await expect(page.getByRole('tab', { name: 'Plan y consumo' })).toHaveAttribute('aria-selected', 'true');
  await sidebar.getByRole('button', { name: 'Volver al espacio' }).click();
  await expect(page).toHaveURL(location);
  await sidebar.screenshot({ path: info.outputPath('barra-personal.png'), animations: 'disabled' });

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'es-ES',
    extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.176' }, storageState: { cookies: await page.context().cookies(), origins: [] } });
  try {
    const mobile = await phone.newPage();
    await mobile.goto(location);
    await mobile.getByRole('button', { name: 'Abrir navegación' }).click();
    const mobileTree = mobile.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
    await expect(mobileTree.locator('.tree-star')).toBeVisible();
    await expect(mobile.getByRole('group', { name: 'Accesos fijados' }).getByRole('link', { name: 'Mis tareas' })).toBeVisible();
    await mobileTree.getByRole('button', { name: `Opciones de ${title}` }).click();
    await mobile.getByRole('menuitem', { name: 'Quitar de favoritos' }).click();
    await expect(mobileTree.locator('.tree-star')).toHaveCount(0);
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await phone.close(); }
  await page.reload();
  await expect(marker).toHaveCount(0);
  await tree.getByRole('button', { name: title, exact: true }).hover();
  await expect(page.getByRole('tooltip', { name: title, exact: true })).toBeVisible();
  await tree.getByRole('button', { name: `Opciones de ${title}` }).click();
  await page.getByRole('menuitem', { name: 'Añadir a favoritos' }).click();
  await expect(marker).toBeVisible();

  const switcher = sidebar.locator('.workspace-switcher');
  const firstSpace = await switcher.locator('strong').innerText();
  await switcher.getByRole('button', { name: 'Cambiar de espacio' }).click();
  await page.getByRole('menuitem', { name: 'Crear un espacio' }).click();
  const newSpace = page.getByRole('dialog', { name: 'Un nuevo espacio' });
  await newSpace.getByRole('textbox').fill('Proyecto independiente');
  await newSpace.getByRole('button', { name: 'Crear espacio' }).click();
  await expect(switcher).toContainText('Proyecto independiente');
  await expect(marker).toHaveCount(0);
  await expect(pinned.getByRole('link', { name: 'Mis tareas' })).toBeVisible();
  await switcher.getByRole('button', { name: 'Cambiar de espacio' }).click();
  await page.getByRole('menuitem').filter({ hasText: firstSpace }).click();
  await expect(marker).toBeVisible();
  await expect(sidebar.getByRole('group', { name: 'Accesos fijados' }).getByRole('link', { name: 'Mis tareas' })).toBeVisible();
});

test('access indicators follow inherited permissions and remain usable with a keyboard or on a short screen', async ({ page }) => {
  await page.context().addCookies([{ name: 'amate_locale', value: 'es', url: origin }]);
  const { workspaceId, location } = await fixture(page, 'Texto de prueba.', 186);
  const headers = { Origin: origin };
  const profile = await page.request.patch('/api/companion', { headers, data: { name: 'Nube' } });
  expect(profile.ok()).toBe(true);
  const request = await page.request.post('/api/documents', { headers, data: {
    workspaceId, title: 'Una carpeta con un nombre lo bastante largo para truncarse en la barra lateral', kind: 'folder',
  } });
  const folder = await request.json() as { id: string; title: string };
  const child = await page.request.post('/api/documents', { headers, data: { workspaceId, parentId: folder.id, title: 'Página hija' } });
  expect(child.ok()).toBe(true);
  await openDocument(page, location);
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  const tree = sidebar.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
  const name = tree.getByRole('button', { name: folder.title, exact: true });
  await name.focus();
  await expect(page.getByRole('tooltip', { name: folder.title })).toBeVisible();
  await name.press('ArrowRight');
  await name.press('ArrowDown');
  const pageName = tree.getByRole('button', { name: 'Página hija', exact: true });
  await expect(pageName).toBeFocused();
  await expect(tree.getByRole('button', { name: 'Ver acceso de «Página hija»' })).toHaveCount(0);
  await pageName.press('ArrowLeft');
  await expect(name).toBeFocused();
  const access = tree.getByRole('button', { name: `Ver acceso de «${folder.title}»` });
  await expect(access).toHaveText('Solo tú');
  await access.focus();
  await expect(page.getByRole('tooltip', { name: 'Eres el único miembro del espacio.' })).toBeVisible();
  await access.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Compartir carpeta' });
  await expect(panel).toContainText('Eres el único miembro del espacio.');
  await panel.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(access).toBeFocused();

  await page.setViewportSize({ width: 390, height: 490 });
  await page.getByRole('button', { name: 'Abrir navegación' }).click();
  const memory = tree.getByRole('button', { name: 'Ver acceso de «Memoria Nube»' });
  await memory.click();
  const privatePanel = page.getByRole('dialog', { name: 'Ver acceso de «Memoria Nube»' });
  await expect(privatePanel).toContainText('Esta memoria es privada.');
  await expect(privatePanel.getByRole('button', { name: 'Invitar' })).toHaveCount(0);
  await expect(privatePanel.getByRole('tab', { name: 'Publicar' })).toHaveCount(0);
  await privatePanel.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(memory).toBeFocused();
  await tree.getByRole('button', { name: 'Expandir Primeros pasos en a·mate', exact: true }).click();
  await expect(tree.getByRole('button', { name: 'Contraer Primeros pasos en a·mate', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await sidebar.getByRole('button', { name: 'Personalizar barra lateral' }).scrollIntoViewIfNeeded();
  await expect(sidebar.locator('.workspace-switcher')).toBeInViewport({ ratio: 1 });
  await expect(sidebar.getByRole('button', { name: 'Abrir configuración' })).toBeInViewport({ ratio: 1 });
  expect(await sidebar.locator('.sidebar-browser').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
});
