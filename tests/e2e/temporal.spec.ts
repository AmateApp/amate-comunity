import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const headers = { Origin: origin };
const markdown = 'El plazo de **pago** es de 30 días. Se factura mensualmente.\n\nSe acordó un plazo de 20 días.';
async function setup(page: Page) {
  await registerTestAccount(page.request, { name: 'Ana', email: randomUUID() + '@example.test', password: 'Amate-' + randomUUID() });
  const [space] = await (await page.request.get('/api/workspaces')).json();
  const doc = await (await page.request.post('/api/documents', { headers, data: { workspaceId: space.id, title: 'Condiciones de Cliente A', markdown } })).json();
  await page.goto('/app?workspace=' + space.id + '&document=' + doc.id);
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  return '/api/documents/' + doc.id + '/temporal';
}

async function record(page: Page, touch = false) {
  const p = page.locator('.amate-prose').first().locator(':scope > p').first();
  if (touch) await p.tap();
  else { await p.click(); await p.hover(); }
  const menu = page.getByRole('button', { name: 'Mover o editar bloque' });
  if (touch) await menu.tap();
  else await menu.click();
  await page.getByRole('menuitem', { name: 'Registrar vigencia' }).click();
  const form = page.locator('.temporal-confirm');
  await expect(form.getByLabel('Cita del documento')).toHaveValue(/30 días/);
  await form.getByLabel('Cita del documento').evaluate(el => {
    const quote = el as HTMLTextAreaElement;
    quote.focus();
    quote.setSelectionRange(0, quote.value.indexOf('.') + 1);
  });
  await expect(form.locator('blockquote')).toHaveText('El plazo de pago es de 30 días.');
  await form.getByLabel('Concepto', { exact: true }).fill('Plazo de pago');
  await form.getByLabel('¿Qué se acordó?').fill('30 días');
  await form.getByLabel('¿Desde cuándo aplica?').fill('2025-10-01');
  await form.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(form).toHaveCount(0);
}

test('records a passage, corrects its entry, and opens the original citation at its cutoff', async ({ page }, info) => {
  const base = await setup(page);
  await record(page);
  const response = await page.request.get(base + '?validAt=2025-11-05');
  expect(response.headers()['cache-control']).toContain('no-store');
  const { results } = await response.json();
  const original = results[0].entries[0];
  expect(original.quote).toBe('El plazo de pago es de 30 días.');
  await page.locator('.document-edit-time').click();
  await page.getByRole('button', { name: 'Historial de versiones' }).click();
  await page.getByRole('tab', { name: 'Vigencia' }).click();
  const history = page.locator('.temporal-history');
  await expect(history.locator('.temporal-topics')).toContainText('30 días');
  await history.getByRole('button', { name: 'Corregir registro' }).click();
  const form = page.locator('.temporal-confirm');
  await form.getByRole('button', { name: /Se acordó un plazo/ }).click();
  await form.getByLabel('¿Qué se acordó?').fill('20 días');
  await form.getByLabel('Motivo de la corrección').fill('Error de captura');
  await form.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(history.locator('.temporal-line')).toContainText('Error de captura');
  await expect(history.locator('.temporal-topics')).toContainText('20 días');
  await history.locator('.temporal-line').getByRole('button', { name: 'Ver registro anterior' }).click();
  await expect(history.locator('.temporal-proof')).toContainText(original.quote);
  await history.getByRole('button', { name: 'Usar este registro como corte' }).click();
  await expect(history.locator('.temporal-topics')).toContainText('30 días');
  await expect(history.getByRole('link', { name: 'Enlace a este registro' })).toHaveAttribute('href', new RegExp(encodeURIComponent(original.recordedAt)));
  await history.getByLabel('Corte de registro').selectOption('day');
  await history.getByLabel('Con lo registrado hasta…').fill('2024-10-01');
  await expect(history).toContainText('Sin registro para esa fecha');
  await page.goto(original.link);
  await expect(history.locator('.temporal-proof')).toContainText('30 días');
  await expect(history.locator('.temporal-line')).not.toContainText('Error de captura');
  await expect(history.getByLabel('Qué aplicaba el…')).toHaveValue('2025-11-05');
  await expect(page.locator('dialog.am-loading')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('temporal-cut.png') });
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/temporalEvent/);
});

test.describe('touch history', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 }, isMobile: true, colorScheme: 'dark' });
  test('records on touch and inspects the timeline in English', async ({ page }, info) => {
    const base = await setup(page);
    await record(page, true);
    const { results } = await (await page.request.get(base)).json();
    await page.context().addCookies([{ name: 'amate_locale', value: 'en', url: origin }]);
    await page.goto(results[0].entries[0].link);
    await expect(page.getByRole('tab', { name: 'Effective dates' })).toHaveAttribute('aria-selected','true');
    await expect(page.locator('.temporal-proof')).toContainText('The quote matches the current block.');
    await expect(page.locator('.temporal-line')).toContainText('30 días');
    await expect(page.locator('dialog.am-loading')).toHaveCount(0);
    expect(await page.locator('.history-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('temporal-mobile.png') });
  });
});

test('reviews a concurrent confirmation without losing the draft and then ends the value', async ({ page }) => {
  const base = await setup(page);
  await page.locator('.document-edit-time').click();
  await page.getByRole('button', { name: 'Vigencia', exact: true }).click();
  const history = page.locator('.temporal-history');
  await history.getByRole('button', { name: 'Registrar desde esta página' }).click();
  const form = page.locator('.temporal-confirm');
  await form.getByRole('button', { name: /Se acordó un plazo/ }).click();
  await form.getByLabel('Concepto', { exact: true }).fill('Plazo de pago');
  await form.getByLabel('¿Qué se acordó?').fill('20 días');
  await form.getByLabel('¿Desde cuándo aplica?').fill('2025-11-01');
  const source = await (await page.request.get(base + '/source')).json();
  const { blockId, blockHash, text } = source.paragraphs[0];
  const confirmed = await page.request.post(base, { headers, data: { kind: 'set', name: 'Plazo de pago', value: '30 días',
    expectedTopicRevision: 0, validFrom: '2025-10-01', operationId: randomUUID(), expectedContentRevision: source.revision,
    quote: text, quoteStart: 0, blockId, blockHash } });
  expect(confirmed.ok()).toBe(true);
  const { topicId } = await confirmed.json();
  await form.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('El concepto cambió');
  await form.getByRole('button', { name: 'Actualizar fuente' }).click();
  await form.getByLabel('Concepto existente').selectOption(topicId);
  await expect(form.getByLabel('¿Qué se acordó?')).toHaveValue('20 días');
  await expect(form.locator('.temporal-preview')).toContainText('30 días');
  await form.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(history.locator('.temporal-line li')).toHaveCount(2);
  await history.getByRole('button', { name: 'Terminar vigencia' }).click();
  await form.getByRole('button', { name: /Se acordó un plazo/ }).click();
  await form.getByLabel('Primer día sin vigencia').fill('2025-12-01');
  await form.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(history.locator('.temporal-line li')).toHaveCount(3);
  await expect(history.locator('.temporal-topics')).toContainText('Sin registro para esa fecha');
  await history.getByLabel('Qué aplicaba el…').fill('2025-11-05');
  await expect(history.locator('.temporal-topics')).toContainText('20 días');
});

test('keeps decisions out of public pages and Markdown exports', async ({ page, browser }) => {
  const base = await setup(page);
  const { workspace, document } = Object.fromEntries(new URL(page.url()).searchParams);
  const path = '/api/documents/' + document;
  const source = await (await page.request.get(base + '/source')).json();
  const { blockId, blockHash, text } = source.paragraphs[0];
  const reason = 'Interno-' + randomUUID();
  const response = await page.request.post(base, { headers, data: { kind: 'set', name: 'Aprobación', value: 'Aprobado',
    expectedTopicRevision: 0, validFrom: '2025-10-01', operationId: randomUUID(), expectedContentRevision: source.revision,
    quote: text, quoteStart: 0, blockId, blockHash, reason } });
  expect(response.ok()).toBe(true);
  const { eventId } = await response.json();
  expect((await page.request.patch(path + '/publication', { headers, data: { mode: 'public' } })).ok()).toBe(true);
  const guest = await browser.newContext({ baseURL: origin });
  try {
    const published = await guest.request.get('/help/' + workspace + '/docs/' + document);
    const exported = await page.request.get(path + '/export');
    for (const documentResponse of [published, exported]) {
      expect(documentResponse.ok()).toBe(true);
      const content = await documentResponse.text();
      expect(content).toContain('mensualmente');
      expect(content).not.toContain(reason);
      expect(content).not.toContain(eventId);
    }
    expect((await guest.request.get(base + '/' + eventId)).status()).toBe(401);
    expect((await (await page.request.get(base + '/' + eventId)).json()).event.reason).toBe(reason);
  } finally { await guest.close(); }
});
