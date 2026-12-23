import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { APP_LANGUAGE, DATABASE_LANGUAGE, VOICE_NOTE_LANGUAGE, emptyVoiceNote, newDatabase } from '@amate/editor';
import { devices, test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
// Keep drag geometry independent of changes to the app's branding assets.
const png = readFileSync(new URL('../fixtures/upload-image-180.png', import.meta.url));
let address = 210;
async function register(context: BrowserContext) {
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': `198.51.100.${1 + (test.info().workerIndex * 17 + address++) % 250}` });
  const suffix = randomUUID();
  const identity = { name: 'Editora de bloques', email: `blocks-${suffix}@example.test`, password: `Blocks-${suffix}!` };
  return registerTestAccount(context.request, identity);
}
async function createPage(context: BrowserContext, markdown: string) {
  const workspaceResponse = await context.request.post(`${origin}/api/workspaces`, { headers: { Origin: origin }, data: { name: 'Prueba de bloques' } });
  expect(workspaceResponse.ok()).toBeTruthy();
  const workspace = await workspaceResponse.json() as { id: string };
  const response = await context.request.post(`${origin}/api/documents`, { headers: { Origin: origin }, data: { workspaceId: workspace.id, title: 'Bloques compartidos', markdown } });
  expect(response.ok(), await response.text()).toBeTruthy();
  const document = await response.json() as { id: string };
  return { workspaceId: workspace.id, documentId: document.id, url: `${origin}/app?workspace=${workspace.id}&document=${document.id}` };
}
const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30000 });

async function mobileGesture(page: Page) {
  await expect(page.locator('dialog.am-loading[open]')).toBeHidden();
  const touch = await page.context().newCDPSession(page);
  let x = 0, y = 0;
  async function start(block: Locator, atY?: number) {
    if (atY === undefined) await block.scrollIntoViewIfNeeded();
    const bounds = await block.boundingBox();
    if (!bounds) throw new Error('Missing block for swipe');
    x = Math.round(bounds.x + bounds.width * .75);
    y = Math.round(atY ?? bounds.y + bounds.height / 2);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    return bounds;
  }
  const move = (distance: number) => touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove', touchPoints: [{ x: x - distance, y }],
  });
  const end = () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return { start, move, end };
}

test('deletes a complete block with a deliberate mobile swipe and can undo it', async ({ browser }, info) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'es-ES' });
  try {
    await register(context);
    const document = await createPage(context, '## Visión del producto\n\nUn espacio para personas y agentes de IA.\n\n> Primera línea de la cita.\n>\n> Segunda línea de la cita.\n\nSe conserva después.');
    const page = await context.newPage();
    await page.goto(document.url);
    await saved(page);
    const paragraph = editor(page).getByText('Un espacio para personas y agentes de IA.');
    await paragraph.tap();
    await expect(page.locator('.document-editor-editing')).toBeVisible();
    const quote = editor(page).locator('blockquote');
    const { start, move, end } = await mobileGesture(page);
    const preview = page.locator('.block-swipe-delete');

    await start(quote);
    await move(138);
    await end();
    await expect(preview).toBeHidden();
    await expect(quote).toBeVisible();

    const resting = await start(paragraph);
    const nextBlock = await quote.boundingBox();
    await page.waitForTimeout(600);
    for (const distance of [44, 80]) {
      await move(distance);
      await expect(preview).toBeVisible();
      await expect(preview).toHaveText('Eliminar');
      await expect.poll(() => preview.evaluate(el => el.getBoundingClientRect().width)).toBeCloseTo(distance, 0);
      const panel = (await preview.boundingBox())!;
      expect(panel.x + panel.width).toBeCloseTo(resting.x + resting.width, 0);
      expect(panel.y + panel.height / 2).toBeCloseTo(resting.y + resting.height / 2, 0);
      expect(panel.height).toBeCloseTo(Math.max(44, resting.height), 0);
      expect(await paragraph.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(resting.x - distance, 0);
      expect(await paragraph.evaluate(el => getComputedStyle(el).clipPath)).toContain(`${distance}px`);
      expect(await quote.boundingBox()).toEqual(nextBlock);
    }
    const label = await preview.locator('span').evaluate(el => {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el.lastChild!);
      return { textTop: range.getBoundingClientRect().top, iconBottom: el.querySelector('svg')!.getBoundingClientRect().bottom };
    });
    expect(label.iconBottom).toBeLessThanOrEqual(label.textTop);
    await page.locator('.editor-surface').screenshot({ path: info.outputPath('mobile-swipe-reveal.png'), scale: 'css' });
    await move(138);
    await expect(preview).toHaveText('Suelta para eliminar');
    await move(48);
    await end();
    await expect(preview).toBeHidden();
    expect((await paragraph.boundingBox())!.x).toBeCloseTo(resting.x, 0);
    await expect(paragraph).toHaveCSS('clip-path', 'none');

    await start(quote);
    await page.waitForTimeout(400);
    await move(44);
    await expect(preview.locator('svg')).toBeVisible();
    await move(138);
    await expect(preview).toHaveText('Suelta para eliminar');
    await expect(quote).toBeVisible();
    await end();
    await expect(quote).toHaveCount(0);
    await expect(paragraph).toBeVisible();
    await expect(editor(page).getByText('Se conserva después.')).toBeVisible();
    await saved(page);
    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/api/documents/${document.documentId}`);
      return (await response.json()).markdown;
    }).not.toContain('Primera línea de la cita.');

    await page.getByRole('button', { name: /^Deshacer/ }).click();
    await expect(quote).toContainText('Primera línea de la cita.');
    await expect(quote).toContainText('Segunda línea de la cita.');
    await saved(page);
  } finally {
    await context.close();
  }
});

test('reveals delete on tall blocks and swipes interactive blocks directly from reading', async ({ browser }, info) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'es-ES', viewport: { width: 390, height: 480 } });
  try {
    await register(context);
    const fence = (language: string, content: string) => ['```' + language, content, '```'].join('\n');
    const { url } = await createPage(context, [
      'Inicio.', fence(VOICE_NOTE_LANGUAGE, JSON.stringify(emptyVoiceNote)), '| Columna |\n| --- |\n| Una celda |',
      fence('js', 'console.log(1)'), fence('mermaid', 'graph TD\nA-->B'),
      fence(DATABASE_LANGUAGE, JSON.stringify(newDatabase('table'))),
      fence(APP_LANGUAGE, JSON.stringify({ format: 1, title: 'Mi aplicación', applicationId: null, versionId: null, height: 240 })),
      '![Imagen](https://example.test/imagen.png)', '- [ ] Una tarea', '---',
      '> ' + 'Un bloque largo con muchas líneas. '.repeat(160), 'Se conserva.',
    ].join('\n\n'));
    const page = await context.newPage();
    await page.route('https://example.test/imagen.png', route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.goto(url);
    await saved(page);
    const prose = editor(page);
    const preview = page.locator('.block-swipe-delete');
    const gesture = await mobileGesture(page);
    let filePickers = 0;
    page.on('filechooser', () => { filePickers++; });
    await expect(page.locator('.editor-toolbar')).toBeHidden();
    const targets = [prose.getByRole('button', { name: 'Adjuntar' }), prose.getByText('Una celda'), prose.locator('.code-block pre'),
      prose.locator('.mermaid-preview'), prose.locator('.node-databaseBlock'), prose.getByRole('button', { name: 'Calculadora', exact: true }),
      prose.getByRole('img', { name: 'Imagen' }), prose.getByText('Una tarea', { exact: true }), prose.locator('hr')];
    for (const target of targets) {
      await test.step('Swipe ' + target, async () => {
        await gesture.start(target); await page.waitForTimeout(420); await gesture.move(75);
        await expect(preview).toHaveText('Eliminar'); await expect(preview).toBeVisible();
        await gesture.move(135); await expect(preview).toHaveText('Suelta para eliminar'); await gesture.end();
        await expect(target).toHaveCount(0);
      });
    }
    expect(filePickers).toBe(0);
    const quote = prose.locator('blockquote');
    await quote.evaluate(el => { el.scrollIntoView({ block: 'center' }); });
    await gesture.start(quote, 340); await page.waitForTimeout(420); await gesture.move(80);
    async function checkLabel() {
      await expect(preview).toBeVisible();
      await expect(preview.locator('svg')).toBeVisible();
      const bounds = await preview.evaluate(panel => {
        const action = panel.querySelector('span')!.getBoundingClientRect(), r = panel.getBoundingClientRect();
        const v = visualViewport!;
        return { top: action.top, bottom: action.bottom, min: Math.max(r.top, v.pageTop - scrollY), max: Math.min(r.bottom, v.pageTop - scrollY + v.height) };
      });
      expect(bounds.top).toBeGreaterThanOrEqual(bounds.min);
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.max);
    }
    await checkLabel();
    await page.evaluate(() => window.scrollBy(0, 490));
    await gesture.move(90); await checkLabel();
    await page.screenshot({ path: info.outputPath('large-block-delete.png'), scale: 'css' });
    await gesture.end();
    await expect(preview).toBeHidden();
    const edge = await quote.evaluate(el => {
      const bottom = visualViewport!.pageTop - scrollY + visualViewport!.height;
      window.scrollBy(0, el.getBoundingClientRect().top - (bottom - 18));
      return bottom - 10;
    });
    await gesture.start(quote, edge); await page.waitForTimeout(420); await gesture.move(80);
    await expect(preview).toHaveText('Eliminar'); await checkLabel();
    await gesture.move(135); await gesture.end();
    await expect(quote).toHaveCount(0);
    await expect(prose.getByText('Se conserva.')).toBeVisible();
    await saved(page);
  } finally { await context.close(); }
});

test('moves blocks by native drag, persists the order and supports menu and keyboard alternatives', async ({ page, browser }, info) => {
  test.setTimeout(120000);
  const acknowledgements: { revision: string; stateVector: string }[] = [];
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const text = payload.toString();
    const start = text.indexOf('{"type":"durable"');
    if (start < 0) return;
    try { acknowledgements.push(JSON.parse(text.slice(start, text.lastIndexOf('}') + 1))); } catch { /* Other provider frames. */ }
  }));
  await register(page.context());
  const document = await createPage(page.context(), '# Inicio\n\nPrimer bloque.\n\nSegundo bloque.\n\n- [ ] Tarea completa\n\n| Tema |\n| --- |\n| Bloques |');
  await page.goto(document.url); await saved(page);
  const observer = await page.context().newPage();
  await observer.goto(document.url); await saved(observer);

  // The reading canvas can place the table below the viewport. Scroll before
  // measuring either endpoint so native mouse coordinates stay on screen.
  await editor(page).locator('table').scrollIntoViewIfNeeded();
  await editor(page).locator('p').filter({ hasText: 'Primer bloque.' }).hover();
  const handle = page.getByRole('button', { name: 'Mover o editar bloque' });
  await expect(handle).toBeVisible();
  const from = await handle.boundingBox();
  const target = await editor(page).locator('table').boundingBox();
  expect(from).toBeTruthy(); expect(target).toBeTruthy();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(from!.x + 30, from!.y + 10, { steps: 5 });
  await page.mouse.move(target!.x + 30, target!.y + target!.height - 2, { steps: 16 });
  await expect(page.locator('.block-drop-line')).toBeVisible();
  await page.mouse.up();
  try { await saved(page); await saved(observer); }
  catch (error) {
    const local = await editor(page).evaluate(element => {
      const current = (element as HTMLElement & { editor: { getJSON: () => unknown; extensionManager: { extensions: { name: string; options: { document?: { toJSON: () => unknown; store: { pendingStructs: unknown; pendingDs: unknown; clients: Map<number, { id: { clock: number }; length: number }[]> } } } }[] } } }).editor;
      const document = current.extensionManager.extensions.find(extension => extension.name === 'collaboration')?.options.document;
      const vector = [...(document?.store.clients ?? [])].map(([client, structs]) => [client, structs.at(-1)!.id.clock + structs.at(-1)!.length]);
      const roots = document?.toJSON() as Record<string, unknown> | undefined;
      const migrations = roots?.['__tiptap_position_migrations:root:default'] as Record<string, unknown> | undefined;
      return { json: current.getJSON(), roots: Object.keys(roots ?? {}), migrations: Object.keys(migrations ?? {}).length, vector, pending: Boolean(document?.store.pendingDs || document?.store.pendingStructs) };
    });
    const remote = await (await page.request.get(`${origin}/api/documents/${document.documentId}`)).json();
    const durable = acknowledgements.slice(-6).map(message => ({ revision: message.revision, vector: [...Y.decodeStateVector(Buffer.from(message.stateVector, 'base64'))] }));
    await info.attach('block-save-debug', { body: JSON.stringify({ local, remote, durable }, null, 2), contentType: 'application/json' });
    throw error;
  }
  await expect.poll(async () => (await editor(page).locator(':scope > p').allTextContents()).filter(Boolean)).toEqual(['Segundo bloque.', 'Primer bloque.']);
  await expect.poll(async () => (await editor(observer).locator(':scope > p').allTextContents()).filter(Boolean)).toEqual(['Segundo bloque.', 'Primer bloque.']);
  await page.reload(); await saved(page);
  const persisted = await (await page.request.get(`${origin}/api/documents/${document.documentId}`)).json() as { markdown: string };
  expect(persisted.markdown.indexOf('Primer bloque.')).toBeGreaterThan(persisted.markdown.indexOf('| Tema'));

  await editor(page).locator('p').filter({ hasText: 'Primer bloque.' }).hover();
  await page.getByRole('button', { name: 'Mover o editar bloque' }).click();
  await page.getByRole('menuitem', { name: /Mover arriba/ }).click();
  await saved(page);
  await editor(page).locator('p').filter({ hasText: 'Segundo bloque.' }).click();
  await page.getByRole('button', { name: 'Mover o editar bloque', exact: true }).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await saved(page);
  await expect(editor(page).locator(':scope > p').first()).toHaveText('Segundo bloque.');
  await page.getByRole('button', { name: 'Deshacer · ⌘Z' }).click();
  await saved(page);
  await expect(editor(page).locator(':scope > h1').first()).toHaveText('Inicio');

  await editor(page).locator('h1').hover();
  await page.getByRole('button', { name: 'Añadir bloque', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Encabezado 2', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.insertText('Nuevo bloque');
  await expect(editor(page).locator('h2')).toHaveText('Nuevo bloque');
  await saved(page);
  await page.screenshot({ path: info.outputPath('blocks-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await editor(page).locator('h2').click();
  await page.getByRole('button', { name: 'Mover o editar bloque' }).click();
  await expect(page.getByRole('menuitem', { name: /Mover abajo/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.screenshot({ path: info.outputPath('blocks-mobile.png'), fullPage: true });

  const readerContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const reader = await register(readerContext);
    const membership = await page.request.post(`${origin}/api/workspaces/${document.workspaceId}/members`, { headers: { Origin: origin }, data: { email: reader.user.email, role: 'reader' } });
    expect(membership.ok()).toBeTruthy();
    await acceptTestInvitation(readerContext.request, reader.user.email);
    const readerPage = await readerContext.newPage(); await readerPage.goto(document.url);
    await expect(readerPage.getByLabel('Contenido del documento, solo lectura')).toBeVisible();
    await expect(readerPage.getByRole('button', { name: 'Mover o editar bloque' })).toHaveCount(0);
    await expect(readerPage.getByRole('button', { name: 'Insertar imagen' })).toHaveCount(0);
    const denied = await readerContext.request.post(`${origin}/api/documents/${document.documentId}/images`, { headers: { Origin: origin }, multipart: { file: { name: 'image.png', mimeType: 'image/png', buffer: png } } });
    expect(denied.status()).toBe(403);
  } finally { await readerContext.close(); await observer.close(); }
});

test('inserts uploaded image responses as movable blocks and keeps failed uploads out of the document', async ({ page }) => {
  await register(page.context());
  const document = await createPage(page.context(), 'Antes de la imagen.\n\nDespués de la imagen.');
  const src = `/api/documents/${document.documentId}/images/${randomUUID()}.png`;
  // These are UI transport tests. The authenticated route/storage boundary has
  // separate tests; no storage fallback is installed in the application.
  await page.route(`**${src}`, route => route.fulfill({ status: 200, contentType: 'image/png', body: png }));
  await page.route(`**/api/documents/${document.documentId}/images`, route => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ src }) }));
  await page.goto(document.url); await saved(page);
  await editor(page).locator('p').first().hover();
  await page.getByRole('button', { name: 'Añadir bloque', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Imagen', exact: true }).click();
  await page.locator('#block-image-file').setInputFiles({ name: 'diagrama.png', mimeType: 'image/png', buffer: png });
  await page.getByLabel('Descripción de la imagen').fill('Diagrama compartido');
  await page.getByRole('button', { name: 'Insertar imagen', exact: true }).last().click();
  await expect(editor(page).getByRole('img', { name: 'Diagrama compartido' })).toBeVisible();
  await saved(page);
  await editor(page).getByRole('img').hover();
  const handle = await page.getByRole('button', { name: 'Mover o editar bloque' }).boundingBox();
  const target = await editor(page).locator('p').filter({ hasText: 'Después de la imagen.' }).boundingBox();
  expect(handle).toBeTruthy(); expect(target).toBeTruthy();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle!.x + 30, handle!.y + 10, { steps: 5 });
  await page.mouse.move(target!.x + 30, target!.y + target!.height - 2, { steps: 12 });
  await expect(page.locator('.block-drop-line')).toBeVisible();
  await page.mouse.up();
  await saved(page);
  await expect.poll(() => editor(page).evaluate(container => {
    // Resizable images have a node-view wrapper; compare document blocks.
    let block: Element | null = container.querySelector('img');
    while (block && block.parentElement !== container) block = block.parentElement;
    return block?.previousElementSibling?.textContent;
  })).toBe('Después de la imagen.');
  const content = await (await page.request.get(`${origin}/api/documents/${document.documentId}`)).json() as { markdown: string };
  expect(content.markdown).toContain(`![Diagrama compartido](${src})`);
  expect(content.markdown.indexOf('![Diagrama compartido]')).toBeGreaterThan(content.markdown.indexOf('Después de la imagen.'));
  await page.reload(); await saved(page);
  await expect(editor(page).getByRole('img')).toHaveAttribute('src', src);

  await page.unroute(`**/api/documents/${document.documentId}/images`);
  await page.route(`**/api/documents/${document.documentId}/images`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Almacenamiento temporalmente no disponible.' } }) }));
  await editor(page).locator('p').first().click();
  await page.getByRole('button', { name: 'Insertar imagen' }).click();
  await page.locator('#block-image-file').setInputFiles({ name: 'otra.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: 'Insertar imagen', exact: true }).last().click();
  await expect(page.getByRole('alert')).toContainText('Almacenamiento temporalmente no disponible');
  await expect(editor(page).locator('img')).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(editor(page).getByRole('img')).toHaveCount(1);
});
