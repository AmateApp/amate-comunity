import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import * as Y from 'yjs';
import { test, expect, request as apiRequest, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { BlockEditDetail, BlockEditorEntry, BlockEditorsResponse } from '../../apps/web/src/lib/block-editors';
import { readDocument as readYDocument } from '../../packages/editor/src/index';
import { acceptTestInvitation, registerTestAccount } from '../support/email-accounts';
import { authorizeAgent } from '../support/mcp-agent';

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Block editor E2E tests require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
type Content = { id: string; markdown: string; revision: string };
type Workspace = { id: string; name: string };

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

async function register(context: BrowserContext, name: string, address: number) {
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': `192.0.2.${address}` });
  const suffix = randomUUID();
  const identity = { name, email: `block-editors-${suffix}@example.test`, password: `Block-editors-${suffix}!` };
  const account = await registerTestAccount(context.request, identity);
  return { ...identity, id: account.user.id };
}

async function createDocument(request: APIRequestContext) {
  const workspace = await api<Workspace>(request, '/api/workspaces', 'POST', { name: `Autores ${randomUUID().slice(0, 8)}` });
  const document = await api<Content>(request, '/api/documents', 'POST', {
    workspaceId: workspace.id,
    title: 'La historia de cada bloque',
    markdown: 'Una **idea inicial**.\n\nBloque estable sin cambios.',
  });
  return { workspace, document, location: url(`/app?workspace=${workspace.id}&document=${document.id}`) };
}

const editor = (page: Page) => page.getByLabel('Contenido del documento', { exact: true });
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });
const footer = (page: Page, blockId: string) => page.locator(`.block-editors-footer[data-block-id="${blockId}"]`);
const avatar = (scope: Locator, actor: BlockEditorEntry['actor']) => scope.locator(`[data-block-editor="${actor.key}"]`);

async function append(page: Page, paragraph: Locator, text: string, documentId: string) {
  await paragraph.click();
  await paragraph.evaluate(element => {
    const range = window.document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.insertText(text);
  await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${documentId}`)).markdown, { timeout: 30_000 }).toContain(text);
  await saved(page);
}

async function toggleEditors(page: Page, enabled: boolean) {
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  const option = page.getByRole('menuitemcheckbox', { name: 'Visualizar editores', exact: true }).or(page.getByRole('button', { name: 'Visualizar editores', exact: true }));
  const checked = await option.getAttribute('aria-checked') ?? await option.getAttribute('aria-pressed');
  if ((checked === 'true') !== enabled) await option.click();
  else await page.keyboard.press('Escape');
}

async function expectPreference(page: Page, enabled: boolean) {
  await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Opciones del documento' });
  if (await sheet.isVisible()) await expect(sheet.getByRole('button', { name: 'Visualizar editores' })).toHaveAttribute('aria-pressed', String(enabled));
  else await expect(page.getByRole('menuitemcheckbox', { name: 'Visualizar editores', exact: true })).toHaveAttribute('aria-checked', String(enabled));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Visualizar editores', exact: true })).not.toBeVisible();
}

async function blockEditors(request: APIRequestContext, documentId: string, blockId: string) {
  const response = await api<BlockEditorsResponse>(request, `/api/documents/${documentId}/block-editors`);
  return response.blocks.find(block => block.blockId === blockId)?.editors ?? [];
}

async function waitForEditors(request: APIRequestContext, documentId: string, blockId: string, names: string[]) {
  await expect.poll(async () => (await blockEditors(request, documentId, blockId)).map(entry => entry.actor.name), { timeout: 30_000 }).toEqual(names);
  return blockEditors(request, documentId, blockId);
}

async function blockId(paragraph: Locator) {
  await expect(paragraph).toHaveAttribute('data-block-id', /^[A-Za-z0-9_-]+$/);
  return (await paragraph.getAttribute('data-block-id'))!;
}

async function legacyDocument(request: APIRequestContext, workspaceId: string) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)) throw new Error('Legacy reader fixtures require the disposable local database.');
  const document = await api<Content>(request, '/api/documents', 'POST', { workspaceId, title: 'Documento previo a los identificadores', markdown: 'Una **idea antigua** que sólo se consulta.' });
  const database = new Client({ connectionString: databaseUrl });
  const state = new Y.Doc();
  await database.connect();
  try {
    // Only this freshly created, unopened fixture is made equivalent to a
    // pre-feature snapshot: no block attributes and no historical attribution.
    const snapshots = await database.query<{ id: string; state: Buffer }>('select id, state from document_snapshots where document_id = $1 order by created_at desc, id desc limit 1', [document.id]);
    expect(snapshots.rowCount).toBe(1);
    Y.applyUpdate(state, snapshots.rows[0].state);
    state.transact(() => {
      for (const node of state.getXmlFragment('default').toArray()) {
        if (node instanceof Y.XmlElement) node.removeAttribute('blockId');
      }
    });
    const view = readYDocument(state);
    await database.query('update document_snapshots set state = $1, revision = $2, markdown = $3 where id = $4 and document_id = $5', [Buffer.from(Y.encodeStateAsUpdate(state)), view.revision, view.markdown, snapshots.rows[0].id, document.id]);
    await database.query('delete from document_block_editors where document_id = $1', [document.id]);
    return { ...view, id: document.id, location: url(`/app?workspace=${workspaceId}&document=${document.id}`) };
  } finally { state.destroy(); await database.end(); }
}

test('block editor details stay dismissed until the avatar is activated again', async ({ page }) => {
  const author = await register(page.context(), 'Ana, cierre del detalle', 212);
  const fixture = await createDocument(page.request);
  await page.goto(fixture.location);
  await saved(page);
  const first = editor(page).locator(':scope > p').first();
  const editedId = await blockId(first);
  await append(page, first, ' Cambio para consultar.', fixture.document.id);
  const [entry] = await waitForEditors(page.request, fixture.document.id, editedId, [author.name]);
  await toggleEditors(page, true);
  const trigger = avatar(footer(page, editedId), entry.actor);
  const detail = page.getByRole('dialog', { name: `Último cambio de ${author.name}`, exact: true });
  const preview = page.locator('[data-block-editor-preview]');

  for (const dismissal of ['outside', 'escape', 'close'] as const) await test.step(`Dismiss with ${dismissal}`, async () => {
    await trigger.click();
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('heading', { name: 'Después', exact: true })).toBeVisible();
    if (dismissal === 'outside') await page.locator('.dialog-overlay').click({ position: { x: 10, y: 10 } });
    else if (dismissal === 'escape') await page.keyboard.press('Escape');
    else await detail.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await expect(detail).not.toBeVisible();
    await expect(trigger).toBeFocused();
    // Focus restoration must not schedule the hover card's 350 ms delayed opening.
    await page.waitForTimeout(600);
    await expect(detail).not.toBeVisible();
    await expect(preview).not.toBeVisible();
  });

  await trigger.press('Enter');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).not.toBeVisible();
  await page.mouse.move(10, 10);
  await trigger.hover();
  await expect(preview).toBeVisible();
});

test('human block editors retain their order, rich change previews and identity after moves and reloads', async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const author = await register(page.context(), 'Ana, autora del bloque', 201);
  const fixture = await createDocument(page.request);
  await page.goto(fixture.location);
  await saved(page);
  const first = editor(page).locator(':scope > p').first();
  const stable = editor(page).locator(':scope > p').last();
  const editedId = await blockId(first);
  const stableId = await blockId(stable);
  const untouched = await blockEditors(page.request, fixture.document.id, stableId);
  await expectPreference(page, false);
  await expect(page.locator('.block-editors-footer')).toHaveCount(0);
  await append(page, first, ' Aportación de Ana.', fixture.document.id);
  await waitForEditors(page.request, fixture.document.id, editedId, [author.name]);
  await toggleEditors(page, true);
  await expect(footer(page, editedId)).toBeVisible();
  const quickToggle = page.getByRole('switch', { name: 'Mostrar colaboradores', exact: true });
  await expect(quickToggle).toHaveCount(0);
  await page.reload(); await saved(page);
  await expect(quickToggle).toHaveCount(0);

  const collaboratorContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const collaborator = await register(collaboratorContext, 'Bruno, segundo editor', 202);
    await api(page.request, `/api/workspaces/${fixture.workspace.id}/members`, 'POST', { email: collaborator.email, role: 'editor' });
    await acceptTestInvitation(collaboratorContext.request, collaborator.email);
    const collaboratorPage = await collaboratorContext.newPage();
    await collaboratorPage.goto(fixture.location);
    await saved(collaboratorPage);
    await expectPreference(collaboratorPage, false);
    await expect(collaboratorPage.locator('.block-editors-footer')).toHaveCount(0);
    await append(collaboratorPage, editor(collaboratorPage).locator(':scope > p').first(), ' Aportación de Bruno.', fixture.document.id);
    const history = await waitForEditors(page.request, fixture.document.id, editedId, [collaborator.name, author.name]);
    expect(history.map(entry => entry.actor.kind)).toEqual(['human', 'human']);
    expect(history.map(entry => entry.actor.key)).toEqual([`user:${collaborator.id}`, `user:${author.id}`]);
    expect(await blockEditors(page.request, fixture.document.id, stableId)).toEqual(untouched);
    await toggleEditors(collaboratorPage, true);
    await page.bringToFront();
    await expect(page.locator('.presence-list').getByTitle(collaborator.name)).toBeVisible();
    await toggleEditors(page, false);
    await expectPreference(page, false);
    await expect(page.locator('.block-editors-footer')).toHaveCount(0);
    await toggleEditors(page, true);
    await expectPreference(page, true);
    await expect(footer(page, editedId)).toBeVisible();

    const group = footer(page, editedId);
    await expect(group.locator('[data-block-editor]')).toHaveCount(2, { timeout: 30_000 });
    await expect(group.locator('[data-block-editor]').first()).toHaveAttribute('data-block-editor', history[0].actor.key);
    const latest = avatar(group, history[0].actor);
    await latest.hover();
    const preview = page.locator('[data-block-editor-preview]').filter({ hasText: collaborator.name });
    await expect(preview).toBeVisible();
    await expect(preview.getByRole('heading', { name: 'Antes', exact: true })).toBeVisible();
    await expect(preview.getByRole('heading', { name: 'Después', exact: true })).toBeVisible();
    await expect(preview.locator('.block-editor-change-content strong')).toHaveText(['idea inicial', 'idea inicial']);
    await expect(preview).toContainText('Aportación de Bruno.');
    await expect(preview).not.toContainText('**idea inicial**');
    await latest.click();
    const detail = page.getByRole('dialog', { name: `Último cambio de ${collaborator.name}`, exact: true });
    await expect(detail).toBeVisible();
    await expect(detail.locator('[contenteditable="false"]')).toHaveCount(2);
    await detail.getByRole('button', { name: 'Cerrar', exact: true }).click();

    // Moving an immutable block changes its position, not who edited its text.
    await first.click();
    await first.hover();
    await page.getByRole('button', { name: 'Mover o editar bloque', exact: true }).focus();
    await page.keyboard.press('Alt+ArrowDown');
    await saved(page);
    await expect(editor(page).locator(':scope > p').last()).toHaveAttribute('data-block-id', editedId);
    expect(await blockEditors(page.request, fixture.document.id, editedId)).toEqual(history);
    expect(await blockEditors(page.request, fixture.document.id, stableId)).toEqual(untouched);
    await page.reload();
    await saved(page);
    await expectPreference(page, true);
    await expect(editor(page).locator(':scope > p').last()).toHaveAttribute('data-block-id', editedId);
    await expect(footer(page, editedId).locator('[data-block-editor]')).toHaveCount(2);
    expect(await blockEditors(page.request, fixture.document.id, editedId)).toEqual(history);

    const other = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: fixture.workspace.id, title: 'Preferencia independiente', markdown: 'Otra página.' });
    await page.goto(url(`/app?workspace=${fixture.workspace.id}&document=${other.id}`));
    await saved(page);
    await expectPreference(page, false);
    await expect(quickToggle).toHaveCount(0);
    await page.goto(fixture.location);
    await saved(page);
    await expectPreference(page, true);
    await toggleEditors(page, false);
    await page.reload();
    await saved(page);
    await expectPreference(page, false);
    await expect(page.locator('.block-editors-footer')).toHaveCount(0);
    await collaboratorPage.reload();
    await saved(collaboratorPage);
    await expectPreference(collaboratorPage, true);
    await expect(footer(collaboratorPage, editedId)).toBeVisible();
    await collaboratorPage.screenshot({ path: info.outputPath('block-editors-human-history.png'), fullPage: true });
  } finally { await collaboratorContext.close(); }
});

test('blocks created through MCP show the agent and identify its owner in a shared workspace', async ({ page, browser, request }) => {
  const owner = await register(page.context(), 'Ana', 241);
  const workspace = await api<Workspace>(page.request, '/api/workspaces', 'POST', { name: 'Agentes ' + randomUUID() });
  const agent = await authorizeAgent(page.context(), request, workspace, 'Codex', 242);
  const document = await agent.tool<Content>('create_document', {
    workspaceId: workspace.id, title: 'Inicio de sesión con Apple',
    markdown: 'Configura el inicio de sesión con Apple.', operationId: randomUUID(),
  });
  await page.goto(url(`/app?workspace=${workspace.id}&document=${document.id}`));
  const id = await blockId(editor(page).locator(':scope > p').first());
  const [entry] = await waitForEditors(page.request, document.id, id, ['Codex']);
  expect(entry.actor).toMatchObject({ kind: 'agent', key: `agent:${agent.clientId}:${owner.id}` });
  expect(entry.actor.ownerName).toBeUndefined();
  await toggleEditors(page, true);
  const face = avatar(footer(page, id), entry.actor);
  await face.hover();
  await expect(page.getByRole('region', { name: 'Último cambio de Codex', exact: true })).toBeVisible();

  const context = await browser.newContext({ locale: 'es-ES' });
  try {
    const member = await register(context, 'Rita', 243);
    await api(page.request, `/api/workspaces/${workspace.id}/members`, 'POST', { email: member.email, role: 'reader' });
    await acceptTestInvitation(context.request, member.email);
    await page.reload();
    await face.hover();
    const preview = page.getByRole('region', { name: 'Último cambio de Codex de Ana', exact: true });
    await expect(preview.getByText('Codex de Ana actualizó este bloque.')).toBeVisible();
    const detail = await api<BlockEditDetail>(page.request, `/api/documents/${document.id}/block-edits/${entry.changeId}`);
    expect(detail.actor).toMatchObject({ kind: 'agent', name: 'Codex', ownerName: 'Ana' });
  } finally {
    await context.close();
  }
});

test('verified MCP clients join human authors, newest avatars lead and overflow exposes the remaining editors', async ({ page }, info) => {
  test.setTimeout(240_000);
  const human = await register(page.context(), 'Carla, editora humana', 203);
  const fixture = await createDocument(page.request);
  await page.goto(fixture.location);
  await saved(page);
  const first = editor(page).locator(':scope > p').first();
  const editedId = await blockId(first);
  const stableId = await blockId(editor(page).locator(':scope > p').last());
  const untouched = await blockEditors(page.request, fixture.document.id, stableId);
  await append(page, first, ' Aportación humana.', fixture.document.id);
  await waitForEditors(page.request, fixture.document.id, editedId, [human.name]);
  const transport = await apiRequest.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.204' } });
  const names = ['Codex', 'Claude', 'Gemini', 'Cursor', 'Copilot', 'OpenHands'];
  const agentKeys: string[] = [];
  try {
    for (const [index, name] of names.entries()) {
      const agent = await authorizeAgent(page.context(), transport, fixture.workspace, name, 210 + index);
      const current = await agent.tool<Content>('read_document', { id: fixture.document.id });
      await agent.tool<Content>('edit_document', {
        id: fixture.document.id, expectedRevision: current.revision,
        markdown: `Una **aportación de ${name}**.\n\nBloque estable sin cambios.`, operationId: randomUUID(),
      });
      agentKeys.unshift(`agent:${agent.clientId}:${human.id}`);
      if (index === 0) {
        await toggleEditors(page, true);
        const mixed = footer(page, editedId);
        await expect(mixed.locator('[data-block-editor]')).toHaveCount(2);
        const logo = mixed.locator('[data-block-editor]').first().locator('[data-slot="avatar-image"]');
        await expect(logo).toBeVisible();
        await expect.poll(() => logo.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
        const centers = await mixed.locator('[data-slot="avatar"]').evaluateAll(elements => elements.map(element => {
          const face = element.querySelector('[data-slot="avatar-image"], [data-slot="avatar-fallback"]')!;
          const box = face.getBoundingClientRect(); return box.y + box.height / 2;
        }));
        expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
        expect(await logo.evaluate(element => getComputedStyle(element).marginTop)).toBe('0px');
        expect(await logo.evaluate(element => getComputedStyle(element).marginBottom)).toBe('0px');
        await page.screenshot({ path: test.info().outputPath('collaborators-desktop.png') });
        await toggleEditors(page, false);
      }
    }
    const expectedNames = [...names].reverse().concat(human.name);
    const history = await waitForEditors(page.request, fixture.document.id, editedId, expectedNames);
    expect(history.map(entry => entry.actor.key)).toEqual([...agentKeys, `user:${human.id}`]);
    expect(history.map(entry => entry.actor.kind)).toEqual(['agent', 'agent', 'agent', 'agent', 'agent', 'agent', 'human']);
    expect(history.some(entry => entry.actor.name === 'Untrusted display name')).toBe(false);
    expect(await blockEditors(page.request, fixture.document.id, stableId)).toEqual(untouched);
    const latest = await api<BlockEditDetail>(page.request, `/api/documents/${fixture.document.id}/block-edits/${history[0].changeId}`);
    expect(latest).toMatchObject({ blockId: editedId, actor: history[0].actor });
    expect(latest.beforeMarkdown).toContain('**aportación de Copilot**');
    expect(latest.afterMarkdown).toContain('**aportación de OpenHands**');
    await page.bringToFront();
    await toggleEditors(page, true);
    const group = footer(page, editedId);
    await expect(group.locator('[data-block-editor]')).toHaveCount(5);
    await expect(group.locator('[data-block-editor]').first()).toHaveAttribute('data-block-editor', history[0].actor.key);
    const leading = avatar(group, history[0].actor);
    const behind = avatar(group, history[1].actor);
    const positions = await Promise.all([leading.boundingBox(), behind.boundingBox()]);
    expect(positions[0]).toBeTruthy();
    expect(positions[1]).toBeTruthy();
    expect(positions[0]!.x).toBeLessThan(positions[1]!.x);
    expect(positions[0]!.x + positions[0]!.width).toBeGreaterThan(positions[1]!.x);
    const stacking = await Promise.all([leading, behind].map(item => item.evaluate(element => Number(getComputedStyle(element).zIndex))));
    expect(stacking[0]).toBeGreaterThan(stacking[1]);
    const more = group.locator('[data-block-editors-overflow]');
    await expect(more).toHaveText('+2');
    await expect(more).toHaveAccessibleName('Ver 2 editores más de este bloque');
    await leading.hover();
    const preview = page.locator('[data-block-editor-preview]').filter({ hasText: 'OpenHands' });
    await expect(preview).toBeVisible();
    await expect(preview.locator('.block-editor-change-content strong')).toHaveText(['aportación de Copilot', 'aportación de OpenHands']);
    await expect(preview).not.toContainText('**aportación');
    await page.mouse.move(0, 0);
    await more.click();
    const overflow = page.getByRole('dialog', { name: 'Más editores del bloque', exact: true });
    await expect(overflow).toBeVisible();
    const codex = overflow.locator('.block-editor-roster-button').filter({ hasText: 'Codex' });
    await expect(codex).toBeVisible();
    await expect(overflow.locator('.block-editor-roster-button').filter({ hasText: human.name })).toBeVisible();
    await codex.click();
    await expect(codex).toHaveAttribute('aria-pressed', 'true');
    await expect(overflow.locator('.block-editor-change-content strong')).toHaveText(['idea inicial', 'aportación de Codex']);
    await overflow.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileToggle = page.getByRole('switch', { name: 'Mostrar colaboradores', exact: true });
    await expect(mobileToggle).not.toBeVisible();
    await toggleEditors(page, false); await expectPreference(page, false);
    await expect(group).not.toBeVisible();
    await toggleEditors(page, true); await expectPreference(page, true);
    expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: test.info().outputPath('collaborators-mobile.png') });

    await expect.poll(() => page.locator('#workspace-sidebar').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    await expect(group).toBeVisible();
    await expect(leading).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('block-editors-agents-mobile.png'), fullPage: true, animations: 'disabled' });
    await page.reload();
    await saved(page);
    await expect(editor(page).locator(':scope > p').first()).toHaveAttribute('data-block-id', editedId);
    await expect(footer(page, editedId).locator('[data-block-editors-overflow]')).toHaveText('+2');
    expect(await blockEditors(page.request, fixture.document.id, editedId)).toEqual(history);
    await expect.poll(() => page.locator('#workspace-sidebar').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    const mobileLeading = avatar(footer(page, editedId), history[0].actor);
    await expect(mobileLeading).toBeInViewport({ ratio: 1 });
    await mobileLeading.click();
    const mobileDetail = page.getByRole('dialog', { name: 'Último cambio de OpenHands', exact: true });
    await expect(mobileDetail).toBeVisible();
    await expect(mobileDetail.locator('.block-editor-change-content strong')).toHaveText(['aportación de Copilot', 'aportación de OpenHands']);
    await expect(mobileDetail.locator('[contenteditable="false"]')).toHaveCount(2);
    expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('block-editors-agent-change-mobile.png'), fullPage: true, animations: 'disabled' });
    await mobileDetail.getByRole('button', { name: 'Cerrar', exact: true }).click();
  } finally { await transport.dispose(); }
});

test('readers can inspect formatted block history while unrelated accounts cannot read either attribution endpoint', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const author = await register(page.context(), 'Diana, autora privada', 205);
  const fixture = await createDocument(page.request);
  await page.goto(fixture.location);
  await saved(page);
  const first = editor(page).locator(':scope > p').first();
  const editedId = await blockId(first);
  await append(page, first, ' Un cambio privado.', fixture.document.id);
  const [entry] = await waitForEditors(page.request, fixture.document.id, editedId, [author.name]);
  const readerContext = await browser.newContext({ locale: 'es-ES' });
  const outsiderContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const reader = await register(readerContext, 'Elena, lectora', 206);
    await register(outsiderContext, 'Felipe, otro espacio', 207);
    await api(page.request, `/api/workspaces/${fixture.workspace.id}/members`, 'POST', { email: reader.email, role: 'reader' });
    await acceptTestInvitation(readerContext.request, reader.email);
    expect(await blockEditors(readerContext.request, fixture.document.id, editedId)).toEqual([entry]);
    const detailPath = `/api/documents/${fixture.document.id}/block-edits/${entry.changeId}`;
    const readerDetail = await api<BlockEditDetail>(readerContext.request, detailPath);
    expect(readerDetail.afterMarkdown).toContain('Un cambio privado.');
    const readerPage = await readerContext.newPage();
    await readerPage.goto(fixture.location);
    const readonly = readerPage.getByLabel('Contenido del documento, solo lectura', { exact: true });
    await expect(readonly).toHaveAttribute('contenteditable', 'false');
    await expectPreference(readerPage, false);
    await toggleEditors(readerPage, true);
    await avatar(footer(readerPage, editedId), entry.actor).click();
    const detail = readerPage.getByRole('dialog', { name: `Último cambio de ${author.name}`, exact: true });
    await expect(detail).toBeVisible();
    const afterPreview = detail.locator('section[aria-label="Después del cambio"]');
    await expect(afterPreview.locator('strong')).toHaveText('idea inicial');
    await expect(afterPreview.locator('[contenteditable="false"]')).toHaveCount(1);
    await detail.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await expect(readerPage.getByRole('button', { name: 'Mover o editar bloque', exact: true })).toHaveCount(0);
    const before = await api<Content>(readerContext.request, `/api/documents/${fixture.document.id}`);
    const session = await api<{ token: string }>(readerContext.request, `/api/documents/${fixture.document.id}/session`, 'POST', {});
    const collaborationUrl = process.env.COLLABORATION_HTTP_URL;
    if (!collaborationUrl || !['localhost', '127.0.0.1'].includes(new URL(collaborationUrl).hostname)) throw new Error('Reader mutation checks require the disposable collaboration service.');
    const forbiddenEdit = await readerContext.request.post(`${collaborationUrl}/documents/${fixture.document.id}/edit`, {
      headers: { Authorization: `Bearer ${session.token}` },
      data: { expectedRevision: before.revision, markdown: 'Un intento de edición de la lectora.', operationId: randomUUID() },
    });
    expect(forbiddenEdit.status()).toBe(403);
    for (const path of [`/api/documents/${fixture.document.id}/block-editors`, detailPath]) {
      const response = await outsiderContext.request.get(url(path));
      expect([403, 404]).toContain(response.status());
      const body = await response.text();
      expect(body).not.toContain(author.name);
      expect(body).not.toContain('Un cambio privado.');
    }
    const after = await api<Content>(page.request, `/api/documents/${fixture.document.id}`);
    expect({ markdown: after.markdown, revision: after.revision }).toEqual({ markdown: before.markdown, revision: before.revision });
    expect(await blockEditors(page.request, fixture.document.id, editedId)).toEqual([entry]);

    // Opening a genuine legacy snapshot as a reader must not assign block IDs,
    // emit an edit, fabricate authors, or change its content revision.
    const legacy = await legacyDocument(page.request, fixture.workspace.id);
    await readerPage.goto(legacy.location);
    const legacyReader = readerPage.getByLabel('Contenido del documento, solo lectura', { exact: true });
    await expect(legacyReader).toHaveAttribute('contenteditable', 'false');
    await expect(legacyReader.locator(':scope > p')).toContainText('Una idea antigua');
    await toggleEditors(readerPage, true);
    await expect(readerPage.getByText('Los editores aparecerán debajo de cada bloque a partir de sus próximos cambios.', { exact: true })).toBeVisible();
    await expect(legacyReader.locator(':scope > p')).not.toHaveAttribute('data-block-id', /.+/);
    await expect(readerPage.locator('.block-editors-footer')).toHaveCount(0);
    const unchangedLegacy = await api<Content>(readerContext.request, `/api/documents/${legacy.id}`);
    expect({ markdown: unchangedLegacy.markdown, revision: unchangedLegacy.revision }).toEqual({ markdown: legacy.markdown, revision: legacy.revision });
    expect(await api<BlockEditorsResponse>(readerContext.request, `/api/documents/${legacy.id}/block-editors`)).toEqual({ blocks: [] });
  } finally { await Promise.all([readerContext.close(), outsiderContext.close()]); }
});
