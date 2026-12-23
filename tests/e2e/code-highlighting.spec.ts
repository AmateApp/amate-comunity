import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Code highlighting tests require disposable local services.');

test('highlights detected and explicit languages and persists the manual choice', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const suffix = randomUUID();
  await registerTestAccount(page.request, { name: 'Autora', email: `code-${suffix}@example.test`, password: `Code-${suffix}!` });
  const workspace = await page.request.post('/api/workspaces', {
    headers: { Origin: origin }, data: { name: `Código ${suffix.slice(0, 8)}` },
  });
  expect(workspace.ok(), await workspace.text()).toBeTruthy();
  const { id: workspaceId } = await workspace.json();
  const source = 'function add(a, b) { return a + b; }';
  const markdown = (language = '') => ['```' + language, source, '```', '', '```py', 'def greet(name):', '    return f"Hola {name}"', '```'].join('\n');
  const document = await page.request.post('/api/documents', {
    headers: { Origin: origin },
    data: { workspaceId, title: 'Ejemplos de código', markdown: markdown() },
  });
  expect(document.ok(), await document.text()).toBeTruthy();
  const { id } = await document.json();
  const savedMarkdown = async () => {
    const response = await page.request.get(`/api/documents/${id}`);
    const { markdown: persisted } = await response.json() as { markdown: string };
    return persisted.trimEnd();
  };

  await page.goto(`/app?workspace=${workspaceId}&document=${id}`);
  const blocks = page.getByLabel('Contenido del documento', { exact: true }).locator('.code-block');
  const first = blocks.first();
  const select = first.getByRole('button', { name: 'Lenguaje del bloque de código' });
  const pick = async (term: string) => {
    await first.hover();
    await select.click();
    const input = page.getByRole('combobox', { name: 'Buscar lenguaje' });
    await input.fill(term);
    await input.press('Enter');
    await expect(input).toBeHidden();
  };
  await expect(select).toHaveText('Automático · JavaScript');
  await expect(first.locator('.hljs-keyword').first()).toHaveText('function');
  await expect(blocks.nth(1).locator('.hljs-keyword').first()).toHaveText('def');
  await expect.poll(savedMarkdown).toBe(markdown());

  await expect(blocks.nth(1).getByRole('button', { name: 'Lenguaje del bloque de código' })).toHaveText('Python');
  await first.hover();
  await first.screenshot({ animations: 'disabled', path: info.outputPath('javascript.png') });
  const wrapCode = first.getByRole('button', { name: 'Ajustar líneas' });
  await page.setViewportSize({ width: 320, height: 700 });
  const overflows = () => first.locator('pre').evaluate(el => el.scrollWidth > el.clientWidth);
  expect(await overflows()).toBe(true);
  await wrapCode.click();
  expect(await overflows()).toBe(false);
  await expect.poll(savedMarkdown).toBe(markdown());
  await wrapCode.click();
  expect(await overflows()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await pick('texto sin formato');
  await expect(first.locator('[class*="hljs-"]')).toHaveCount(0);
  await expect(first.locator('pre')).toHaveText(source);
  await expect.poll(savedMarkdown).toBe(markdown('plaintext'));

  await pick('js');
  await expect(first.locator('.hljs-keyword').first()).toHaveText('function');
  await expect.poll(savedMarkdown).toBe(markdown('javascript'));
  await page.reload();
  await expect(select).toHaveText('JavaScript');
  await expect(first.locator('pre')).toHaveText(source);

  await pick('auto');
  await expect(select).toHaveText('Automático · JavaScript');
  await expect.poll(savedMarkdown).toBe(markdown());

  await first.locator('code').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' // suma');
  await expect(first.locator('.hljs-comment')).toHaveText('// suma');
  await expect.poll(savedMarkdown).toBe(markdown().replace(source, source + ' // suma'));

  const published = await page.request.patch(`/api/documents/${id}/publication`, {
    headers: { Origin: origin }, data: { mode: 'public' },
  });
  expect(published.ok(), await published.text()).toBeTruthy();
  const reader = await browser.newPage();
  try {
    await reader.goto(`${origin}/help/${workspaceId}/docs/${id}`);
    await expect(reader.locator('.code-block .hljs-comment')).toHaveText('// suma');
    await expect(reader.getByRole('button', { name: 'Lenguaje del bloque de código' })).toHaveCount(0);
    await reader.setViewportSize({ width: 320, height: 680 });
    const code = reader.locator('.code-block').first();
    await code.hover();
    const wrap = code.getByRole('button', { name: 'Ajustar líneas' });
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed', 'true');
    await expect(code.locator('pre')).toHaveCSS('white-space', 'pre-wrap');
    expect(await code.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(code.locator('pre')).toContainText(source);
    await code.screenshot({ animations: 'disabled', path: info.outputPath('codigo-movil.png') });
  } finally {
    await reader.close();
  }
});
