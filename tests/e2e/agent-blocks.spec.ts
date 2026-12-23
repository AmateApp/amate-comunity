import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Agent block tests require disposable local services.');
test.use({ actionTimeout: 15_000 });
type Content = { markdown: string; revision: string };
const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(`${origin}${path}`, { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

const block = '```amate\ntype:: concept\nsummary:: Resumen solo para agentes.\n```';

test('agent metadata stays hidden despite old preferences, local edits and version previews', async ({ page }, info) => {
  test.setTimeout(90_000);
  const suffix = randomUUID();
  await registerTestAccount(page.context().request, { name: 'Autora', email: `agent-block-${suffix}@example.test`, password: `Agent-${suffix}!` });
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Metadatos ${suffix.slice(0, 8)}` });
  const document = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Página con metadatos', markdown: `${block}\n\nPrimer párrafo visible.\n\nSegundo párrafo.` });
  const markdown = async () => (await api<Content>(page.request, `/api/documents/${document.id}`)).markdown;
  // A browser that enabled the removed setting must keep metadata hidden too.
  await page.addInitScript(() => { localStorage.setItem('amate:agent-blocks', 'true'); });
  await page.goto(`${origin}/app?workspace=${workspace.id}&document=${document.id}`);
  await saved(page);

  const metadata = editor(page).locator('[data-agent-block="true"]');
  await expect(metadata).toHaveCount(1);
  await expect(metadata).toBeHidden();
  await expect(editor(page).getByText('type:: concept')).toBeHidden();
  await page.evaluate(() => { globalThis.document.documentElement.dataset.agentBlocks = 'visible'; });
  await expect(metadata).toBeHidden();
  const first = editor(page).locator('p').first();
  await expect(first).toHaveText('Primer párrafo visible.');

  // Keys that would reach into the block from the paragraph below leave it untouched.
  await first.click();
  await page.keyboard.press('ControlOrMeta+ArrowUp');
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.insertText('Nota. ');
  await expect(first).toHaveText('Nota. Primer párrafo visible.');
  await saved(page);
  await expect.poll(markdown).toBe(`${block}\n\nNota. Primer párrafo visible.\n\nSegundo párrafo.`);

  // Downloads and export remain available, with no control to reveal metadata.
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await expect(page.getByRole('menuitemcheckbox')).toHaveText(['Visualizar editores']);
  await page.getByRole('menuitem', { name: 'Exportar y reutilizar' }).click();
  await expect(page.getByRole('menuitem', { name: 'Descargar sin conexión', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Exportar Markdown', exact: true })).toBeVisible();
  await expect(page.getByText('Mostrar metadatos para agentes', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('document-menu.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');

  // Reloading and opening historical versions cannot reveal them either.
  await page.reload();
  await saved(page);
  await expect(metadata).toBeHidden();
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Información del documento', exact: true }).click();
  await page.getByRole('button', { name: 'Historial de versiones', exact: true }).click();
  const preview = page.getByRole('dialog').getByLabel('Contenido de la versión', { exact: true });
  await expect(preview).toBeVisible();
  await expect(preview.locator('[data-agent-block="true"]')).toHaveCount(1);
  await expect(preview.locator('[data-agent-block="true"]')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(first).toHaveText('Nota. Primer párrafo visible.');
  await expect.poll(markdown).toBe(`${block}\n\nNota. Primer párrafo visible.\n\nSegundo párrafo.`);
});
