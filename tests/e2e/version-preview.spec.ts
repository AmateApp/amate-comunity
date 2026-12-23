import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Version preview E2E tests require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
type Content = { markdown: string; revision: string };

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

test('history renders rich versions read-only, switches to empty versions and preserves the current document', async ({ page }, info) => {
  test.setTimeout(120_000);
  const suffix = randomUUID();
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.176' });
  await registerTestAccount(page.request, { name: 'Historial de versiones', email: `version-preview-${suffix}@example.test`, password: `Versions-${suffix}!` });
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Historial ${suffix.slice(0, 8)}` });
  const document = await api<{ id: string; revision: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Documento con historia', markdown: '' });

  const imageSource = 'https://assets.example.test/version-preview.png';
  await page.route(imageSource, route => route.fulfill({ path: 'apps/web/public/brand/icon-192.png', contentType: 'image/png' }));
  const session = await api<{ token: string }>(page.request, `/api/documents/${document.id}/session`, 'POST', {});
  const collaborationUrl = process.env.COLLABORATION_HTTP_URL;
  if (!collaborationUrl || !['localhost', '127.0.0.1'].includes(new URL(collaborationUrl).hostname)) throw new Error('Version fixtures must use the disposable local collaboration service.');
  async function collaborate<T>(action: 'edit' | 'snapshot', data: unknown): Promise<T> {
    const response = await page.request.post(`${collaborationUrl}/documents/${document.id}/${action}`, { headers: { Authorization: `Bearer ${session.token}` }, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return await response.json() as T;
  }

  // Persist real snapshots through the same collaboration service used by the
  // app, while retaining the empty creation snapshot and a newer live document.
  const historicalMarkdown = [
    '# Informe histórico',
    'Una **idea clave** con formato.',
    '- Primer paso\n- Segundo paso',
    '| Tema | Estado |\n| --- | --- |\n| Editor | Revisado |',
    `![Imagen de la versión](${imageSource})`,
    "```typescript\nconst version = 'histórica';\n```",
  ].join('\n\n');
  const historical = await collaborate<Content>('edit', { expectedRevision: document.revision, markdown: historicalMarkdown, operationId: randomUUID() });
  const historicalSnapshot = await collaborate<{ id: string }>('snapshot', { reason: 'manual' });
  const current = await collaborate<Content>('edit', { expectedRevision: historical.revision, markdown: '# Documento actual\n\nEste texto sigue siendo la edición actual.', operationId: randomUUID() });

  await page.goto(url(`/app?workspace=${workspace.id}&document=${document.id}`));
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await expect(editor.getByRole('heading', { name: 'Documento actual', exact: true })).toBeVisible();
  await expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });
  const before = await api<Content>(page.request, `/api/documents/${document.id}`);
  expect(before).toMatchObject(current);
  const versionsResponse = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/documents/${document.id}/versions`);
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Información del documento', exact: true }).click();
  await page.getByRole('button', { name: 'Historial de versiones', exact: true }).click();
  const versions = await (await versionsResponse).json() as { id: string }[];
  const historicalIndex = versions.findIndex(version => version.id === historicalSnapshot.id);
  expect(historicalIndex).toBeGreaterThanOrEqual(0);
  const history = page.getByRole('dialog', { name: 'Cada idea tiene una historia', exact: true });
  const historicalVersion = history.locator('.version-item').nth(historicalIndex);
  await historicalVersion.click();
  const preview = history.getByRole('region', { name: 'Vista previa de la versión', exact: true });
  await expect(preview).toHaveAttribute('aria-busy', 'false');
  await expect(preview.getByRole('document', { name: 'Contenido de la versión', exact: true })).toHaveAttribute('contenteditable', 'false');
  await expect(preview.getByRole('heading', { name: 'Informe histórico', level: 1 })).toBeVisible();
  await expect(preview.locator('strong')).toHaveText('idea clave');
  await expect(preview.locator('ul > li')).toHaveText(['Primer paso', 'Segundo paso']);
  await expect(preview.getByRole('table')).toContainText('Revisado');
  await expect(preview.getByRole('columnheader')).toHaveText(['Tema', 'Estado']);
  const historicalImage = preview.getByRole('img', { name: 'Imagen de la versión', exact: true });
  await expect(historicalImage).toHaveAttribute('src', imageSource);
  await historicalImage.scrollIntoViewIfNeeded();
  await expect.poll(() => historicalImage.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(preview.locator('[data-resize-handle]')).toHaveCount(0);
  await expect(preview.locator('pre code')).toHaveText("const version = 'histórica';");
  await expect(preview).not.toContainText('# Informe histórico');
  await expect(preview).not.toContainText('**idea clave**');
  await expect(preview).not.toContainText('![Imagen de la versión]');
  await expect(preview).not.toContainText('| --- |');
  await expect(preview).not.toContainText('Este texto sigue siendo la edición actual.');

  await preview.getByRole('heading', { name: 'Informe histórico' }).click();
  await page.keyboard.type('Un intento de edición no debe guardarse.');
  await expect(preview.getByRole('heading', { name: 'Informe histórico', exact: true })).toBeVisible();
  await expect(preview).not.toContainText('Un intento de edición');

  await history.locator('.version-item').filter({ hasText: 'Primera versión' }).click();
  await expect(preview).toHaveText('Documento vacío');
  await expect(preview).toHaveAttribute('aria-busy', 'false');
  await expect(preview.getByRole('heading')).toHaveCount(0);
  await historicalVersion.click();
  await expect(preview.getByRole('heading', { name: 'Informe histórico', exact: true })).toBeVisible();
  await expect(preview).toHaveAttribute('aria-busy', 'false');
  await expect(preview).not.toContainText('Documento vacío');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(preview.getByRole('table')).toBeVisible();
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const screenshot = info.outputPath('version-preview-mobile.png');
  await page.screenshot({ path: screenshot, animations: 'disabled' });
  await info.attach('version-preview-mobile', { path: screenshot, contentType: 'image/png' });
  await history.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(editor.getByRole('heading', { name: 'Documento actual', exact: true })).toBeVisible();
  await expect(editor).not.toContainText('Informe histórico');
  const after = await api<Content>(page.request, `/api/documents/${document.id}`);
  expect({ markdown: after.markdown, revision: after.revision }).toEqual({ markdown: before.markdown, revision: before.revision });
});
