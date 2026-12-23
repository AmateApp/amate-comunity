import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const headers = { Origin: origin };
const markdown = '# Lectura\n\nPrimera **frase larga** para seleccionar y cruzar estilos de texto en varias líneas de la página.\n\nSegundo párrafo.';
async function setup(page: Page) {
  const { user } = await registerTestAccount(page.request, { name: 'Ana', password: 'Amate-' + randomUUID(), email: randomUUID() + '@example.test' });
  const [space] = await (await page.request.get('/api/workspaces')).json();
  const doc = await (await page.request.post('/api/documents', { headers, data: { workspaceId: space.id, title: 'Subrayados compartidos', markdown } })).json();
  await page.goto('/app?workspace=' + space.id + '&document=' + doc.id);
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  const prose = page.locator('.amate-prose').first();
  const paragraphs = prose.locator(':scope > p');
  const select = async () => {
    await paragraphs.first().click();
    await expect(page.locator('.ink-arrow')).toBeVisible();
    await paragraphs.evaluateAll(([first, second]) => {
      window.getSelection()!.setBaseAndExtent(first.firstChild!, 0, second.firstChild!, 7);
    });
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain('Segundo');
  };
  const url = '/api/documents/' + doc.id + '/highlights';
  const read = async () => (await page.request.get(url)).json();
  return { doc, prose, paragraphs, select, read, url, user };
}

test('ink keeps multi-block selection, changes only annotations, and a chat reference freezes the chosen authors', async ({ page }) => {
  const { doc, paragraphs, select, read } = await setup(page);
  await paragraphs.first().click();
  await page.locator('.ink-marker').click();
  await expect(page.getByText('Selecciona texto para subrayar')).toBeVisible();
  expect((await read()).items).toHaveLength(0);
  await page.keyboard.press('Escape');
  await select();
  const selectedText = await page.evaluate(() => getSelection()?.toString());
  const lineHeight = await paragraphs.first().evaluate(p => p.getBoundingClientRect().height);
  await page.locator('.ink-arrow').click();
  await page.getByText('Color personalizado…').click();
  const hex = page.getByLabel('HEX');
  await hex.clear();
  await expect(hex).toBeVisible();
  await hex.fill('#XYZ');
  const apply = page.locator('.ink-custom button');
  await expect(apply).toBeDisabled();
  await hex.fill('#6158E4');
  await apply.click();
  await expect(page.locator('.amate-prose .amate-ink').first()).toBeVisible();
  const saved = await read();
  expect(saved).toMatchObject({ contentRevision: doc.revision, annotationsRevision: 1, items: [{ color: '#6158E4', segments: [
    { text: 'Primera frase larga para seleccionar y cruzar estilos de texto en varias líneas de la página.' }, { text: 'Segundo' },
  ] }] });
  expect(await paragraphs.first().evaluate(p => p.getBoundingClientRect().height)).toBe(lineHeight);
  const selection = () => page.evaluate(() => getSelection()?.toString());
  await expect.poll(selection).toBe(selectedText);
  expect(await page.locator('.amate-prose .amate-ink').first().evaluate(el =>
    getComputedStyle(el, '::selection').backgroundColor !== getComputedStyle(el.closest('p')!, '::selection').backgroundColor)).toBe(true);
  await page.locator('.ink-arrow').click();
  await page.getByRole('button', { name: 'Rosa', exact: true }).click();
  await expect.poll(async () => (await read()).items[0].color).toBe('#E7ACC2');
  await expect.poll(selection).toBe(selectedText);
  const updated = await read();
  expect(updated.items).toHaveLength(1);
  expect(updated.annotationsRevision).toBe(2);
  expect(updated.items[0]).toMatchObject({ highlightId: saved.items[0].highlightId, annotationRevision: 2, color: '#E7ACC2' });
  const marker = page.locator('.ink-marker');
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await marker.click();
  await expect(page.locator('.amate-prose .amate-ink')).toHaveCount(0);
  expect((await read()).items).toHaveLength(0);
  await expect.poll(selection).toBe(selectedText);
  await marker.click();
  await expect(page.locator('.amate-prose .amate-ink').first()).toBeVisible();
  expect((await read()).items).toMatchObject([{ color: '#E7ACC2' }]);
  await page.locator('.ink-filter').click();
  await page.locator('.ink-presets').getByText('Ocultar').click();
  await expect(page.locator('.amate-prose .amate-ink')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('.ink-filter')).toHaveAccessibleName(/Ocultos/);
  await page.locator('.ink-filter').click();
  await page.locator('.ink-presets').getByText('Solo míos').click();
  await page.keyboard.press('Escape');
  await page.locator('.scriba-trigger').click();
  await page.locator('.scriba-add').click();
  await page.getByRole('option', { name: 'Subrayados visibles' }).click();
  await expect(page.locator('.ink-chip')).toContainText('Ana');
  await page.locator('.ink-filter').click();
  await page.locator('.ink-presets').getByText('Ocultar').click();
  await expect(page.locator('.ink-chip')).toContainText('Ana');
  await page.locator('.ink-presets').getByText('Todos').click();
  await page.keyboard.press('Escape');
  await page.getByLabel('Quitar referencia a subrayados').click();
  await expect(page.locator('.ink-chip')).toHaveCount(0);
  await page.locator('.scriba-heading').getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.locator('.amate-ink').first().click();
  await expect(page.locator('.ink-marker')).toBeVisible();
  await page.keyboard.press('F2');
  await expect(page.locator('.ink-info')).toContainText('Ana');
  await page.locator('.ink-arrow').click();
  await page.getByText('Quitar mi subrayado').click();
  await expect(page.locator('.amate-ink')).toHaveCount(0);
  expect((await read()).items).toHaveLength(0);
});

test('switching pages does not retarget the reference or change a reviewed author selection', async ({ page }) => {
  const { doc } = await setup(page);
  const second = await page.request.post('/api/documents', { headers, data: {
    workspaceId: doc.workspaceId, title: 'Otra página de prueba', markdown: 'Contenido distinto.',
  } });
  expect(second.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  await page.locator('.scriba-trigger').click();
  await page.locator('.scriba-add').click();
  await page.getByRole('option', { name: 'Subrayados visibles' }).click();
  const chip = page.locator('.ink-chip');
  await chip.getByText(/Subrayados/).click();
  await page.locator('.ink-presets').getByText('Ocultar').click();
  await expect(chip).toContainText('Ocultos');
  await page.locator('.ink-presets').getByText('Solo míos').click();
  await page.keyboard.press('Escape');
  await page.locator('.tree-title').filter({ hasText: 'Otra página de prueba' }).first().click();
  await expect(page.locator('.amate-prose')).toContainText('Contenido distinto.');
  await expect(chip).toContainText('Ana · Subrayados compartidos');
  await expect(page.locator('.ink-filter')).toHaveAccessibleName('Subrayados · Míos');
  await expect(page.locator('.ink-filter')).toHaveText('');
});

test('remote edits while picking a color cause a conflict, never a stale range', async ({ page, context }) => {
  const { paragraphs, select, read } = await setup(page);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.locator('.save-status')).toHaveText('Guardado');
  await select();
  await page.locator('.ink-arrow').click();
  await other.locator('.amate-prose > p').first().click();
  await other.keyboard.type('remoto');
  await expect(paragraphs.first()).toContainText('remoto');
  await page.locator('.ink-colors button').nth(2).click();
  await expect(page.locator('.ink-palette')).toContainText('El texto cambió');
  expect((await read()).items).toHaveLength(0);
});

test('touch and dark mode keep multi-line ink readable without changing line breaks', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.WEB_URL, locale: 'es-MX', hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    const { doc, paragraphs, url } = await setup(page);
    const before = await paragraphs.first().boundingBox();
    const response = await page.request.post(url, { headers, data: {
      action: 'create', selector: { exact: 'para seleccionar y cruzar estilos de texto en varias líneas de la página.' },
      color: '#FFFFFF', operationId: randomUUID(), expectedContentRevision: doc.revision,
    } });
    expect(response.ok(), await response.text()).toBe(true);
    const ink = page.locator('.amate-ink').first();
    await expect(ink).toBeVisible();
    expect(await ink.evaluate(el => el.getClientRects().length)).toBeGreaterThan(1);
    expect((await paragraphs.first().boundingBox())?.height).toEqual(before?.height);
    const background = await ink.evaluate(el => getComputedStyle(el).backgroundImage);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => ink.evaluate(el => getComputedStyle(el).backgroundImage)).not.toBe(background);
    await ink.tap();
    await expect(page.locator('.ink-info')).toContainText('Ana');
    await expect(page.locator('.ink-marker')).toBeVisible();
  } finally { await context.close(); }
});

test('the local adapter gets the captured evidence and writes as the named companion', async ({ page }) => {
  const { user, doc, read, url } = await setup(page);
  const chat = '/api/workspaces/' + doc.workspaceId + '/scriba';
  expect((await page.request.patch(chat + '?personal', { headers, data: { revision: 0, mode: 'ollama', model: 'amate:highlights' } })).ok()).toBe(true);
  await page.request.patch('/api/companion', { headers, data: { name: 'Aura' } });
  expect((await page.request.post(url, { headers, data: { action: 'create', selector: { exact: 'Primera frase larga' },
    expectedContentRevision: doc.revision, operationId: randomUUID(), color: '#E7B08F' } })).ok()).toBe(true);
  const requests: { messages: { content: string }[]; tools: { function: { name: string } }[] }[] = [];
  await page.route('http://127.0.0.1:11434/**', async route => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
    requests.push(route.request().postDataJSON());
    const message = requests.length === 1 ? { role: 'assistant', tool_calls: [{ id: randomUUID(), type: 'function', function: {
      name: 'create_highlight', arguments: JSON.stringify({ documentId: doc.id, selector: { exact: 'Segundo párrafo' },
        expectedContentRevision: doc.revision, color: '#C9B8E8' }),
    } }] } : { role: 'assistant', content: 'He subrayado el segundo párrafo.' };
    await route.fulfill({ headers: cors, json: { choices: [{ index: 0, message, finish_reason: requests.length === 1 ? 'tool_calls' : 'stop' }] } });
  });
  await page.reload();
  await expect(page.locator('.amate-prose .amate-ink')).toHaveCount(2);
  await page.locator('.scriba-trigger').click();
  await page.locator('.scriba-add').click();
  await page.getByRole('option', { name: 'Subrayados visibles' }).click();
  await page.locator('.ink-filter').click();
  await page.locator('.ink-presets').getByText('Todos').click();
  await page.keyboard.press('Escape');
  const sent = page.waitForRequest(r => r.url().endsWith('/scriba') && r.method() === 'POST');
  await page.locator('.scriba-compose textarea').fill('Subraya el segundo párrafo según mis marcas.');
  await page.getByRole('button', { name: 'Enviar mensaje', exact: true }).click();
  const input = (await sent).postDataJSON();
  expect(input.highlights).toEqual({ documentId: doc.id, authorKeys: ['user:' + user.id] });
  expect(input.attachmentIds).toEqual([]);
  await expect(page.locator('.scriba-reply').last()).toContainText('He subrayado');
  await expect(page.getByRole('link', { name: /Subrayado creado/ })).toBeVisible();
  expect(requests[0].tools.map(tool => tool.function.name)).toEqual(expect.arrayContaining([
    'list_document_highlights', 'create_highlight', 'update_highlight', 'delete_highlight', 'load_workspace_tools',
  ]));
  expect(requests[0].messages.some(m => m.content.includes('"text":"Primera frase larga","weight":2'))).toBe(true);
  await expect(page.locator('.amate-ink').last()).toHaveText('Segundo párrafo');
  expect((await read()).items[1].author).toMatchObject({ key: 'companion:' + user.id, source: 'companion', name: 'Aura', kind: 'agent' });
  await page.request.patch('/api/companion', { headers, data: { name: 'Sol' } });
  expect((await read()).items[1].author).toMatchObject({ key: 'companion:' + user.id, name: 'Sol' });
});

test('overlaps are inspectable without stealing clicks, and removing one leaves the others intact', async ({ page }) => {
  const { doc, url, read } = await setup(page);
  for (const [i, color] of ['#F4DF7A', '#E7B08F', '#9FCBE3', '#C9B8E8'].entries()) {
    const response = await page.request.post(url, { headers, data: {
      action: 'create', operationId: randomUUID(), color, expectedContentRevision: doc.revision,
      selector: { exact: ['Primera frase larga', 'frase larga para seleccionar', 'frase larga para', 'frase larga'][i] },
    } });
    expect(response.ok(), await response.text()).toBeTruthy();
  }
  const common = page.locator('[data-ink-count="4"]').first();
  await expect(common).toHaveText('frase larga');
  await common.click();
  await expect(page.locator('.ink-marker')).toBeVisible();
  await page.keyboard.press('F2');
  const dialog = page.getByRole('dialog', { name: 'Autores del subrayado' });
  await expect(dialog.locator('strong')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await common.hover();
  await page.getByRole('button', { name: /Revisar coincidencias/ }).click();
  await expect(dialog.locator('strong')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await common.click();
  await page.locator('.ink-arrow').click();
  await expect(page.locator('.ink-remove')).toHaveCount(4);
  await page.locator('.ink-remove').first().click();
  await expect(common).toHaveCount(0);
  expect((await read()).items).toHaveLength(3);
});

test('one toggle clears old copies with and without the final period, including after reopening', async ({ page }) => {
  const { doc, url, read, paragraphs } = await setup(page);
  for (const exact of ['Segundo párrafo.', 'Segundo párrafo']) {
    const response = await page.request.post(url, { headers, data: {
      action: 'create', operationId: randomUUID(), color: '#9FCBE3', expectedContentRevision: doc.revision, selector: { exact },
    } });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  const shared = paragraphs.last().locator('[data-ink]').first();
  await expect(shared).toHaveText('Segundo párrafo');
  await shared.click();
  await shared.evaluate(el => window.getSelection()!.selectAllChildren(el));
  const marker = page.locator('.ink-marker');
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.ink-arrow').click();
  await expect(page.locator('.ink-remove')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await marker.click();
  await expect(paragraphs.last().locator('[data-ink]')).toHaveCount(0);
  expect((await read()).items).toHaveLength(0);
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('Segundo párrafo');
  await marker.click();
  await expect(shared).toHaveText('Segundo párrafo');
  await shared.click();
  await marker.click();
  await expect(paragraphs.last().locator('[data-ink]')).toHaveCount(0);
});
