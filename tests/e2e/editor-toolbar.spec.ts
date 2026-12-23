import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const url = (path: string) => new URL(path, origin).toString();
const sample = 'Un párrafo para editar.\n\nOtro párrafo para leer.\n\n| A | B |\n| --- | --- |\n| Uno | Dos |';
async function fixture(page: Page, markdown = sample) {
  const suffix = randomUUID();
  await registerTestAccount(page.request, { name: 'Editor toolbar', email: `toolbar-${suffix}@example.test`, password: `Toolbar-${suffix}!` });
  const response = await page.request.get(url('/api/workspaces'));
  expect(response.ok()).toBeTruthy();
  const [workspace] = await response.json() as { id: string }[];
  const created = await page.request.post(url('/api/documents'), { headers: { Origin: origin }, data: {
    workspaceId: workspace.id, title: 'Lectura y edición',
    markdown,
  } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const document = await created.json() as { id: string };
  await page.goto(url(`/app?workspace=${workspace.id}&document=${document.id}`));
  await expect(page.locator('.save-status')).toHaveText(/Guardado|Saved/);
  return document.id;
}

async function expectCollapsedTools(page: Page) {
  await expect.poll(() => page.locator('.editor-toolbar, .table-toolbar').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height))).toEqual([0, 0]);
}

test('mobile Markdown tables grow with their rows and limit the height of long cell contents', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const description = 'Una instancia de colaboración mantiene las conexiones WebSocket abiertas. PostgreSQL conserva los documentos y Redis coordina las revocaciones de permisos.';
  await fixture(page, [
    '| Servicio | Costo mensual | Descripción |',
    '| --- | --- | --- |',
    '| Servicio inicial | USD 0 | Una línea. |',
    ...Array.from({ length: 8 }, (_, index) => `| Servicio ${index + 1} | USD 20 | ${description.repeat(4)} |`),
  ].join('\n'));
  const table = page.locator('.amate-prose .tableWrapper');
  const mobile = await table.evaluate(element => {
    const rows = element.querySelectorAll('tr');
    const shortCell = rows[1]!.querySelector('td:last-child > p')!;
    const longRow = rows[2]!;
    const longCell = longRow.querySelector('td:last-child > p')!;
    element.scrollLeft = element.scrollWidth;
    element.scrollTop = element.scrollHeight;
    longCell.scrollTop = longCell.scrollHeight;
    return {
      serviceWidth: longRow.cells[0]!.getBoundingClientRect().width,
      descriptionWidth: longRow.cells[2]!.getBoundingClientRect().width,
      clientWidth: element.clientWidth,
      height: element.clientHeight,
      shortCellHeight: shortCell.clientHeight,
      longCellHeight: longCell.clientHeight,
      longCellLineHeight: parseFloat(getComputedStyle(longCell).lineHeight),
      longCellScrollTop: longCell.scrollTop,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
      pageFits: document.documentElement.scrollWidth === window.innerWidth,
    };
  });
  expect(mobile.descriptionWidth).toBeGreaterThan(mobile.serviceWidth);
  expect(mobile.descriptionWidth).toBeGreaterThan(250);
  expect(mobile.descriptionWidth).toBeLessThan(mobile.clientWidth);
  expect(mobile.height).toBeGreaterThan(844);
  expect(mobile.longCellHeight).toBeGreaterThan(mobile.shortCellHeight);
  expect(mobile.longCellHeight).toBeCloseTo(7 * mobile.longCellLineHeight, 0);
  expect(mobile.longCellScrollTop).toBeGreaterThan(0);
  expect(mobile.scrollLeft).toBeGreaterThan(0);
  expect(mobile.scrollTop).toBe(0);
  expect(mobile.pageFits).toBe(true);

  const lastRow = table.getByRole('row').last();
  await lastRow.scrollIntoViewIfNeeded();
  await expect(lastRow).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(table.locator('td:last-child > p').last()).toHaveCSS('max-height', 'none');
});

test('formatting appears on editor focus, preserves the caret and stays usable through controls and dialogs', async ({ page }) => {
  await fixture(page);
  const toolbar = page.locator('.editor-toolbar');
  const tableToolbar = page.locator('.table-toolbar');
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  const first = editor.locator('p').first();
  const originalEditor = (await editor.elementHandle())!;
  await expect(toolbar).not.toBeVisible();
  await expectCollapsedTools(page);
  await expect(toolbar).toHaveAttribute('inert', '');
  await expect(page.getByRole('toolbar', { name: 'Formato del documento' })).toHaveCount(0);
  const originalTop = (await first.boundingBox())!.y;
  await first.click();
  await expect(toolbar).toBeVisible();
  expect((await first.boundingBox())!.y).toBeGreaterThan(originalTop);
  // Home/End move the viewport in Safari on macOS. Select the paragraph
  // explicitly so this checks formatting and focus across browser engines.
  await first.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await toolbar.getByRole('button', { name: 'Negrita · ⌘B', exact: true }).click();
  await expect(first.locator('strong')).toHaveText('Un párrafo para editar.');
  await expect(toolbar).toBeVisible();
  expect(await originalEditor.evaluate(element => element.isConnected)).toBe(true);

  await toolbar.getByRole('button', { name: 'Enlace', exact: true }).click();
  const linkDialog = page.getByRole('dialog', { name: 'Añadir enlace', exact: true });
  await expect(linkDialog).toBeVisible();
  await expect(toolbar).toBeVisible();
  await linkDialog.getByLabel('Dirección', { exact: true }).fill('https://example.com');
  await linkDialog.getByRole('button', { name: 'Guardar enlace', exact: true }).click();
  await expect(linkDialog).not.toBeVisible();
  await expect(first.locator('a')).toHaveAttribute('href', 'https://example.com');
  await expect(toolbar).toBeVisible();

  await editor.locator('td').first().click();
  await expect(tableToolbar).toBeVisible();
  await tableToolbar.getByRole('button', { name: '+ Fila', exact: true }).click();
  await expect(editor.locator('tr')).toHaveCount(3);
  await expect(tableToolbar).toBeVisible();
  await page.locator('.workspace-header').click();
  await expect(toolbar).not.toBeVisible();
  await expect(tableToolbar).not.toBeVisible();
  await expectCollapsedTools(page);
  await expect(toolbar).toHaveAttribute('aria-hidden', 'true');

  // Keyboard users enter editing by tabbing into the actual document.
  const title = page.getByLabel('Título de la página', { exact: true });
  await title.focus();
  await title.press('Tab');
  const editTime = page.locator('.document-edit-time');
  await expect(editTime).toBeFocused();
  await editTime.press('Tab');
  await expect(editor).toBeFocused();
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Negrita · ⌘B', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(editTime).toBeFocused();
  await editTime.press('Shift+Tab');
  await expect(title).toBeFocused();
  await expect(toolbar).not.toBeVisible();
  await page.reload();
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  await expect(toolbar).not.toBeVisible();
  await expect(editor.locator('p').first().locator('strong')).toHaveText('Un párrafo para editar.');
});

test('touch editing and formula dialogs keep the English toolbar active until reading resumes', async ({ browser }, info) => {
  const context = await browser.newContext({ locale: 'en-US', colorScheme: 'dark', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await fixture(page);
    const toolbar = page.locator('.editor-toolbar');
    await expect(toolbar).not.toBeVisible();
    await expectCollapsedTools(page);
    await page.screenshot({ path: info.outputPath('reading-mobile.png'), animations: 'disabled' });
    await page.getByLabel('Document content', { exact: true }).locator('p').first().tap();
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole('button', { name: 'Insert formula', exact: true }).tap();
    const formula = page.getByRole('dialog', { name: 'Insert formula', exact: true });
    await expect(formula).toBeVisible();
    await expect(toolbar).toBeVisible();
    await formula.getByLabel('LaTeX formula', { exact: true }).fill('E = mc^2');
    await formula.getByRole('button', { name: 'Insert formula', exact: true }).tap();
    await expect(formula).not.toBeVisible();
    await expect(toolbar).toBeVisible();
    await expect(page.locator('[data-type="inline-math"]')).toBeVisible();
    await page.locator('.workspace-header').tap();
    await expect(toolbar).not.toBeVisible();
    await expectCollapsedTools(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await context.close(); }
});

test('expands collapsed tools after the pointer selection and keeps the clicked text and table cell', async ({ page }) => {
  await fixture(page);
  const toolbar = page.locator('.editor-toolbar');
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  const first = editor.locator('p').first();
  // Raw mouse events bypass Playwright's actionability checks for the opening dialog.
  await expect(page.locator('dialog.am-loading')).not.toBeVisible();
  await expectCollapsedTools(page);

  const point = await first.evaluate(element => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 3);
    range.setEnd(element.firstChild!, 4);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  });
  const readingTop = (await first.boundingBox())!.y;
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expectCollapsedTools(page);
  expect((await first.boundingBox())!.y).toBe(readingTop);
  await page.mouse.up();
  await expect(toolbar).toBeVisible();
  await page.keyboard.insertText('nuevo ');
  await expect(first).toHaveText('Un nuevo párrafo para editar.');

  await page.locator('.workspace-header').click();
  await expectCollapsedTools(page);
  const wordPoint = await first.evaluate(element => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 6);
    range.setEnd(element.firstChild!, 7);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.dblclick(wordPoint.x, wordPoint.y, { delay: 100 });
  await expect(toolbar).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('nuevo');

  await page.locator('.workspace-header').click();
  await expectCollapsedTools(page);
  const cell = editor.locator('td').nth(1);
  await cell.click();
  await expect(page.locator('.table-toolbar')).toBeVisible();
  await page.keyboard.insertText('!');
  await expect(cell).toHaveText('Dos!');
});

test('keeps the tapped mobile caret centered as the keyboard opens and releases the viewport to the reader', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 760 }, locale: 'es-ES' });
  try {
    const page = await context.newPage();
    const filler = Array.from({ length: 20 }, (_, i) => 'Párrafo ' + i + '.').join('\n\n');
    await fixture(page, [filler, 'Aquí quiero escribir.', filler].join('\n\n'));
    const target = page.getByText('Aquí quiero escribir.', { exact: true });
    await target.tap({ trial: true });
    const point = await target.evaluate(element => {
      element.scrollIntoView({ block: 'center' });
      window.scrollBy(0, -140);
      const range = document.createRange();
      range.setStart(element.firstChild!, 4); range.setEnd(element.firstChild!, 5);
      const r = range.getBoundingClientRect();
      return { x: r.left + 1, y: (r.top + r.bottom) / 2 };
    });
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.locator('.document-editor-editing')).toBeVisible();
    const position = () => target.evaluate(el => {
      const s = getSelection()!, v = visualViewport!;
      const r = s.getRangeAt(0).getBoundingClientRect();
      return { same: el.contains(s.focusNode), offset: s.focusOffset, delta: Math.abs((r.bottom + r.top) / 2 - (v.pageTop - scrollY) - v.height / 2) };
    });
    await expect.poll(async () => (await position()).delta).toBeLessThan(4);
    const placed = await position();
    expect(placed.same).toBe(true);
    // With the iOS keyboard up, pageTop can equal scrollY while offsetTop is positive.
    await page.evaluate(() => {
      Object.defineProperty(VisualViewport.prototype, 'offsetTop', { configurable: true, get: () => 106 });
    });
    await page.setViewportSize({ width: 390, height: 410 });
    await expect.poll(async () => (await position()).delta).toBeLessThan(4);
    expect((await position()).offset).toBe(placed.offset);
    await page.keyboard.insertText('X');
    const text = 'Aquí quiero escribir.';
    await expect(page.getByText(text.slice(0, placed.offset) + 'X' + text.slice(placed.offset), { exact: true })).toBeVisible();
    const top = await page.evaluate(() => { window.scrollBy(0, 100); return window.scrollY; });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top);
  } finally { await context.close(); }
});
