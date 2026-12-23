import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { acceptTestInvitation, registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Mermaid tests require disposable local services.');
test.use({ actionTimeout: 15_000 });
type Content = { markdown: string; revision: string };
const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(`${origin}${path}`, { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

async function register(context: BrowserContext) {
  const suffix = randomUUID();
  const identity = { name: 'Autora de diagramas', email: `mermaid-${suffix}@example.test`, password: `Mermaid-${suffix}!` };
  await registerTestAccount(context.request, identity);
  return identity;
}

async function createDocument(page: Page, markdown: string) {
  const workspace = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: `Diagramas ${randomUUID().slice(0, 8)}` });
  const document = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Diagramas Mermaid', markdown });
  const url = `${origin}/app?workspace=${workspace.id}&document=${document.id}`;
  await page.goto(url);
  await saved(page);
  return { workspaceId: workspace.id, documentId: document.id, url };
}

async function diagramLoaded(page: Page, count = 1) {
  const images = page.getByRole('img', { name: 'Diagrama Mermaid', exact: true });
  await expect(images).toHaveCount(count);
  for (const image of await images.all()) await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
}

async function writeCode(page: Page, code: Locator, source: string) {
  await code.click();
  // Replace only the text inside this block. Deleting an element-boundary
  // selection in ProseMirror can join the adjacent code block into this one.
  await code.evaluate(element => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const first = text.nextNode();
    if (!first) return;
    let last = first;
    while (text.nextNode()) last = text.currentNode;
    window.getSelection()!.setBaseAndExtent(first, 0, last, last.textContent!.length);
  });
  // Enter goes through the editor's code-block keyboard handler.
  for (const [index, line] of source.split('\n').entries()) {
    if (index) await page.keyboard.press('Enter');
    await page.keyboard.insertText(line);
  }
  await expect.poll(() => code.textContent()).toBe(source);
}

async function moveToEnd(page: Page) {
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

test('inserts, edits, synchronizes, reloads and exports diagrams, including the block menu', async ({ page }, info) => {
  test.setTimeout(120_000);
  await register(page.context());
  const document = await createDocument(page, 'Un proceso compartido.');
  await editor(page).locator('p').first().click();
  await moveToEnd(page);
  await page.getByRole('button', { name: 'Insertar diagrama Mermaid', exact: true }).click();
  await diagramLoaded(page);
  const diagram = editor(page).locator('[data-type="mermaid"]').first();
  if (await diagram.getByRole('button', { name: 'Editar código', exact: true }).isVisible()) await diagram.getByRole('button', { name: 'Editar código', exact: true }).click();
  const source = 'sequenceDiagram\n    Ana->>Luis: Revisar documento\n    Luis-->>Ana: Aprobado';
  // Edit ProseMirror's content DOM, preserving the React node-view wrapper.
  await writeCode(page, diagram.getByLabel('Código Mermaid', { exact: true }).locator('[data-node-view-content-react]'), source);
  await diagramLoaded(page);
  await saved(page);
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${document.documentId}`)).markdown).toContain(source);
  const observer = await page.context().newPage();
  try {
    await observer.goto(document.url);
    await diagramLoaded(observer);
    await writeCode(page, diagram.getByLabel('Código Mermaid', { exact: true }).locator('[data-node-view-content-react]'), source.replace('Aprobado', 'Publicado'));
    // Collaboration caret labels are decorations inside the visible code DOM.
    await expect(editor(observer).locator('code.language-mermaid')).toContainText(source.replace('Aprobado', 'Publicado'));
    await diagramLoaded(observer);
    await saved(page);
  } finally { await observer.close(); }
  await diagram.getByRole('button', { name: 'Ocultar código', exact: true }).click();
  await expect(diagram.locator('pre')).toBeHidden();
  await page.reload();
  await diagramLoaded(page);
  expect((await api<Content>(page.request, `/api/documents/${document.documentId}`)).markdown).toContain('Luis-->>Ana: Publicado');

  await editor(page).locator('p').first().hover();
  await page.getByRole('button', { name: 'Añadir bloque', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Diagrama Mermaid', exact: true }).click();
  await diagramLoaded(page, 2);
  await page.getByRole('button', { name: /^Deshacer/ }).click();
  await diagramLoaded(page);
  await page.getByRole('button', { name: /^Rehacer/ }).click();
  await diagramLoaded(page, 2);
  await saved(page);

  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Exportar y reutilizar' }).click();
  await page.getByRole('menuitem', { name: 'Exportar Markdown', exact: true }).click();
  const download = await downloading;
  const exported = await readFile((await download.path())!, 'utf8');
  expect(exported.match(/```mermaid/g)).toHaveLength(2);
  expect(exported).toContain('Luis-->>Ana: Publicado');

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('mermaid-mobile.png'), animations: 'disabled' });
});

test('imports diagrams, recovers from invalid syntax and renders safely for readers and version previews', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await register(page.context());
  const document = await createDocument(page, 'Antes de importar.');
  const source = 'flowchart LR\n    A[Documento] --> B[Revisión]';
  const markdown = `# Diagrama importado\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\n\`\`\`javascript\nconst ejemplo = "mermaid";\n\`\`\``;
  await page.getByLabel('Importar Markdown, texto o PDF', { exact: true }).setInputFiles({ name: 'Diagrama importado.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) });
  await expect(page.getByLabel('Título de la página', { exact: true })).toHaveValue('Diagrama importado');
  await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(document.documentId);
  const documentId = new URL(page.url()).searchParams.get('document')!;
  await diagramLoaded(page);
  await expect(editor(page).locator('pre code.language-javascript')).toHaveText('const ejemplo = "mermaid";');
  const diagram = editor(page).locator('[data-type="mermaid"]');
  await diagram.getByRole('button', { name: 'Editar código', exact: true }).click();
  const code = diagram.getByLabel('Código Mermaid', { exact: true }).locator('[data-node-view-content-react]');
  await writeCode(page, code, 'this is not a diagram');
  await expect(diagram.locator('.mermaid-preview').getByRole('status')).toHaveText('No se pudo mostrar el diagrama. Revisa la sintaxis Mermaid.');
  await saved(page);
  await writeCode(page, code, source);
  await diagramLoaded(page);
  await expect(editor(page).locator('pre code.language-javascript')).toHaveText('const ejemplo = "mermaid";');
  await saved(page);
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${documentId}`)).markdown).toContain(source);
  const beforeReader = await api<Content>(page.request, `/api/documents/${documentId}`);

  const readerContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const reader = await register(readerContext);
    await api(page.request, `/api/workspaces/${document.workspaceId}/members`, 'POST', { email: reader.email, role: 'reader' });
    await acceptTestInvitation(readerContext.request, reader.email);
    const readerPage = await readerContext.newPage();
    await readerPage.goto(`${origin}/app?workspace=${document.workspaceId}&document=${documentId}`);
    await diagramLoaded(readerPage);
    await expect(readerPage.getByLabel('Contenido del documento, solo lectura', { exact: true })).toHaveAttribute('contenteditable', 'false');
    await expect(readerPage.getByRole('button', { name: 'Editar código', exact: true })).toHaveCount(0);
    await expect(readerPage.locator('[data-type="mermaid"] pre')).toBeHidden();
    expect(await api<Content>(readerContext.request, `/api/documents/${documentId}`)).toMatchObject({ markdown: beforeReader.markdown, revision: beforeReader.revision });
  } finally { await readerContext.close(); }

  const collaborationUrl = process.env.COLLABORATION_HTTP_URL!;
  if (!['localhost', '127.0.0.1'].includes(new URL(collaborationUrl).hostname)) throw new Error('Snapshots require disposable local collaboration.');
  const session = await api<{ token: string }>(page.request, `/api/documents/${documentId}/session`, 'POST', {});
  const snapshotResponse = await page.request.post(`${collaborationUrl}/documents/${documentId}/snapshot`, { headers: { Authorization: `Bearer ${session.token}` }, data: { reason: 'manual' } });
  expect(snapshotResponse.ok(), await snapshotResponse.text()).toBeTruthy();
  const snapshot = await snapshotResponse.json() as { id: string };
  const versionsResponse = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/documents/${documentId}/versions`);
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Información del documento', exact: true }).click();
  await page.getByRole('button', { name: 'Historial de versiones', exact: true }).click();
  const versions = await (await versionsResponse).json() as { id: string }[];
  const history = page.getByRole('dialog', { name: 'Cada idea tiene una historia', exact: true });
  await history.locator('.version-item').nth(versions.findIndex(version => version.id === snapshot.id)).click();
  await expect(history.getByRole('img', { name: 'Diagrama Mermaid', exact: true })).toBeVisible();
  await expect(history.getByRole('button', { name: 'Editar código', exact: true })).toHaveCount(0);
});

test('recognizes typed Mermaid fences and updates diagrams when the theme changes', async ({ page }) => {
  await register(page.context());
  const document = await createDocument(page, '');
  await editor(page).locator('p').first().click();
  const introduction = 'Diagrama escrito con el teclado.';
  await page.keyboard.insertText(introduction);
  await page.keyboard.press('Enter');
  await page.keyboard.type('```mermaid ');
  await page.keyboard.insertText('flowchart LR');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('    A[Entrada] --> B[Salida]');
  await diagramLoaded(page);
  await saved(page);
  await expect(editor(page).locator('p').first()).toHaveText(introduction);
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${document.documentId}`)).markdown).toContain('A[Entrada] --> B[Salida]');
  const image = page.getByRole('img', { name: 'Diagrama Mermaid', exact: true });
  const previousUrl = await image.getAttribute('src');
  await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
  await page.getByRole('tab', { name: 'Apariencia', exact: true }).click();
  await page.getByRole('radio', { name: 'Tema oscuro', exact: true }).check();
  await page.getByRole('button', { name: 'Volver al espacio', exact: true }).click();
  await diagramLoaded(page);
  await expect(image).not.toHaveAttribute('src', previousUrl!);
  const svg = await image.evaluate(async element => (await fetch((element as HTMLImageElement).src)).text());
  expect(svg).toContain('<svg');
  expect(svg).not.toMatch(/<script|\bonclick\s*=/i);

  await editor(page).getByRole('button', { name: 'Editar código', exact: true }).click();
  const pasted = 'sequenceDiagram\n    Usuario->>Amate: Pegar código\n    Amate-->>Usuario: Dibujar';
  const code = editor(page).getByLabel('Código Mermaid', { exact: true }).locator('[data-node-view-content-react]');
  await code.fill('');
  await code.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, pasted);
  await diagramLoaded(page);
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${document.documentId}`)).markdown).toContain(pasted);
});
