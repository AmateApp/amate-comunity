import { createFromSidebar } from '../support/sidebar';
import { chooseSelect } from "../support/select-choice";
import { randomUUID } from 'node:crypto';
import { test, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl) throw new Error('WEB_URL is required for the folder browser test.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
const editor = (page: Page) => page.locator('[contenteditable="true"][aria-label="Contenido del documento"]');
const tree = (page: Page) => page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 90_000 });
type Item = { id: string; parentId: string | null; kind: 'page' | 'folder'; title: string; revision: number };

async function json<T>(context: BrowserContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await context.request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), `QA request failed with HTTP ${response.status()}`).toBeTruthy();
  return await response.json() as T;
}

async function register(context: BrowserContext, label: string) {
  const suffix = randomUUID();
  return registerTestAccount(context.request, {
    name: `QA carpetas ${label}`, email: `folders-${suffix}@example.test`, password: `Amate-folders-${suffix}!`,
  });
}

async function selectedId(page: Page) {
  await expect.poll(() => new URL(page.url()).searchParams.get('document')).toMatch(/^[0-9a-f-]{36}$/);
  return new URL(page.url()).searchParams.get('document')!;
}

async function renameTitle(page: Page, label: string, title: string) {
  const field = page.getByRole('textbox', { name: label, exact: true });
  await field.click();
  await field.fill(title);
  await field.press('Enter');
  await expect(tree(page).getByRole('button', { name: title, exact: true })).toBeVisible();
}

async function captureFolder(page: Page, info: TestInfo, name: string) {
  expect(new URL(page.url()).pathname).toBe('/app');
  await expect(page.locator('article.folder-view')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}

test('the sidebar lists the newest folders first at each level', async ({ page }) => {
  await page.context().addCookies([{ name: 'amate_locale', value: 'es', url: origin }]);
  await register(page.context(), 'Orden');
  const [workspace] = await json<{ id: string }[]>(page.context(), '/api/workspaces');
  await page.goto(url(`/app?workspace=${workspace.id}&view=all`));
  const roots = tree(page).locator(':scope > div > .tree-row-folder .tree-title');
  await expect(roots).toHaveText(['Primeros pasos en a·mate', 'Memoria Ambar']);

  await createFromSidebar(page, 'Nueva carpeta');
  await renameTitle(page, 'Nombre de la carpeta', 'Primera carpeta');
  await expect(roots).toHaveText(['Primera carpeta', 'Primeros pasos en a·mate', 'Memoria Ambar']);
  const firstId = await selectedId(page);
  await page.goto(url(`/app?workspace=${workspace.id}&view=all`));
  await createFromSidebar(page, 'Nueva carpeta');
  await renameTitle(page, 'Nombre de la carpeta', 'Segunda carpeta');
  await expect(roots).toHaveText(['Segunda carpeta', 'Primera carpeta', 'Primeros pasos en a·mate', 'Memoria Ambar']);

  await tree(page).getByRole('button', { name: 'Primera carpeta', exact: true }).click();
  await page.locator('.document-edit-time').click();
  const dates = page.locator('.document-facts time');
  await expect(dates).toHaveCount(2);
  const createdAt = await dates.first().getAttribute('datetime');
  const originalEdit = await dates.last().getAttribute('datetime');
  await page.keyboard.press('Escape');
  await renameTitle(page, 'Nombre de la carpeta', 'Primera carpeta editada');
  await page.locator('.document-edit-time').click();
  await expect(dates.first()).toHaveAttribute('datetime', createdAt!);
  await expect.poll(async () => (await dates.last().getAttribute('datetime'))! > originalEdit!).toBe(true);
  await page.keyboard.press('Escape');
  await expect(roots).toHaveText(['Segunda carpeta', 'Primera carpeta editada', 'Primeros pasos en a·mate', 'Memoria Ambar']);

  for (const title of ['Primera subcarpeta', 'Segunda subcarpeta']) {
    await json(page.context(), '/api/documents', 'POST', { workspaceId: workspace.id, parentId: firstId, kind: 'folder', title });
  }
  await page.reload();
  const subfolders = tree(page).locator(`[data-document-id="${firstId}"] + div .tree-row-folder .tree-title`);
  await expect(subfolders).toHaveText(['Segunda subcarpeta', 'Primera subcarpeta']);
  await expect(roots).toHaveText(['Segunda carpeta', 'Primera carpeta editada', 'Primeros pasos en a·mate', 'Memoria Ambar']);
});

test('the sidebar reveals the active document branch and leaves other folders closed by default', async ({ page }) => {
  await page.context().addCookies([{ name: 'amate_locale', value: 'es', url: origin }]);
  await register(page.context(), 'Rama activa');
  const [workspace] = await json<{ id: string }[]>(page.context(), '/api/workspaces');
  const create = (title: string, kind: Item['kind'], parentId: string | null = null) =>
    json<Item>(page.context(), '/api/documents', 'POST', { workspaceId: workspace.id, title, kind, parentId });
  const project = await create('Proyecto', 'folder');
  const notes = await create('Notas', 'folder', project.id);
  const document = await create('Documento activo', 'page', notes.id);
  await create('Subpágina del documento', 'page', document.id);
  await create('Carpeta del documento', 'folder', document.id);
  await create('Otra rama', 'folder', project.id);
  const archive = await create('Archivo', 'folder');
  const manual = await create('Consulta', 'folder');
  await create('Documento del archivo', 'page', archive.id);
  await create('Documento de consulta', 'page', manual.id);

  const baseUrl = `/app?workspace=${workspace.id}`;
  const toggle = (title: string, open: boolean) => tree(page).getByRole('button', { name: `${open ? 'Contraer' : 'Expandir'} ${title}`, exact: true });
  const item = (title: string) => tree(page).getByRole('button', { name: title, exact: true });

  await page.goto(url(`${baseUrl}&view=all`));
  await expect(toggle('Proyecto', false)).toBeVisible();
  await expect(toggle('Primeros pasos en a·mate', false)).toBeVisible();
  await expect(item('Notas')).toBeHidden();

  await page.goto(url(`${baseUrl}&document=${document.id}`));
  await expect(toggle('Proyecto', true)).toBeVisible();
  await expect(toggle('Notas', true)).toBeVisible();
  await expect(item('Otra rama')).toBeVisible();
  await expect(toggle('Otra rama', false)).toHaveCount(0);
  await expect(item('Documento activo')).toHaveAttribute('aria-current', 'page');
  const article = page.locator('article[data-reading-page]');
  await expect(article.getByLabel('Título de la página')).toHaveValue('Documento activo');
  await expect(article.getByText('SUBPÁGINAS Y CARPETAS', { exact: true })).toHaveCount(0);
  await expect(article.getByRole('button', { name: 'Subpágina del documento', exact: true })).toHaveCount(0);
  await expect(article.getByRole('button', { name: 'Carpeta del documento', exact: true })).toHaveCount(0);
  await toggle('Documento activo', false).click();
  await expect(item('Carpeta del documento')).toBeVisible();
  await item('Subpágina del documento').click();
  await expect(item('Subpágina del documento')).toHaveAttribute('aria-current', 'page');
  await expect(item('Documento del archivo')).toBeHidden();
  await toggle('Consulta', false).click();
  await expect(item('Documento de consulta')).toBeVisible();

  await item('Archivo').click();
  await expect(toggle('Proyecto', false)).toBeVisible();
  await expect(item('Documento del archivo')).toBeVisible();
  await expect(item('Documento de consulta')).toBeVisible();
  await item('Documento del archivo').click();
  await expect(item('Documento del archivo')).toHaveAttribute('aria-current', 'page');
  await toggle('Archivo', true).click();
  await expect(item('Documento del archivo')).toBeHidden();
  await expect(page.getByLabel('Título de la página')).toHaveValue('Documento del archivo');

  await page.reload();
  await expect(item('Documento del archivo')).toHaveAttribute('aria-current', 'page');
  await expect(item('Documento de consulta')).toBeHidden();
});

test('folders organize nested pages, preserve edits after moves and reload, and remain read-only for readers', async ({ browser, page }, testInfo) => {
  test.setTimeout(360_000);
  const readerContext = await browser.newContext({ locale: 'es-ES', viewport: { width: 1440, height: 1000 } });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await register(page.context(), 'Autora');
    const reader = await register(readerContext, 'Lectora');
    const suffix = randomUUID().slice(0, 8);
    const workspace = await json<{ id: string; name: string }>(page.context(), '/api/workspaces', 'POST', { name: `Archivo QA ${suffix}` });
    await page.goto(url(`/app?workspace=${workspace.id}`));
    await expect(page.locator('.workspace-switcher')).toContainText(workspace.name);

    const rootTitle = `Documentación ${suffix}`;
    await createFromSidebar(page, 'Nueva carpeta');
    await expect(page.getByLabel('Nombre de la carpeta', { exact: true })).toHaveValue('Carpeta sin título');
    await renameTitle(page, 'Nombre de la carpeta', rootTitle);
    const rootId = await selectedId(page);
    await expect(page.locator('article.folder-view')).toBeVisible();
    await expect(page.locator('.document-editor')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Historial de versiones', exact: true })).toHaveCount(0);

    const childTitle = `Guías ${suffix}`;
    await page.locator('article.folder-view').getByRole('button', { name: 'Nueva subcarpeta', exact: true }).click();
    await expect(page.getByLabel('Nombre de la carpeta', { exact: true })).toHaveValue('Carpeta sin título');
    await renameTitle(page, 'Nombre de la carpeta', childTitle);
    const childId = await selectedId(page);
    expect(childId).not.toBe(rootId);
    const rootToggle = tree(page).getByRole('button', { name: `Contraer ${rootTitle}`, exact: true });
    await expect(rootToggle).toHaveAttribute('aria-expanded', 'true');
    expect(await rootToggle.getAttribute('aria-controls')).toBeTruthy();
    await rootToggle.click();
    await expect(tree(page).getByRole('button', { name: `Expandir ${rootTitle}`, exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(tree(page).getByRole('button', { name: childTitle, exact: true })).not.toBeVisible();
    await tree(page).getByRole('button', { name: `Expandir ${rootTitle}`, exact: true }).click();
    await expect(tree(page).getByRole('button', { name: childTitle, exact: true })).toBeVisible();

    const nestedPageTitle = `Primera guía ${suffix}`;
    const nestedText = `Contenido de la guía dentro de la subcarpeta ${suffix}.`;
    await page.locator('article.folder-view').getByRole('button', { name: 'Nueva página', exact: true }).click();
    await expect(page.getByLabel('Título de la página', { exact: true })).toHaveValue('Sin título');
    await renameTitle(page, 'Título de la página', nestedPageTitle);
    const nestedPageId = await selectedId(page);
    await expect(editor(page)).toBeVisible({ timeout: 90_000 });
    await editor(page).click();
    await page.keyboard.insertText(nestedText);
    await saved(page);

    const movedTitle = `Página para organizar ${suffix}`;
    const movedText = `Texto conservado después de mover esta página ${suffix}.`;
    await createFromSidebar(page, 'Nueva página');
    await expect(page.getByLabel('Título de la página', { exact: true })).toHaveValue('Sin título');
    await renameTitle(page, 'Título de la página', movedTitle);
    const movedPageId = await selectedId(page);
    await expect(editor(page)).toBeVisible({ timeout: 90_000 });
    await editor(page).click();
    await page.keyboard.insertText(movedText);
    await saved(page);
    await tree(page).getByRole('button', { name: `Opciones de ${movedTitle}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Mover página', exact: true }).click();
    const moveDialog = page.getByRole('dialog', { name: 'Mover página', exact: true });
    await chooseSelect(page, moveDialog.getByLabel('Ubicación de destino', { exact: true }), new RegExp(childTitle + "$"));
    await moveDialog.getByRole('button', { name: 'Mover página', exact: true }).click();
    await expect(moveDialog).not.toBeVisible();
    await expect.poll(async () => (await json<Item[]>(page.context(), `/api/documents?workspaceId=${workspace.id}`)).find(item => item.id === movedPageId)?.parentId).toBe(childId);

    const renamedChild = `Guías compartidas ${suffix}`;
    await tree(page).getByRole('button', { name: `Opciones de ${childTitle}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Renombrar', exact: true }).click();
    const renameDialog = page.getByRole('dialog', { name: 'Renombrar carpeta', exact: true });
    await renameDialog.getByLabel('Nombre', { exact: true }).fill(renamedChild);
    await renameDialog.getByRole('button', { name: 'Guardar nombre', exact: true }).click();
    await expect(renameDialog).not.toBeVisible();
    await page.reload();
    await expect(editor(page)).toContainText(movedText, { timeout: 90_000 });
    await saved(page);
    await expect(tree(page).getByRole('button', { name: renamedChild, exact: true })).toBeVisible();
    const items = await json<Item[]>(page.context(), `/api/documents?workspaceId=${workspace.id}`);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: rootId, kind: 'folder', parentId: null }),
      expect.objectContaining({ id: childId, kind: 'folder', parentId: rootId, title: renamedChild }),
      expect.objectContaining({ id: nestedPageId, kind: 'page', parentId: childId }),
      expect.objectContaining({ id: movedPageId, kind: 'page', parentId: childId }),
    ]));
    const persisted = await json<{ markdown: string }>(page.context(), `/api/documents/${nestedPageId}`);
    expect(persisted.markdown).toContain(nestedText);

    await tree(page).getByRole('button', { name: renamedChild, exact: true }).click();
    await expect(page.locator('article.folder-view')).toContainText(nestedPageTitle);
    await expect(page.locator('article.folder-view')).toContainText(movedTitle);
    await captureFolder(page, testInfo, 'folders-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await captureFolder(page, testInfo, 'folders-mobile');

    await json(page.context(), `/api/workspaces/${workspace.id}/members`, 'POST', { email: reader.user.email, role: 'reader' });
    await acceptTestInvitation(readerContext.request, reader.user.email);
    const readerPage = await readerContext.newPage();
    await readerPage.goto(url(`/app?workspace=${workspace.id}&document=${childId}`));
    await expect(readerPage.locator('article.folder-view')).toContainText(renamedChild);
    await expect(readerPage.getByLabel('Nombre de la carpeta', { exact: true })).toHaveCount(0);
    await expect(readerPage.getByRole('button', { name: 'Crear en Documentos', exact: true })).toHaveCount(0);
    await expect(readerPage.locator('article.folder-view').getByRole('button', { name: 'Nueva subcarpeta', exact: true })).toHaveCount(0);
    await expect(readerPage.locator('article.folder-view').getByRole('button', { name: 'Nueva página', exact: true })).toHaveCount(0);
    // Advanced readers can download folders and pages, while every editing action
    // must remain unavailable in both tree menus and the folder header.
    const downloadMenus = [
      { trigger: readerPage.getByRole('button', { name: 'Opciones de la carpeta', exact: true }), items: ['Añadir a favoritos', 'Información del documento', 'Exportar y reutilizar', 'Idioma', 'Tema'] },
      ...[renamedChild, nestedPageTitle].map(title => ({
        trigger: tree(readerPage).getByRole('button', { name: `Opciones de ${title}`, exact: true }),
        items: ['Añadir a favoritos', 'Descargar sin conexión', 'Compartir'],
      })),
    ];
    for (const { trigger, items } of downloadMenus) {
      await trigger.click();
      const menu = readerPage.getByRole('menu');
      await expect(menu.getByRole('menuitem')).toHaveText(items);
      await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(0);
      await readerPage.keyboard.press('Escape');
      await expect(menu).not.toBeVisible();
    }
    await tree(readerPage).getByRole('button', { name: nestedPageTitle, exact: true }).click();
    await expect(readerPage.getByLabel('Contenido del documento, solo lectura', { exact: true })).toHaveAttribute('contenteditable', 'false', { timeout: 90_000 });
    await expect(readerPage.getByLabel('Contenido del documento, solo lectura', { exact: true })).toContainText(nestedText);
    await expect(readerPage.getByRole('toolbar', { name: 'Formato del documento', exact: true })).toHaveCount(0);
    const folder = await json<{ metadataRevision: number; kind: string; markdown: string; sections: unknown[]; role: string }>(readerContext, `/api/documents/${childId}`);
    expect(folder).toMatchObject({ kind: 'folder', markdown: '', sections: [], role: 'reader' });
    const denied = await readerContext.request.patch(url(`/api/documents/${childId}`), { headers: { Origin: origin }, data: { title: 'Cambio prohibido', expectedRevision: folder.metadataRevision, operationId: randomUUID() } });
    expect(denied.status()).toBe(403);
    testInfo.annotations.push({ type: 'isolated-qa-workspace', description: workspace.id });
  } finally { await readerContext.close(); }
});
