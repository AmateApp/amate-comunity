import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { registerTestAccount, seedLegacyDocumentShare } from '../support/email-accounts';

const origin = process.env.WEB_URL!;
const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
type File = { markdown: string; revision: string; parentId: string };
type Package = { packageRevision: string; valid: boolean; description?: string; diagnostics: unknown[] };

async function account(page: Page) {
  const email = randomUUID() + '@example.test';
  const session = await registerTestAccount(page.request, { name: 'Skill editor', email, password: randomUUID() + 'A8!' });
  const [workspace] = (await (await page.request.get(origin + '/api/workspaces')).json()) as { id: string }[];
  return { ...session.user, workspaceId: workspace!.id };
}
async function post<T>(page: Page, path: string, data: unknown) {
  const response = await page.request.post(origin + path, { headers: { Origin: origin }, data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}
const readFile = async (page: Page, id: string) =>
  (await (await page.request.get(origin + '/api/documents/' + id)).json()) as File;
const validate = (page: Page, skillId: string) => post<Package>(page, '/api/skills/validate', { skillId });
async function install(page: Page, workspaceId: string, body: string, files: { path: string; content: string; encoding?: string }[] = []) {
  const entry = { path: 'SKILL.md', encoding: 'utf8', content: '---\nname: "live-skill"\ndescription: "First version"\n---\n\n' + body };
  return post<{ skillId: string; documentId: string; created: { id: string; path: string }[] }>(page, '/api/skills/import', {
    workspaceId,
    parentId: null,
    enabled: true,
    operationId: randomUUID(),
    source: { kind: 'files', files: [entry, ...files.map((file) => ({ encoding: 'utf8', ...file }))] },
  });
}
/** The same write an agent makes with update_skill_file. */
async function agentEdit(page: Page, id: string, edit: (markdown: string) => string) {
  const current = await readFile(page, id);
  const { packageRevision } = await validate(page, current.parentId);
  return post(page, '/api/skills/update', {
    skillId: current.parentId,
    expectedPackageRevision: packageRevision,
    expectedRevision: current.revision,
    operationId: randomUUID(),
    file: { path: 'SKILL.md', encoding: 'utf8', content: edit(current.markdown) },
  });
}
const surface = (page: Page) => page.locator('.tiptap[contenteditable=true]');
async function openFile(page: Page, workspaceId: string, id: string) {
  await page.goto(origin + '/app?workspace=' + workspaceId + '&document=' + id);
  await expect(surface(page)).toBeVisible();
  await expect(page.locator('.am-loading')).toHaveCount(0);
}
/** Click past the end of a line and wait until the editor has received the browser's caret. */
async function caretAtEnd(page: Page, line: Locator) {
  await line.click();
  await expect
    .poll(() =>
      line.evaluate((element) => {
        type View = { editor: { state: { selection: { empty: boolean; $from: { parent: { textContent: string }; parentOffset: number } } } } };
        const { $from } = (element.closest('.tiptap') as unknown as View).editor.state.selection;
        return $from.parent.textContent === element.textContent && $from.parentOffset === element.textContent!.length;
      }),
    )
    .toBe(true);
}

test('imports a skill into the tree, edits YAML and body visually, and receives a live raw edit', async ({ page }) => {
  const { workspaceId } = await account(page);
  await page.goto(origin + '/app?workspace=' + workspaceId);
  await page
    .getByRole('button', { name: /Crear en|Crear documento|Nuevo documento|Crear página o carpeta/i })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Crear o importar habilidad' }).click();
  const dialog = page.getByRole('dialog', { name: 'Crear o importar habilidad' });
  await dialog.getByLabel('Nombre', { exact: true }).fill('live-skill');
  await dialog.getByLabel('Descripción').fill('First version');
  await dialog.getByLabel('Habilitar para solicitudes de agentes').check();
  await dialog.getByRole('button', { name: 'Crear habilidad' }).click();
  await expect(dialog).toBeHidden();
  const editor = surface(page);
  await expect(editor.getByRole('heading', { name: 'live-skill' })).toBeVisible();
  const id = new URL(page.url()).searchParams.get('document')!;
  const markdown = async () => (await readFile(page, id)).markdown;
  const description = editor.getByLabel('Descripción');
  await description.click();
  await description.fill('Human revision');
  await expect.poll(markdown).toContain('description: "Human revision"');
  await caretAtEnd(page, editor.getByRole('heading', { name: 'live-skill' }));
  await page.keyboard.press('Enter');
  await page.keyboard.type('Visible paragraph');
  await expect(editor.locator('p').filter({ hasText: 'Visible paragraph' })).toBeVisible();
  await expect
    .poll(markdown)
    .toBe('---\nname: "live-skill"\ndescription: "Human revision"\n---\n\n# live-skill\n\nVisible paragraph');
  await agentEdit(page, id, (text) =>
    text.replace('Human revision', 'Agent revision').replace('Visible paragraph', 'Live paragraph'),
  );
  await expect(description).toHaveValue('Agent revision');
  await expect(editor.getByText('Live paragraph')).toBeVisible();
});

test('keeps the properties apart from keyboard, toolbar and block actions in the body, and undoes both', async ({ page }) => {
  const { workspaceId } = await account(page);
  const { documentId, skillId } = await install(page, workspaceId, '# Steps\n\nBody');
  const yaml = '---\nname: "live-skill"\ndescription: "First version"\n---';
  const markdown = async () => (await readFile(page, documentId)).markdown;
  await openFile(page, workspaceId, documentId);
  const editor = surface(page);
  const description = editor.getByLabel('Descripción');

  // The editor has focus before anyone has placed a caret.
  await editor.evaluate((element) => (element as HTMLElement).focus());
  await expect
    .poll(() => editor.evaluate((element) => element.contains(document.getSelection()?.anchorNode ?? null)))
    .toBe(true);
  await page.keyboard.type('Start ');
  await expect.poll(markdown).toBe(yaml + '\n\n# Start Steps\n\nBody');
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.keyboard.type('Rewritten');
  await expect.poll(markdown).toMatch(/^---\nname: "live-skill"\ndescription: "First version"\n---\n\n(# )?Rewritten$/);
  await expect(description).toHaveValue('First version');

  await description.fill('Second version');
  await expect.poll(markdown).toContain('Second version');
  await editor.getByText('Rewritten').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(description).toHaveValue('First version');
  await expect.poll(async () => (await validate(page, skillId)).description).toBe('First version');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(description).toHaveValue('Second version');

  // Amate-only blocks have no portable source and are not offered here.
  await editor.getByText('Rewritten').hover();
  await page.getByRole('button', { name: 'Añadir bloque' }).click();
  await expect(page.getByRole('menuitem', { name: 'Tabla', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Nota de voz' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Aplicación de a·mate' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Tabla', exact: true }).click();
  await expect(editor.locator('table')).toBeVisible();
  await expect.poll(markdown).toContain('| --- |');

  // Emptying the advanced source is a saved draft with diagnostics, and it can be written again.
  await editor.getByText('Propiedades avanzadas (YAML)').click();
  const source = editor.getByLabel('Fuente YAML');
  await source.fill('');
  await expect.poll(async () => (await validate(page, skillId)).valid).toBe(false);
  await expect(description).toBeVisible();
  await source.fill(yaml);
  await expect.poll(async () => (await validate(page, skillId)).valid).toBe(true);
});

test('merges offline edits of properties and body with an agent edit after reconnecting', async ({ page, context, browser }) => {
  const { workspaceId } = await account(page);
  const { documentId, skillId } = await install(page, workspaceId, '# Steps\n\nShared line');
  // Writes while the page is offline use the same member in another client.
  const agentContext = await browser.newContext({ storageState: await context.storageState() });
  const agent = await agentContext.newPage();
  await openFile(page, workspaceId, documentId);
  const editor = surface(page);
  await expect(editor.getByText('Shared line')).toBeVisible();
  await context.setOffline(true);
  const screen = page.getByRole('dialog', { name: 'a·mate', exact: true });
  await screen.getByRole('button', { name: 'Volver al documento' }).click();
  await editor.getByLabel('Descripción').fill('Written offline');
  await caretAtEnd(page, editor.getByRole('heading', { name: 'Steps' }));
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Offline paragraph');
  await expect(page.locator('.document-notice')).toContainText('Cambios pendientes');
  await agentEdit(agent, documentId, (text) => text.replace('Shared line', 'Agent line') + '\n\n<div>inert</div>');
  expect((await readFile(agent, documentId)).markdown).not.toContain('offline');
  await context.setOffline(false);
  await expect(editor.getByText('Agent line')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await readFile(agent, documentId)).markdown, { timeout: 30_000 })
    .toBe(
      '---\nname: "live-skill"\ndescription: "Written offline"\n---\n\n# Steps\n\nOffline paragraph\n\nAgent line\n\n<div>inert</div>',
    );
  const current = await validate(agent, skillId);
  expect(current).toMatchObject({ valid: true, description: 'Written offline' });
  await agentContext.close();
});

test('resolves package links and images with the access each person has now', async ({ page, browser }) => {
  const { workspaceId } = await account(page);
  const pack = await install(page, workspaceId, '# Guide\n\n[Rules](references/rules.md)\n\n![Logo](assets/logo.png)', [
    { path: 'references/rules.md', content: '# Rules' },
    { path: 'assets/logo.png', content: pixel, encoding: 'base64' },
    { path: 'scripts/check.py', content: 'print("ok")\n' },
  ]);
  const file = (path: string) => pack.created.find((item) => item.path === path)!.id;
  await openFile(page, workspaceId, pack.documentId);
  const editor = surface(page);
  await expect.poll(() => editor.locator('.skill-image img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  const opened = page.waitForEvent('popup');
  await editor.getByRole('link', { name: 'Rules' }).click();
  const linked = await opened;
  await expect(linked.getByLabel('Título de la página')).toHaveValue('rules.md');
  await linked.close();
  expect((await readFile(page, pack.documentId)).markdown).toContain('[Rules](references/rules.md)');

  // Code keeps its own editor, without formatting that would turn it into prose.
  await openFile(page, workspaceId, file('scripts/check.py'));
  await expect(page.getByRole('button', { name: 'Encabezado 1', exact: true })).toHaveCount(0);
  await editor.locator('.skill-source code').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('# heading\nprint("new")');
  await expect.poll(async () => (await readFile(page, file('scripts/check.py'))).markdown).toBe('# heading\nprint("new")');

  const guestContext = await browser.newContext({ locale: 'es-ES' });
  const guest = await guestContext.newPage();
  const { email } = await account(guest);
  await seedLegacyDocumentShare(pack.documentId, email, 'reader');
  const target = (path: string, mode = '') =>
    origin + '/api/documents/' + pack.documentId + '/skill-file?' + mode + 'target=' + encodeURIComponent(path);
  const status = async (path: string, mode = '') =>
    (await guest.request.get(target(path, mode), { maxRedirects: 0 })).status();
  expect(await status('references/rules.md', 'open&')).toBe(404);
  expect(await status('assets/logo.png')).toBe(404);
  await seedLegacyDocumentShare(file('assets/logo.png'), email, 'reader');
  expect(await status('assets/logo.png')).toBe(200);
  expect(await status('references/rules.md', 'open&')).toBe(404);
  for (const id of [file('assets/logo.png'), pack.documentId]) {
    const { shares } = (await (await page.request.get(origin + '/api/documents/' + id + '/shares')).json()) as {
      shares: { id: string; email: string }[];
    };
    const share = shares.find((item) => item.email === email)!;
    const removed = await page.request.delete(origin + '/api/documents/' + id + '/shares', {
      headers: { Origin: origin },
      data: { shareId: share.id },
    });
    expect(removed.ok(), await removed.text()).toBeTruthy();
    expect(await status('assets/logo.png')).toBe(404);
  }
  expect((await guest.request.get(origin + '/api/documents/' + pack.documentId)).status()).toBe(404);
  await guestContext.close();
});
