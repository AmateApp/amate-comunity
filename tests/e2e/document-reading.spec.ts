import { chooseSelect } from '../support/select-choice';
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const headers = { Origin: origin };
const identity = () => ({ name: 'Lectura', email: `lectura-${randomUUID()}@example.test`, password: `Local-${randomUUID()}` });

async function create(request: APIRequestContext, path: string, data: object): Promise<{ id: string }> {
  const response = await request.post(origin + path, { headers, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function expectLabelAboveTitle(page: Page) {
  const header = page.locator('.document-title-row');
  await expect.poll(async () => {
    const icon = await header.locator('.page-icon').boundingBox();
    const title = await header.locator('.document-title').boundingBox();
    return Boolean(icon && title && Math.abs(icon.x - title.x) < 1 && icon.y + icon.height <= title.y);
  }).toBe(true);
}

test('navigation labels persist on pages and folders and the switcher uses the selected workspace', async ({ page }) => {
  await registerTestAccount(page.request, identity());
  const space = await create(page.request, '/api/workspaces', { name: 'Azul API' });
  await create(page.request, '/api/workspaces', { name: 'Manual de taller' });
  const folder = await create(page.request, '/api/documents', { workspaceId: space.id, kind: 'folder', title: 'Referencia' });
  const doc = await create(page.request, '/api/documents', { workspaceId: space.id, parentId: folder.id, title: 'Crear orden' });
  await page.goto(`${origin}/app?workspace=${space.id}&document=${folder.id}`);
  const tree = page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
  await expect(page.locator('.folder-view .document-title')).toBeVisible();
  await expect(page.locator('.page-icon')).toHaveCount(0);
  const edit = async (title: string) => {
    await tree.getByRole('button', { name: `Opciones de ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Etiqueta de navegación' }).click();
    return page.getByRole('dialog', { name: 'Etiqueta de navegación' });
  };
  for (const [node, title, label] of [[folder, 'Referencia', '👩🏽‍🔧'], [doc, 'Crear orden', 'POST 🧩']] as const) {
    const dialog = await edit(title);
    const text = dialog.getByLabel('Texto o emoji');
    if (node === doc) {
      await text.fill('POST X');
      await text.evaluate(input => (input as HTMLInputElement).setSelectionRange(5, 6));
    }
    await dialog.getByRole('button', { name: 'Elegir emoji' }).click();
    const search = dialog.getByRole('searchbox', { name: 'Buscar emojis' });
    if (node === folder) {
      await chooseSelect(page, dialog.getByRole('combobox', { name: 'Tono de piel' }), /🏽/);
      await search.fill('profesional de la mecánica mujer');
      await dialog.getByRole('gridcell', { name: 'profesional de la mecánica mujer', exact: true }).click();
      await dialog.getByRole('button', { name: 'Usar color #20211f' }).click();
    } else {
      await search.fill('pieza de puzle');
      await dialog.getByRole('gridcell', { name: 'pieza de puzle', exact: true }).click();
      await dialog.getByLabel('Color personalizado').fill('#abcde1');
    }
    await expect(text).toHaveValue(label);
    await dialog.getByRole('button', { name: 'Guardar etiqueta' }).click();
    await expect(dialog).toBeHidden();
    await expect(tree.locator('.navigation-badge')).toHaveCount(0);
  }
  await page.reload();
  await expect(page.locator('.page-icon > .navigation-badge')).toHaveText('👩🏽‍🔧');
  await expect(page.locator('.page-icon svg')).toHaveCount(0);
  const folderLabel = page.getByRole('button', { name: 'Editar etiqueta 👩🏽‍🔧' });
  await folderLabel.click();
  await expect(page.getByRole('dialog', { name: 'Etiqueta de navegación' }).getByLabel('Texto o emoji')).toHaveValue('👩🏽‍🔧');
  await page.keyboard.press('Escape');
  await expect(folderLabel).toBeFocused();
  await page.goto(`${origin}/app?workspace=${space.id}&document=${doc.id}`);
  await expect(page.locator('.page-icon > .navigation-badge')).toHaveText('POST 🧩');
  await expect(page.locator('.page-icon > .navigation-badge')).toHaveCSS('background-color', 'rgb(171, 205, 225)');
  const patch = (expectedRevision: number, navigationLabel: unknown) => page.request.patch(`${origin}/api/documents/${doc.id}`, { headers, data: { expectedRevision, operationId: randomUUID(), navigationLabel } });
  expect((await patch(0, null)).status()).toBe(409);
  expect((await patch(1, { text: 'a'.repeat(13), color: '#ffffff' })).status()).toBe(400);
  expect((await patch(1, { text: 'GET', color: 'red' })).status()).toBe(400);
  await expect(page.getByRole('dialog', { name: 'a·mate', exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Editar etiqueta POST 🧩' }).press('Enter');
  const documentLabel = page.getByRole('dialog', { name: 'Etiqueta de navegación' });
  await expect(documentLabel.getByLabel('Texto o emoji')).toHaveValue('POST 🧩');
  await documentLabel.getByRole('button', { name: 'Quitar etiqueta' }).click();
  await expect(tree.locator(`[data-document-id="${doc.id}"] .navigation-badge`)).toHaveCount(0);
  await expect(page.locator('.page-icon')).toHaveCount(0);
  await page.getByRole('button', { name: 'Opciones del documento' }).click();
  await page.getByRole('menuitem', { name: 'Organizar' }).click();
  await page.getByRole('menuitem', { name: 'Etiqueta de navegación' }).click();
  const fromIcon = page.getByRole('dialog', { name: 'Etiqueta de navegación' });
  await fromIcon.getByLabel('Texto o emoji').fill('API');
  await fromIcon.getByRole('button', { name: 'Guardar etiqueta' }).click();
  await expect(page.locator('.page-icon > .navigation-badge')).toHaveText('API');
  await expectLabelAboveTitle(page);
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 780 });
  await expectLabelAboveTitle(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize(desktop);
  const switcher = page.locator('.workspace-switcher');
  const menu = page.locator('.workspace-dropdown');
  await switcher.getByRole('button', { name: 'Cambiar de espacio' }).click();
  await expect(switcher).toHaveCSS('border-width', '0px');
  await expect(menu).toHaveCSS('background-color', 'rgb(8, 33, 64)');
  await menu.getByRole('menuitem', { name: 'Manual de taller' }).click();
  await expect(switcher).toContainText('Manual de taller');
  await switcher.getByRole('button', { name: 'Cambiar de espacio' }).click();
  await expect(menu).toHaveCSS('background-color', 'rgb(246, 230, 218)');
  await expect(switcher).toHaveCSS('border-width', '0px');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Abrir configuración' }).click();
  await expect(page.locator('style[data-workspace-branding]')).toHaveCount(0);
});

test('clicking a Markdown link opens it from reading and editing', async ({ page }) => {
  await registerTestAccount(page.request, identity());
  const space = await create(page.request, '/api/workspaces', { name: 'Enlaces Markdown' });
  const doc = await create(page.request, '/api/documents', {
    workspaceId: space.id, title: 'Guía', markdown: 'Consulta la documentación.\n\n[**Abrir guía**](/api/health#guia)',
  });
  await page.goto(`${origin}/app?workspace=${space.id}&document=${doc.id}`);
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  const link = editor.getByRole('link', { name: 'Abrir guía' });
  const surface = page.locator('.document-editor');
  const openLink = async () => {
    const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 5000 }), link.click()]);
    await expect(popup).toHaveURL(`${origin}/api/health#guia`);
    await popup.close();
  };

  await expect(surface).not.toHaveClass(/document-editor-editing/);
  await openLink();
  await expect(editor).not.toBeFocused();
  await expect(surface).not.toHaveClass(/document-editor-editing/);

  await editor.getByText('Consulta la documentación.').click();
  await expect(surface).toHaveClass(/document-editor-editing/);
  await openLink();
});

test('live and public readers navigate headings and copy only visible page content', async ({ page, browser }) => {
  await registerTestAccount(page.request, identity());
  const space = await create(page.request, '/api/workspaces', { name: 'Documentación' });
  const code = 'GET /orders\n  Accept: application/json';
  const body = Array.from({ length: 15 }, (_, i) => `Paso ${i + 1}. Consulta el estado antes de continuar.`).join('\n\n');
  const markdown = ['## Solicitud', '```http\n' + code + '\n```', body, '### Ejemplo', 'Primer ejemplo.', '## Respuesta', body, '### Ejemplo', 'Último ejemplo.', '1. Preparar las piezas\n2. [Revisar la guía](https://example.org/guia)', '```amate\nsolo-agentes-opaque\n```'].join('\n\n');
  const doc = await create(page.request, '/api/documents', { workspaceId: space.id, title: 'Guía de órdenes', markdown, navigationLabel: { text: 'GET', color: '#cde4ff' } });
  const hidden = await create(page.request, '/api/documents', { workspaceId: space.id, title: 'Solo para el equipo' });
  const published = await page.request.patch(`${origin}/api/documents/${doc.id}/publication`, { headers, data: { mode: 'public' } });
  expect(published.ok()).toBe(true);
  const guest = await browser.newContext({ locale: 'es-MX' });
  try {
    const publicPage = await guest.newPage();
    await page.goto(`${origin}/app?workspace=${space.id}&document=${doc.id}`);
    await page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' }).getByRole('button', { name: 'Opciones de Guía de órdenes' }).click();
    await page.getByRole('menuitem', { name: 'Etiqueta de navegación' }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Usar color #20211f' })).toBeVisible();
    await page.keyboard.press('Escape');
    await publicPage.goto(`${origin}/help/${space.id}/docs/${doc.id}`);
    await expect(publicPage.getByRole('navigation', { name: 'Páginas públicas' })).toContainText('GET');
    await expect(publicPage.locator('.help-document-label > .navigation-badge')).toHaveText('GET');
    await expect(publicPage.getByRole('button', { name: 'Editar etiqueta GET' })).toHaveCount(0);
    await expect(publicPage.getByText('Solo para el equipo')).toHaveCount(0);
    expect((await guest.request.get(`${origin}/help/${space.id}/docs/${hidden.id}`)).status()).toBe(404);
    for (const reader of [page, publicPage]) {
      await reader.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await reader.bringToFront();
      const outline = reader.getByRole('navigation', { name: 'En esta página' });
      const minimap = reader.getByRole('slider', { name: 'Posición en el documento' });
      await expect(minimap).toBeVisible();
      await expect(outline).toBeHidden();
      await reader.getByRole('button', { name: 'Mostrar secciones' }).click();
      const headings = ['Solicitud', 'Ejemplo', 'Respuesta', 'Ejemplo'];
      await expect(outline.getByRole('button')).toHaveText(reader === page ? [...headings, 'Tareas', 'Comentarios'] : headings);
      await expect(outline.getByRole('button').first()).toHaveAttribute('aria-current', 'location');
      await expect(minimap).toBeHidden();
      await reader.getByRole('button', { name: 'Ocultar secciones' }).click();
      await expect(outline).toBeHidden();
      await expect(minimap).toBeVisible();
      await reader.getByRole('button', { name: 'Mostrar secciones' }).press('Enter');
      await expect(outline).toBeVisible();
      await expect(minimap).toBeHidden();
      const copyCode = reader.getByRole('button', { name: 'Copiar código' });
      await expect(copyCode).toHaveCount(1);
      await copyCode.click();
      const clipboard = (p: Page) => p.evaluate(() => navigator.clipboard.readText());
      await expect.poll(() => clipboard(reader)).toBe(code);
      await expect(copyCode).toContainText('Copiado');
      await outline.getByRole('button', { name: 'Respuesta' }).click();
      await expect(outline.getByRole('button', { name: 'Respuesta' })).toHaveAttribute('aria-current', 'location');
      await expect.poll(() => reader.evaluate(() => window.scrollY)).toBeGreaterThan(200);
      if (reader === page) {
        const tasks = reader.locator('#document-tasks');
        const comments = reader.locator('#document-comments');
        await expect(tasks).toHaveJSProperty('open', false);
        await expect(comments).toHaveJSProperty('open', true);
        await comments.locator('summary').click();
        await expect(comments).toHaveJSProperty('open', false);
        for (const [label, section] of [['Tareas', tasks], ['Comentarios', comments]] as const) {
          const entry = outline.getByRole('button', { name: label, exact: true });
          await entry.click();
          await expect(entry).toHaveAttribute('aria-current', 'location');
          await expect(section).toHaveJSProperty('open', true);
          await expect(section.locator('summary')).toBeInViewport();
        }
      }
      await reader.getByRole('button', { name: 'Copiar página' }).click();
      const copied = await clipboard(reader);
      expect(copied).toContain('Guía de órdenes');
      expect(copied).toContain(code);
      expect(copied).toContain('Último ejemplo.');
      expect(copied).toContain('1. Preparar las piezas');
      expect(copied).toContain('2. Revisar la guía (https://example.org/guia)');
      expect(copied).not.toMatch(/solo-agentes-opaque|Copiar|Comentarios|En esta página/);
      await reader.setViewportSize({ width: 820, height: 820 });
      await expect(outline).toBeVisible();
      expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820);
      await reader.setViewportSize({ width: 390, height: 844 });
      await expect(outline).toBeHidden();
      await expect(reader.getByRole('slider', { name: 'Posición en el documento' })).toBeVisible();
      expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    const heading = page.locator('[data-reading-content] h2').first();
    await heading.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' HTTP');
    await expect(page.getByRole('navigation', { name: 'En esta página' }).getByRole('button').first()).toHaveText('Solicitud HTTP');
  } finally { await guest.close(); }
});

test('document navigation follows the title on scroll and offers grouped actions on a phone', async ({ page }, info) => {
  await registerTestAccount(page.request, identity());
  const workspace = await create(page.request, '/api/workspaces', { name: 'Amate' });
  const folder = await create(page.request, '/api/documents', { workspaceId: workspace.id, kind: 'folder', title: 'Guía de uso' });
  const title = 'Bienvenida a a·mate';
  const markdown = ['Un espacio para documentar, conectar ideas y trabajar con tu equipo y tus agentes.',
    '## Empieza por una idea', 'Reúne tus notas y documentos en un mismo lugar. Comparte el contexto y construye el siguiente paso.',
    '> El conocimiento que construimos juntos.', ...Array.from({ length: 24 }, (_, i) => 'Nota de lectura ' + (i + 1))].join('\n\n');
  const doc = await create(page.request, '/api/documents', { workspaceId: workspace.id, parentId: folder.id, title, markdown });
  await page.goto(origin + '/app?' + new URLSearchParams({ workspace: workspace.id, document: doc.id }));
  const nav = page.getByRole('navigation', { name: 'Ubicación' });
  const menu = page.getByRole('button', { name: 'Opciones del documento', exact: true });
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('.save-status')).toBeHidden();
  await expect(page.locator('.presence-avatar')).toHaveCount(0);
  await expect(nav).toHaveText('Amate/Guía de uso');
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mostrar secciones' }).click();
  await expect(page.getByRole('navigation', { name: 'En esta página' })
    .getByRole('button', { name: 'Comentarios', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Contraer barra lateral' }).click();
  await page.screenshot({ path: info.outputPath('escritorio.png'), animations: 'disabled' });
  await page.evaluate(() => window.scrollTo(0, 550));
  await expect(nav).toHaveText(title);
  await expect(nav).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(nav).toHaveText('Amate/Guía de uso');
  await page.locator('.document-edit-time').click();
  const details = page.getByRole('dialog', { name: 'Información del documento' });
  await expect(details.locator('time')).toHaveCount(2);
  await expect(details).toContainText('Lectura');
  await expect(details.getByRole('button', { name: 'Historial de versiones' })).toBeVisible();
  await details.getByRole('button', { name: 'Cerrar' }).click();
  await expect(page.locator('.document-edit-time')).toBeFocused();

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(nav.getByRole('link', { name: 'Amate' })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Guía de uso' })).toBeHidden();
  await expect(page.getByRole('link', { name: 'Ir a los comentarios' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Compartir página' })).toHaveText('Compartir');
  await page.screenshot({ path: info.outputPath('movil.png'), animations: 'disabled' });
  await menu.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeInViewport();
  const box = (await sheet.boundingBox())!;
  expect(box.y + box.height).toBeCloseTo(812, 0);
  await sheet.getByRole('button', { name: 'Organizar' }).click();
  await expect(sheet.getByRole('button', { name: 'Renombrar' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Etiqueta de navegación' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Volver' }).click();
  await sheet.getByRole('button', { name: 'Exportar y reutilizar' }).click();
  await expect(sheet.getByRole('button', { name: 'Exportar Markdown' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Volver' }).click();
  await sheet.getByRole('button', { name: 'Comentarios', exact: true }).click();
  await expect(page.locator('#document-comments')).toHaveAttribute('open', '');
  await expect(page.locator('#document-comments > summary')).toBeFocused();
  await expect(nav).toHaveText(title);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
