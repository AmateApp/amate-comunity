import { createFromSidebar, openSidebarTools } from '../support/sidebar';
import { chooseSelect } from "../support/select-choice";
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl) throw new Error('WEB_URL is required. Start Amate with migrated PostgreSQL, Redis and Hocuspocus before running browser tests.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, webUrl).toString();
let nextTestAddress = 180;

async function register(context: BrowserContext, label: string) {
  // Isolate disposable identities while preserving the production IP rate limits.
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': `203.0.113.${nextTestAddress++}` });
  const suffix = randomUUID();
  const identity = { name: `${label} ${suffix.slice(0, 6)}`, email: `documents-${suffix}@example.test`, password: `Amate-test-${suffix}!` };
  const result = await registerTestAccount(context.request, identity);
  return { ...identity, id: result.user.id };
}

const editor = (page: Page) => page.locator('[contenteditable="true"][aria-label="Contenido del documento"]');
// The browser moves its caret on mousedown; the editor adopts it a moment later.
// Keys sent in between are applied at the editor's previous position, so wait for
// the table toolbar, which follows the editor's own selection.
const caretInTable = (page: Page) => expect(page.getByRole('toolbar', { name: 'Editar tabla', exact: true })).toBeVisible();
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });

type DelayedCloseEvent = { name: string; at: number; online?: boolean; code?: number };
type DelayedCloseHarness = {
  events: DelayedCloseEvent[];
  readonly pending: boolean;
  arm: () => void;
  release: () => void;
};

declare global {
  interface Window { __amateDelayedClose: DelayedCloseHarness }
}

async function holdNextNativeClose(context: BrowserContext, collaborationOrigin: string) {
  await context.addInitScript(({ collaborationOrigin }) => {
    let armed = false;
    let releaseClose: (() => void) | null = null;
    const events: DelayedCloseEvent[] = [];
    const record = (event: Omit<DelayedCloseEvent, 'at'>) => events.push({ ...event, at: Date.now() });
    Object.defineProperty(window, '__amateDelayedClose', {
      value: {
        events,
        get pending() { return releaseClose !== null; },
        arm() { armed = true; },
        release() { const release = releaseClose; releaseClose = null; release?.(); },
      },
    });
    for (const name of ['offline', 'online']) {
      window.addEventListener(name, () => record({ name, online: navigator.onLine }));
    }
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = new Proxy(NativeWebSocket, {
      construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget) as WebSocket;
        if (new URL(String(args[0]), location.href).origin !== collaborationOrigin) return socket;
        record({ name: 'transport-created' });
        socket.addEventListener('close', event => {
          if (!armed) return;
          armed = false;
          // The network and native socket are real. Hold only delivery to the
          // application's listeners, as can happen across a short WAN outage.
          event.stopImmediatePropagation();
          record({ name: 'native-close-held', code: event.code });
          const close = { code: event.code, reason: event.reason, wasClean: event.wasClean };
          releaseClose = () => {
            record({ name: 'close-delivered', code: close.code });
            socket.dispatchEvent(new CloseEvent('close', close));
          };
        });
        return socket;
      },
    });
  }, { collaborationOrigin });
}

async function captureEvidence(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}

test('image controls follow the image and persist its size and alignment', async ({ page }) => {
  await register(page.context(), 'Imagen');
  const spaces = await page.request.get(url('/api/workspaces'));
  const [workspace] = await spaces.json() as { id: string }[];
  const response = await page.request.post(url('/api/documents'), {
    headers: { Origin: origin },
    data: { workspaceId: workspace.id, title: 'Diseño de imagen', markdown: '![Símbolo de Amate](/brand/icon-512.png)' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json() as { id: string };
  await page.goto(url('/app?workspace=' + workspace.id + '&document=' + id));
  await saved(page);
  const image = editor(page).getByRole('img', { name: 'Símbolo de Amate' });
  const row = editor(page).locator('[data-node="image"]');
  await image.click();
  await expect(row).toHaveClass(/ProseMirror-selectednode/);
  const controls = row.getByRole('group', { name: 'Alineación de la imagen' });
  await expect(controls.getByRole('button', { name: 'Alinear imagen a la izquierda' })).toHaveAttribute('aria-pressed', 'true');

  const resize = async (edge: 'left' | 'right', delta: number) => {
    const handle = row.locator('[data-resize-handle="' + edge + '"]');
    const before = (await image.boundingBox())!.width;
    await expect(handle).toHaveCSS('opacity', '1');
    const { x, y, width, height } = (await handle.boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + delta, y + height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(before + 20);
    await saved(page);
  };
  await resize('right', 100);
  await controls.getByRole('button', { name: 'Centrar imagen' }).click();
  await expect(image).toHaveAttribute('data-image-align', 'center');
  await resize('left', -60);
  await controls.getByRole('button', { name: 'Alinear imagen a la derecha' }).click();
  await expect(image).toHaveAttribute('data-image-align', 'right');
  const width = (await image.boundingBox())!.width;
  await saved(page);

  await page.reload();
  await expect(image).toHaveAttribute('data-image-align', 'right');
  await expect.poll(async () => (await image.boundingBox())!.width).toBe(width);
  const imageBox = (await image.boundingBox())!;
  const rowBox = (await row.boundingBox())!;
  expect(Math.abs(imageBox.x + imageBox.width - rowBox.x - rowBox.width)).toBeLessThan(2);

  await page.setViewportSize({ width: 360, height: 780 });
  await image.click();
  await expect(controls).toBeInViewport({ ratio: 1 });
  await expect(controls.getByRole('button', { name: 'Alinear imagen a la derecha' })).toHaveAttribute('aria-pressed', 'true');
});

test('workspace UI imports, edits, finds, versions, exports, moves and deletes a Markdown hierarchy', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await register(page.context(), 'Autora');
  await page.goto(url('/app'));
  await expect(page).toHaveURL(current => current.searchParams.has('document'));
  await page.getByRole('button', { name: 'Cambiar de espacio' }).click();
  await page.getByRole('menuitem', { name: 'Crear un espacio', exact: true }).click();
  const workspaceName = `Estudio ${randomUUID().slice(0, 8)}`;
  await page.getByLabel('Nombre del espacio').fill(workspaceName);
  await page.getByRole('button', { name: 'Crear espacio', exact: true }).click();
  await expect(page.locator('.workspace-switcher')).toContainText(workspaceName);

  const importedTitle = `Plan ${randomUUID().slice(0, 8)}`;
  const markdown = '# Hoja de ruta\n\nUna idea compartida.\n\n| Tema | Estado |\n| --- | --- |\n| Editor | Listo |\n\n```typescript\nconst plan = true;\n```\n\n- [ ] Revisar documentación\n';
  await page.locator('input[type="file"]').setInputFiles({ name: `${importedTitle}.md`, mimeType: 'text/markdown', buffer: Buffer.from(markdown) });
  await expect(page.getByLabel('Título de la página')).toHaveValue(importedTitle);
  await expect(editor(page).getByRole('table')).toContainText('Editor');
  await expect(editor(page).locator('pre')).toContainText('const plan = true;');
  await saved(page);
  await page.locator('.document-edit-time').click();
  const dates = page.locator('.document-facts time');
  await expect(dates).toHaveCount(2);
  const createdAt = await dates.first().getAttribute('datetime');
  const originalEdit = await dates.last().getAttribute('datetime');
  await page.keyboard.press('Escape');
  await captureEvidence(page, testInfo, 'document-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await captureEvidence(page, testInfo, 'document-mobile');
  await page.getByRole('button', { name: 'Abrir navegación', exact: true }).click();
  await expect(page.locator('.sidebar-open')).toBeVisible();
  await captureEvidence(page, testInfo, 'document-mobile-navigation');
  await page.locator('.sidebar-open').getByRole('button', { name: 'Cerrar navegación', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const importedUrl = page.url();

  const tableCell = editor(page).getByRole('table').getByRole('row').nth(1).getByRole('cell').nth(1);
  await expect(tableCell).toHaveText('Listo');
  await tableCell.locator('p').click();
  await expect.poll(() => tableCell.evaluate(cell => cell.contains(window.getSelection()?.anchorNode ?? null))).toBe(true);
  await caretInTable(page);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(' revisado');
  await expect(editor(page)).toContainText('revisado');
  await expect(tableCell.locator('p')).toHaveCount(1);
  await saved(page);
  await tableCell.locator('p').click();
  await expect.poll(() => tableCell.evaluate(cell => cell.contains(window.getSelection()?.anchorNode ?? null))).toBe(true);
  await caretInTable(page);
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.insertText('Segunda línea de la celda.');
  await expect(tableCell).toContainText('Segunda línea de la celda.');
  await saved(page);

  await editor(page).locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Esta frase pertenece a la segunda edición.');
  await expect(editor(page)).toContainText('segunda edición');
  await saved(page);
  await page.locator('.document-edit-time').click();
  await expect(dates.first()).toHaveAttribute('datetime', createdAt!);
  await expect.poll(async () => (await dates.last().getAttribute('datetime'))! > originalEdit!).toBe(true);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /Buscar documentos/ }).click();
  await page.getByRole('textbox', { name: 'Buscar documentos', exact: true }).fill(importedTitle);
  await expect(page.locator('.search-result')).toHaveCount(1);
  await page.locator('.search-result').click();
  await expect(page).toHaveURL(importedUrl);

  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Información del documento', exact: true }).click();
  await page.getByRole('button', { name: 'Historial de versiones', exact: true }).click();
  await page.locator('.version-item').filter({ hasText: 'Primera versión' }).click();
  await expect(page.locator('.version-preview')).toContainText('Hoja de ruta');
  await expect(page.locator('.version-preview')).not.toContainText('segunda edición');
  await page.getByRole('button', { name: 'Restaurar esta versión' }).click();
  await page.getByRole('button', { name: 'Confirmar restauración' }).click();
  await expect(page.locator('.toast')).toContainText('Versión restaurada');
  await expect(editor(page)).not.toContainText('segunda edición');
  await saved(page);

  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Exportar y reutilizar' }).click();
  await page.getByRole('menuitem', { name: 'Exportar Markdown' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`${importedTitle}.md`);
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const exported = await readFile(downloadPath!, 'utf8');
  expect(exported).toMatch(/\|\s*Tema\s*\|\s*Estado\s*\|/);
  expect(exported).toContain('```typescript');
  expect(exported).not.toContain('segunda edición');

  await createFromSidebar(page, 'Nueva página');
  await expect(page).not.toHaveURL(importedUrl);
  const newTitle = page.getByRole('textbox', { name: 'Título de la página', exact: true });
  await expect(newTitle).toHaveValue('Sin título');
  const folderTitle = `Proyecto ${randomUUID().slice(0, 8)}`;
  await newTitle.click();
  await expect(newTitle).toHaveValue('');
  await newTitle.fill(folderTitle);
  await newTitle.press('Enter');
  await expect(page.locator('.document-tree').getByRole('button', { name: importedTitle, exact: true })).toBeVisible();
  await expect(page.locator('.document-tree').getByRole('button', { name: folderTitle, exact: true })).toBeVisible();
  await page.locator('.document-tree').getByRole('button', { name: importedTitle, exact: true }).hover();
  await page.getByRole('button', { name: `Opciones de ${importedTitle}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Mover página', exact: true }).click();
  await chooseSelect(page, page.getByLabel('Ubicación de destino'), new RegExp(folderTitle + "$"));
  await page.getByRole('button', { name: 'Mover página', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('Página movida');
  await page.locator('.document-tree').getByRole('button', { name: folderTitle, exact: true }).hover();
  await page.getByRole('button', { name: `Opciones de ${folderTitle}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Eliminar página', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('subpáginas');
  await page.getByRole('button', { name: 'Eliminar página', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('Página eliminada');
  await expect(page.getByRole('button', { name: `Opciones de ${folderTitle}`, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Opciones de ${importedTitle}`, exact: true })).toHaveCount(0);
});

test('two editors converge after concurrent edits and a disconnection while readers remain read-only', async ({ browser, page }) => {
  test.setTimeout(240_000);
  const collaboratorContext = await browser.newContext({ locale: 'es-ES' });
  const readerContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const owner = await register(page.context(), 'Administradora');
    const collaborator = await register(collaboratorContext, 'Editora');
    const reader = await register(readerContext, 'Lectora');
    const workspaceResponse = await page.request.post(url('/api/workspaces'), { headers: { Origin: origin }, data: { name: `Colaboración ${randomUUID().slice(0, 8)}` } });
    expect(workspaceResponse.ok(), await workspaceResponse.text()).toBeTruthy();
    const workspace = await workspaceResponse.json() as { id: string };
    const documentResponse = await page.request.post(url('/api/documents'), { headers: { Origin: origin }, data: { workspaceId: workspace.id, title: 'Documento compartido', markdown: '# Primera\n\nInicio A.\n\n# Segunda\n\nInicio B.' } });
    expect(documentResponse.ok(), await documentResponse.text()).toBeTruthy();
    const document = await documentResponse.json() as { id: string };
    const documentUrl = url(`/app?workspace=${workspace.id}&document=${document.id}`);
    await page.goto(documentUrl);
    await saved(page);

    await openSidebarTools(page);
    await page.getByRole('button', { name: 'Miembros del espacio' }).click();
    await page.getByRole('button', { name: 'Invitar', exact: true }).click();
    await page.getByLabel('Invitar por correo').fill(collaborator.email);
    await chooseSelect(page, page.getByLabel('Rol del nuevo miembro'), 'Editor');
    await page.getByRole('button', { name: 'Invitar', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Invitaciones pendientes' }).getByText(collaborator.email, { exact: true })).toBeVisible();
    await acceptTestInvitation(collaboratorContext.request, collaborator.email);
    await page.getByRole('button', { name: 'Invitar', exact: true }).click();
    await page.getByLabel('Invitar por correo').fill(reader.email);
    await chooseSelect(page, page.getByLabel('Rol del nuevo miembro'), 'Lector avanzado');
    await page.getByRole('button', { name: 'Invitar', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Invitaciones pendientes' }).getByText(reader.email, { exact: true })).toBeVisible();
    await acceptTestInvitation(readerContext.request, reader.email);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();

    const sessionResponse = await collaboratorContext.request.post(url(`/api/documents/${document.id}/session`), { headers: { Origin: origin }, data: {} });
    expect(sessionResponse.ok()).toBeTruthy();
    const session = await sessionResponse.json() as { url: string };
    await holdNextNativeClose(collaboratorContext, new URL(session.url).origin);
    const collaboratorPage = await collaboratorContext.newPage();
    await collaboratorPage.goto(documentUrl);
    await saved(collaboratorPage);
    await expect.poll(() => page.locator('.presence-avatar').count()).toBe(1);
    await expect(page.locator('.presence-list').getByTitle(collaborator.name, { exact: true })).toBeVisible();
    await expect(page.locator('.presence-list').getByTitle(owner.name, { exact: true })).toHaveCount(0);
    await Promise.all([
      (async () => { await editor(page).locator('p').filter({ hasText: 'Inicio A.' }).click(); await page.keyboard.press('End'); await page.keyboard.insertText(' Texto de administradora.'); })(),
      (async () => { await editor(collaboratorPage).locator('p').filter({ hasText: 'Inicio B.' }).click(); await collaboratorPage.keyboard.press('End'); await collaboratorPage.keyboard.insertText(' Texto de editora.'); })(),
    ]);
    await expect(editor(page)).toContainText('Texto de editora');
    await expect(editor(collaboratorPage)).toContainText('Texto de administradora');
    await saved(page); await saved(collaboratorPage);

    const readerPage = await readerContext.newPage();
    await readerPage.goto(documentUrl);
    await expect(readerPage.getByLabel('Contenido del documento, solo lectura')).toHaveAttribute('contenteditable', 'false');
    await expect(readerPage.getByRole('toolbar', { name: 'Formato del documento' })).toHaveCount(0);
    await expect(readerPage.getByLabel('Título de la página')).toHaveCount(0);
    const current = await (await readerContext.request.get(url(`/api/documents/${document.id}`))).json() as { metadataRevision: number };
    const denied = await readerContext.request.patch(url(`/api/documents/${document.id}`), { headers: { Origin: origin }, data: { title: 'No permitido', expectedRevision: current.metadataRevision, operationId: randomUUID() } });
    expect(denied.status()).toBe(403);

    await collaboratorPage.evaluate(() => window.__amateDelayedClose.arm());
    await collaboratorContext.setOffline(true);
    await expect.poll(() => collaboratorPage.evaluate(() => window.__amateDelayedClose.pending)).toBe(true);
    const connectionScreen = collaboratorPage.getByRole('dialog', { name: 'a·mate', exact: true });
    await expect(connectionScreen).toContainText('Sin conexión');
    await connectionScreen.getByRole('button', { name: 'Volver al documento' }).click();
    await expect(connectionScreen).toHaveCount(0);
    await expect(collaboratorPage.locator('.document-notice')).toHaveText(/Sin conexión/);
    await editor(collaboratorPage).press('ControlOrMeta+End');
    await editor(collaboratorPage).press('Enter');
    await collaboratorPage.keyboard.insertText('Cambio sin conexión.');
    await expect(editor(collaboratorPage)).toContainText('Cambio sin conexión');
    await expect(collaboratorPage.locator('.document-notice')).toContainText('Cambios pendientes');
    await collaboratorContext.setOffline(false);
    await expect.poll(() => collaboratorPage.evaluate(() => window.__amateDelayedClose.events.some(event => event.name === 'online'))).toBe(true);
    const held = await collaboratorPage.evaluate(() => ({ pending: window.__amateDelayedClose.pending, events: window.__amateDelayedClose.events }));
    expect(held.pending).toBe(true);
    expect(held.events.some(event => event.name === 'close-delivered')).toBe(false);
    // A second network flap must not lose the still-pending close of the old socket.
    await collaboratorContext.setOffline(true);
    await expect(collaboratorPage.locator('.document-notice')).toContainText('Cambios pendientes');
    await collaboratorContext.setOffline(false);
    await expect.poll(() => collaboratorPage.evaluate(() => window.__amateDelayedClose.events.filter(event => event.name === 'online').length)).toBe(2);
    await collaboratorPage.evaluate(() => window.__amateDelayedClose.release());
    const timeline = await collaboratorPage.evaluate(() => window.__amateDelayedClose.events);
    const offlineIndex = timeline.findIndex(event => event.name === 'offline');
    const heldIndex = timeline.findIndex(event => event.name === 'native-close-held');
    const onlineIndex = timeline.findIndex(event => event.name === 'online');
    const deliveredIndex = timeline.findIndex(event => event.name === 'close-delivered');
    expect(offlineIndex).toBeGreaterThanOrEqual(0);
    expect(heldIndex).toBeGreaterThan(offlineIndex);
    expect(onlineIndex).toBeGreaterThan(heldIndex);
    expect(deliveredIndex).toBeGreaterThan(onlineIndex);
    const lastOnline = timeline.filter(event => event.name === 'online').at(-1)!;
    expect(timeline[deliveredIndex].at).toBeGreaterThanOrEqual(lastOnline.at);
    await expect.poll(() => collaboratorPage.evaluate(() => window.__amateDelayedClose.events.filter(event => event.name === 'transport-created').length), { timeout: 15_000 }).toBeGreaterThan(held.events.filter(event => event.name === 'transport-created').length);
    await expect(editor(page)).toContainText('Cambio sin conexión', { timeout: 15_000 });
    await saved(collaboratorPage);
    await saved(page);
    await expect(collaboratorPage.locator('.document-notice')).toHaveCount(0);

    const revoked = await page.request.patch(url(`/api/workspaces/${workspace.id}/members`), { headers: { Origin: origin }, data: { userId: collaborator.id, role: 'reader' } });
    expect(revoked.ok(), await revoked.text()).toBeTruthy();
    await expect(connectionScreen.filter({ hasText: 'acceso' }).or(collaboratorPage.locator('.document-editor-readonly'))).toBeVisible({ timeout: 30_000 });
    const deniedAfterRevocation = await collaboratorContext.request.patch(url(`/api/documents/${document.id}`), { headers: { Origin: origin }, data: { title: 'Acceso revocado', expectedRevision: current.metadataRevision, operationId: randomUUID() } });
    expect(deniedAfterRevocation.status()).toBe(403);
    await page.reload();
    await expect(editor(page)).toContainText('Texto de administradora');
    await expect(editor(page)).toContainText('Texto de editora');
    await expect(editor(page)).toContainText('Cambio sin conexión');
    await saved(page);
  } finally {
    await collaboratorContext.close(); await readerContext.close();
  }
});
