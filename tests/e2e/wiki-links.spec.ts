import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Wiki link tests require disposable local services.');
test.use({ actionTimeout: 15_000 });
const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(`${origin}${path}`, { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

test('page mentions in double brackets read as links that open the page', async ({ page }) => {
  test.setTimeout(90_000);
  const suffix = randomUUID();
  await registerTestAccount(page.context().request, { name: 'Lectora', email: `wiki-${suffix}@example.test`, password: `Wiki-${suffix}!` });
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Enlaces ${suffix.slice(0, 8)}` });
  const target = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Lineamientos de la app móvil', markdown: 'Contenido de los lineamientos.' });
  const source = '- Consulta [[lineamientos de la app movil]], [[Lineamientos de la app móvil|la guía]] y [[Página futura]].\n\nEn código no: `[[Literal]]`.';
  const document = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Origen', markdown: source });
  await page.goto(`${origin}/app?workspace=${workspace.id}&document=${document.id}`);
  await saved(page);

  const links = editor(page).locator('.wiki-link');
  await expect(links).toHaveText(['lineamientos de la app movil', 'la guía', 'Página futura']);
  await expect(links.nth(0)).not.toHaveClass(/wiki-link-missing/);
  await expect(links.nth(2)).toHaveClass(/wiki-link-missing/);
  // People read the sentence without brackets; code keeps them.
  await expect.poll(() => editor(page).locator('li').first().evaluate(element => (element as HTMLElement).innerText.trim())).toBe('Consulta lineamientos de la app movil, la guía y Página futura.');
  await expect(editor(page).locator('code')).toHaveText('[[Literal]]');

  // A page that does not exist yet says so and changes nothing.
  await links.nth(2).click();
  await expect(page.getByText('La página «Página futura» todavía no existe.')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`document=${document.id}`));

  // Moving the caret onto a link shows its source, so it stays editable.
  await editor(page).locator('li').first().click({ position: { x: 4, y: 8 } });
  for (let step = 0; step < 'Consulta '.length; step++) await page.keyboard.press('ArrowRight');
  await expect(links).toHaveText(['la guía', 'Página futura']);
  await expect.poll(() => editor(page).locator('li').first().evaluate(element => (element as HTMLElement).innerText.trim())).toBe('Consulta [[lineamientos de la app movil]], la guía y Página futura.');

  // Clicking opens the page whatever the case or accents of the mention.
  await links.nth(0).click();
  await expect(page).toHaveURL(new RegExp(`document=${target.id}`));
  await expect(editor(page)).toContainText('Contenido de los lineamientos.');
});
