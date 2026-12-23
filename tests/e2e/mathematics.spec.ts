import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { acceptTestInvitation, registerTestAccount } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Mathematics E2E tests require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
type Content = { markdown: string; revision: string };

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

async function register(context: BrowserContext, name: string, address: number) {
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': `192.0.2.${address}` });
  const suffix = randomUUID();
  const identity = { name, email: `mathematics-${suffix}@example.test`, password: `Mathematics-${suffix}!` };
  await registerTestAccount(context.request, identity);
  return identity;
}

const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });
// DOM selection also places the caret after trailing math atoms on macOS.
async function moveToDocumentEnd(page: Page) {
  await editor(page).evaluate(element => {
    (element as HTMLElement).focus();
    const range = window.document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
}
const inlineMath = '[data-type="inline-math"]';
const blockMath = '[data-type="block-math"]';
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });

test('formulas can be inserted, edited, persisted, exported and rendered in version history', async ({ page }, info) => {
  test.setTimeout(120_000);
  await register(page.context(), 'Autora científica', 181);
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Ciencia ${randomUUID().slice(0, 8)}` });
  const document = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Fórmulas científicas', markdown: 'La energía se expresa como ' });
  await page.goto(url(`/app?workspace=${workspace.id}&document=${document.id}`));
  await expect(editor(page)).toContainText('La energía se expresa como');
  await editor(page).locator('p').first().click();
  await moveToDocumentEnd(page);

  await page.getByRole('button', { name: 'Insertar fórmula', exact: true }).click();
  let formulaDialog = page.getByRole('dialog', { name: 'Insertar fórmula', exact: true });
  await formulaDialog.getByRole('radio', { name: /^En línea/ }).check();
  await formulaDialog.getByLabel('Fórmula en LaTeX', { exact: true }).fill('E = mc^2');
  await formulaDialog.getByRole('button', { name: 'Insertar fórmula', exact: true }).click();
  await expect(formulaDialog).toHaveCount(0);
  await expect(editor(page).locator(inlineMath)).toHaveAttribute('data-latex', 'E = mc^2');
  await expect(editor(page).locator(`${inlineMath} .katex`)).toHaveCount(1);

  const inlineLatex = String.raw`E = \sqrt{m^2 c^4 + p^2 c^2}`;
  await editor(page).locator(inlineMath).click();
  const editDialog = page.getByRole('dialog', { name: 'Editar fórmula', exact: true });
  await expect(editDialog.getByLabel('Fórmula en LaTeX', { exact: true })).toHaveValue('E = mc^2');
  await editDialog.getByLabel('Fórmula en LaTeX', { exact: true }).fill(inlineLatex);
  await editDialog.getByRole('button', { name: 'Guardar fórmula', exact: true }).click();
  await expect(editor(page).locator(inlineMath)).toHaveAttribute('data-latex', inlineLatex);
  await page.getByRole('button', { name: /^Deshacer/ }).click();
  await expect(editor(page).locator(inlineMath)).toHaveAttribute('data-latex', 'E = mc^2');
  await page.getByRole('button', { name: /^Rehacer/ }).click();
  await expect(editor(page).locator(inlineMath)).toHaveAttribute('data-latex', inlineLatex);

  await moveToDocumentEnd(page);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Insertar fórmula', exact: true }).click();
  formulaDialog = page.getByRole('dialog', { name: 'Insertar fórmula', exact: true });
  await formulaDialog.getByRole('radio', { name: /^En bloque/ }).check();
  const blockLatex = String.raw`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`;
  await formulaDialog.getByLabel('Fórmula en LaTeX', { exact: true }).fill(blockLatex);
  await formulaDialog.getByRole('button', { name: 'Insertar fórmula', exact: true }).click();
  await expect(editor(page).locator(blockMath)).toHaveAttribute('data-latex', blockLatex);
  await expect(editor(page).locator(`${blockMath} .katex-display .katex`)).toHaveCount(1);

  // Real keystrokes exercise the input rules, including a standalone block.
  await moveToDocumentEnd(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Una potencia $x^2$');
  await expect(editor(page).locator(inlineMath)).toHaveCount(2);
  await expect(editor(page).locator(`${inlineMath}[data-latex="x^2"]`)).toHaveCount(1);
  await moveToDocumentEnd(page);
  await page.keyboard.press('Enter');
  const typedBlockLatex = String.raw`\frac{a}{b}`;
  await page.keyboard.type(`$$${typedBlockLatex}$$`);
  await expect(editor(page).locator(blockMath)).toHaveCount(2);
  await expect(editor(page).locator(blockMath).last()).toHaveAttribute('data-latex', typedBlockLatex);
  await expect(editor(page).locator('.katex-error')).toHaveCount(0);
  await saved(page);
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${document.id}`)).markdown).toContain(`$${inlineLatex}$`);
  const beforeReload = await api<Content>(page.request, `/api/documents/${document.id}`);
  expect(beforeReload.markdown).toContain(`$$\n${blockLatex}\n$$`);
  expect(beforeReload.markdown).toContain('$x^2$');
  expect(beforeReload.markdown).toContain(`$$\n${typedBlockLatex}\n$$`);
  expect(beforeReload.markdown).not.toContain('E = mc^2');

  await page.reload();
  await expect(editor(page).locator(inlineMath).first()).toHaveAttribute('data-latex', inlineLatex);
  await expect(editor(page).locator(inlineMath).last()).toHaveAttribute('data-latex', 'x^2');
  await expect(editor(page).locator(blockMath).first()).toHaveAttribute('data-latex', blockLatex);
  await expect(editor(page).locator(blockMath).last()).toHaveAttribute('data-latex', typedBlockLatex);
  await expect(editor(page).locator('.katex')).toHaveCount(4);
  await saved(page);
  expect(await api<Content>(page.request, `/api/documents/${document.id}`)).toMatchObject(beforeReload);

  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Exportar y reutilizar' }).click();
  await page.getByRole('menuitem', { name: 'Exportar Markdown', exact: true }).click();
  const download = await downloading;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const exported = await readFile(downloadPath!, 'utf8');
  expect(exported).toContain(`$${inlineLatex}$`);
  expect(exported).toContain(`$$\n${blockLatex}\n$$`);
  expect(exported).toContain('$x^2$');
  expect(exported).toContain(`$$\n${typedBlockLatex}\n$$`);

  // Create a real persisted version so the preview exercises the shared schema.
  const collaborationUrl = process.env.COLLABORATION_HTTP_URL;
  if (!collaborationUrl || !['localhost', '127.0.0.1'].includes(new URL(collaborationUrl).hostname)) throw new Error('Formula snapshots must use the disposable local collaboration service.');
  const session = await api<{ token: string }>(page.request, `/api/documents/${document.id}/session`, 'POST', {});
  const snapshotResponse = await page.request.post(`${collaborationUrl}/documents/${document.id}/snapshot`, { headers: { Authorization: `Bearer ${session.token}` }, data: { reason: 'manual' } });
  expect(snapshotResponse.ok(), await snapshotResponse.text()).toBeTruthy();
  const snapshot = await snapshotResponse.json() as { id: string };
  const versionsResponse = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/documents/${document.id}/versions`);
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Información del documento', exact: true }).click();
  await page.getByRole('button', { name: 'Historial de versiones', exact: true }).click();
  const versions = await (await versionsResponse).json() as { id: string }[];
  const snapshotIndex = versions.findIndex(version => version.id === snapshot.id);
  expect(snapshotIndex).toBeGreaterThanOrEqual(0);
  const history = page.getByRole('dialog', { name: 'Cada idea tiene una historia', exact: true });
  await history.locator('.version-item').nth(snapshotIndex).click();
  const preview = history.getByRole('region', { name: 'Vista previa de la versión', exact: true });
  await expect(preview).toHaveAttribute('aria-busy', 'false');
  await expect(preview.locator('.katex')).toHaveCount(4);
  await expect(preview.locator(inlineMath).first()).toHaveAttribute('data-latex', inlineLatex);
  await expect(preview.locator(blockMath).first()).toHaveAttribute('data-latex', blockLatex);
  await expect(preview.getByRole('document', { name: 'Contenido de la versión', exact: true })).toHaveAttribute('contenteditable', 'false');
  await preview.locator(inlineMath).first().click();
  await expect(page.getByRole('dialog', { name: 'Editar fórmula', exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const screenshot = info.outputPath('mathematics-history-mobile.png');
  await page.screenshot({ path: screenshot, animations: 'disabled' });
  await info.attach('mathematics-history-mobile', { path: screenshot, contentType: 'image/png' });
});

test('Markdown formulas render after import while currency and code stay literal, including for readers', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await register(page.context(), 'Autora de importación', 182);
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Laboratorio ${randomUUID().slice(0, 8)}` });
  await page.goto(url(`/app?workspace=${workspace.id}`));
  const inlineLatex = 'a^2 + b^2 = c^2';
  const blockLatex = String.raw`\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}`;
  const markdown = [
    '# Física importada',
    `Una identidad $${inlineLatex}$ dentro del texto.`,
    `$$\n${blockLatex}\n$$`,
    String.raw`Precio: $5 y $10. Dólares literales: \$x^2\$.`,
    'Código en línea: `$x+y$`.',
    '```latex\n$$\\alpha+\\beta$$\n```',
  ].join('\n\n');
  await page.getByLabel('Importar Markdown, texto o PDF', { exact: true }).setInputFiles({ name: 'Física importada.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) });
  await expect(page.getByLabel('Título de la página', { exact: true })).toHaveValue('Física importada');
  await expect(editor(page).locator(inlineMath)).toHaveAttribute('data-latex', inlineLatex);
  await expect(editor(page).locator(blockMath)).toHaveAttribute('data-latex', blockLatex);
  await expect(editor(page).locator('.katex')).toHaveCount(2);
  await expect(editor(page)).toContainText('Precio: $5 y $10. Dólares literales: $x^2$.');
  await expect(editor(page).locator('p code')).toHaveText('$x+y$');
  await expect(editor(page).locator('pre code')).toHaveText('$$\\alpha+\\beta$$');
  await saved(page);
  const documentId = new URL(page.url()).searchParams.get('document');
  expect(documentId).toBeTruthy();
  const content = await api<Content>(page.request, `/api/documents/${documentId}`);
  expect(content.markdown).toContain(`$${inlineLatex}$`);
  expect(content.markdown).toContain(`$$\n${blockLatex}\n$$`);
  expect(content.markdown).toContain('`$x+y$`');

  await page.reload();
  await expect(editor(page).locator('.katex')).toHaveCount(2);
  await expect(editor(page)).toContainText('Precio: $5 y $10. Dólares literales: $x^2$.');
  await expect(editor(page).locator('pre code')).toHaveText('$$\\alpha+\\beta$$');

  const readerContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const reader = await register(readerContext, 'Lectora científica', 183);
    await api(page.request, `/api/workspaces/${workspace.id}/members`, 'POST', { email: reader.email, role: 'reader' });
    await acceptTestInvitation(readerContext.request, reader.email);
    const readerPage = await readerContext.newPage();
    await readerPage.goto(url(`/app?workspace=${workspace.id}&document=${documentId}`));
    const readonlyEditor = readerPage.getByLabel('Contenido del documento, solo lectura', { exact: true });
    await expect(readonlyEditor).toHaveAttribute('contenteditable', 'false');
    await expect(readonlyEditor.locator('.katex')).toHaveCount(2);
    await expect(readonlyEditor.locator(inlineMath)).toHaveAttribute('data-latex', inlineLatex);
    await expect(readonlyEditor.locator(blockMath)).toHaveAttribute('data-latex', blockLatex);
    await expect(readerPage.getByRole('button', { name: 'Insertar fórmula', exact: true })).toHaveCount(0);
    await readonlyEditor.locator(inlineMath).click();
    await expect(readerPage.getByRole('dialog', { name: 'Editar fórmula', exact: true })).toHaveCount(0);
    await readerPage.keyboard.type('Edición no permitida');
    await expect(readonlyEditor).not.toContainText('Edición no permitida');
    const readerContent = await api<Content>(readerContext.request, `/api/documents/${documentId}`);
    expect({ markdown: readerContent.markdown, revision: readerContent.revision }).toEqual({ markdown: content.markdown, revision: content.revision });
  } finally { await readerContext.close(); }
});
