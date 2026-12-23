import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { acceptTestInvitation, registerTestAccount, seedLegacyDocumentShare } from '../support/email-accounts';
import { authorizeAgent, rpcResult } from '../support/mcp-agent';
import type { DatabaseReceipt, DatabaseRow } from '../../packages/editor/src';
import type { DocumentTask, TaskPage } from '../../apps/web/src/lib/task-types';
import type { CommentTarget } from '../../apps/web/src/lib/comment-types';

const origin = new URL(process.env.WEB_URL!).origin;
const headers = { Origin: origin };
const identity = (name: string) => ({ name, email: randomUUID() + '@example.test', password: 'Test-' + randomUUID() });
async function post(api: APIRequestContext, path: string, data: Record<string, unknown>) {
  const response = await api.post(origin + path, { headers, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function setup(page: Page, markdown = '') {
  await registerTestAccount(page.request, identity('Mar'));
  const workspace: { id: string; name: string } = await post(page.request, '/api/workspaces', { name: 'Proyectos' });
  const doc: { id: string; revision: string } = await post(page.request, '/api/documents', { workspaceId: workspace.id, title: 'Plan de equipo', markdown });
  return { workspace, doc, url: origin + '/app?workspace=' + workspace.id + '&document=' + doc.id };
}

test('slash preview, custom properties, shared views, live OAuth edits and retries', async ({ page, request }, info) => {
  test.setTimeout(100_000);
  const { workspace, doc, url } = await setup(page);
  const agent = await authorizeAgent(page.context(), request, workspace, 'Planificador', 179);
  await page.goto(url);
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await editor.locator('p').first().click();
  await page.keyboard.type('/');
  const menu = page.getByRole('listbox', { name: 'Insertar bloque' });
  await expect(menu.getByRole('option', { name: 'Vista de tabla' })).toBeVisible();
  await menu.getByRole('option', { name: 'Vista de tablero' }).hover();
  await expect(page.locator('.slash-preview .thumb-board')).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('menu-bases-de-datos.png') });
  await page.keyboard.type('tabla');
  await page.keyboard.press('Enter');
  const db = page.getByRole('region', { name: 'Nueva base de datos', exact: true });
  await expect(db).toBeVisible();
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await expect(db.getByRole('columnheader')).toHaveCount(2);
  await expect(db.getByRole('columnheader', { name: 'Nombre' })).toBeVisible();
  await expect(db.getByRole('button', { name: 'Nueva página', exact: true })).toBeVisible();
  await db.screenshot({ animations: 'disabled', path: info.outputPath('tabla-vacia.png') });
  await db.getByRole('button', { name: 'Añadir propiedad' }).click();
  let dialog = page.getByRole('dialog', { name: 'Añadir propiedad' });
  await dialog.getByLabel('Nombre de la propiedad').fill('Puntos');
  await dialog.getByRole('button', { name: 'Número', exact: true }).click();
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(db.getByRole('columnheader', { name: 'Puntos' })).toBeVisible();
  await db.getByRole('button', { name: 'Añadir propiedad' }).click();
  await dialog.getByRole('button', { name: 'Estado', exact: true }).click();
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(db.getByRole('columnheader', { name: 'Estado' })).toBeVisible();
  await db.getByRole('button', { name: 'Nuevo registro' }).click();
  dialog = page.getByRole('dialog', { name: 'Nuevo registro' });
  await dialog.getByLabel('Nombre del registro').fill('Preparar propuesta');
  await dialog.getByLabel('Estado').selectOption('En curso');
  await dialog.getByLabel('Puntos').fill('8');
  await dialog.getByLabel('Notas').fill('Revisar con diseño');
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(db.getByText('Preparar propuesta', { exact: true })).toBeVisible();
  await db.getByRole('button', { name: 'Puntos · Preparar propuesta · 8' }).click();
  await db.getByRole('spinbutton', { name: 'Puntos' }).fill('13');
  await db.getByRole('button', { name: 'Guardar celda' }).click();
  await expect(db.getByRole('button', { name: 'Puntos · Preparar propuesta · 13' })).toBeVisible();
  await db.getByRole('button', { name: 'Añadir vista' }).click();
  dialog = page.getByRole('dialog', { name: 'Añadir vista' });
  await dialog.getByRole('button', { name: 'Tablero', exact: true }).click();
  await dialog.getByLabel('Nombre de la vista').fill('En marcha');
  const statusId = (await dialog.getByLabel('Filtrar por').selectOption({ label: 'Estado' }))[0]!;
  await dialog.getByLabel('Valor del filtro').selectOption('En curso');
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(db.getByRole('button', { name: 'En marcha', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(db.locator('.db-lane').filter({ hasText: 'Preparar propuesta' })).toContainText('En curso');

  const list = await agent.tool<{ databases: { blockId: string }[] }>('read_database', { id: doc.id });
  const blockId = list.databases[0].blockId;
  const state = await agent.tool<{ hash: string; rows: DatabaseRow[]; views: { id: string; name: string }[] }>('read_database', { id: doc.id, blockId });
  expect(state.rows[0]).toMatchObject({ title: 'Preparar propuesta', notes: 'Revisar con diseño' });
  const args = { id: doc.id, blockId, expectedHash: state.hash, operationId: randomUUID(), changes: [
    { op: 'put_row', row: { id: 'publicar', title: 'Publicar guía', values: { [statusId]: 'Pendiente' } } },
  ] };
  const changed = await agent.tool<DatabaseReceipt>('update_database', args);
  expect(await agent.tool('update_database', args)).toEqual(changed);
  const stale = await rpcResult(await agent.call('update_database', { ...args, operationId: randomUUID() }));
  expect(stale.result?.isError).toBe(true);
  const filtered = await agent.tool<{ rows: DatabaseRow[] }>('read_database', { id: doc.id, blockId, viewId: state.views.find(v => v.name === 'En marcha')!.id });
  expect(filtered.rows.map(r => r.title)).toEqual(['Preparar propuesta']);
  await expect(db.getByText('Publicar guía', { exact: true })).toHaveCount(0);
  await db.locator('.db-card').filter({ hasText: 'Preparar propuesta' }).dragTo(db.getByRole('region', { name: 'Completada', exact: true }));
  await expect(db.locator('.db-card')).toHaveCount(0);
  await db.getByRole('button', { name: 'Tabla', exact: true }).click();
  await expect(db.getByText('Publicar guía', { exact: true })).toBeVisible();
  await page.reload();
  await expect(db.getByText('Publicar guía', { exact: true })).toBeVisible();
  await db.getByRole('button', { name: 'Preparar propuesta', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('Puntos')).toHaveValue('13');
  await expect(page.getByRole('dialog').getByLabel('Estado')).toHaveValue('Completada');
});

test('editing a database beside a highlighted code block keeps the property dialog open on mobile', async ({ page }) => {
  const { url } = await setup(page, ['Catálogo', '', '```py', 'def saludo():', '    return "hola"', '```'].join('\n'));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(url);
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await expect(editor.locator('.hljs-keyword').first()).toHaveText('def');
  await editor.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/tabla');
  await page.keyboard.press('Enter');
  const db = page.getByRole('region', { name: 'Nueva base de datos', exact: true });
  await expect(db).toBeVisible();
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await db.getByRole('button', { name: 'Añadir propiedad' }).click();
  const dialog = page.getByRole('dialog', { name: 'Añadir propiedad' });
  await dialog.getByLabel('Nombre de la propiedad').fill('Autor');
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  const author = db.getByRole('columnheader', { name: 'Autor' });
  await expect(author).toBeVisible();
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect(author).toBeVisible();
  await expect(editor.locator('.hljs-keyword').first()).toHaveText('def');
});

test('a blank database supports keyboard entry, contacts, multiple choices and per-view columns on mobile', async ({ page }, info) => {
  test.setTimeout(100_000);
  const { url } = await setup(page);
  await page.setViewportSize({ width: 360, height: 790 });
  await page.goto(url);
  await page.getByLabel('Contenido del documento', { exact: true }).locator('p').first().click();
  await page.keyboard.type('/database');
  await page.keyboard.press('Enter');
  const db = page.getByRole('region', { name: 'Nueva base de datos' });
  const button = (name: string) => db.getByRole('button', { name, exact: true });
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await expect(button('Nueva página')).toBeVisible();
  await db.screenshot({ animations: 'disabled', path: info.outputPath('tabla-movil-vacia.png') });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true);
  await button('Nueva página').click();
  const input = db.getByRole('textbox', { name: 'Nombre del registro' });
  await input.fill('Borrador');
  await input.press('Escape');
  await expect(db.getByText('Borrador')).toHaveCount(0);
  for (const title of ['Café', 'Agua']) {
    await button('Nueva página').click();
    await input.fill(title);
    await input.press('Enter');
    await expect(button(title)).toBeVisible();
  }
  await button('Renombrar Agua').click();
  await db.getByRole('textbox', { name: 'Nombre' }).fill('Agua mineral');
  await button('Guardar celda').click();
  await expect(button('Agua mineral')).toBeVisible();
  await button('Buscar registros').click();
  const search = db.getByRole('searchbox');
  await search.fill('cafe');
  await expect(button('Café')).toBeVisible();
  await expect(button('Agua mineral')).toHaveCount(0);
  await search.press('Escape');
  const form = page.getByRole('dialog', { name: 'Añadir propiedad' });
  for (const type of ['Selección múltiple', 'Casilla', 'URL']) {
    await button('Añadir propiedad').click();
    await form.getByRole('button', { name: type, exact: true }).click();
    if (type === 'Selección múltiple') await form.getByLabel('Opciones, una por línea').fill('Frío\nCaliente');
    await form.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(db.getByRole('columnheader', { name: type })).toBeVisible();
  }
  await db.getByRole('button', { name: /Selección múltiple · Café/ }).click();
  await db.getByLabel('Frío').check();
  await db.getByLabel('Caliente').check();
  await button('Guardar celda').click();
  await expect(db.getByRole('button', { name: /Café · Frío, Caliente/ })).toBeVisible();
  await db.getByRole('button', { name: /Casilla · Café/ }).click();
  await expect(db.getByRole('button', { name: /Casilla · Café · Sí/ })).toBeVisible();
  await db.getByRole('button', { name: /URL · Café/ }).click();
  await db.getByLabel('URL', { exact: true }).fill('https://example.org');
  await button('Guardar celda').click();
  await expect(db.getByRole('link', { name: /example.org/ })).toHaveAttribute('href', 'https://example.org');
  await button('URL').click();
  await page.getByRole('menuitem', { name: 'Ocultar en esta vista' }).click();
  await expect(button('URL')).toHaveCount(0);
  await button('Nombre').click();
  await page.getByRole('menuitem', { name: 'Orden ascendente' }).click();
  await expect(db.locator('tbody tr').first()).toContainText('Agua mineral');
  expect(await fits()).toBe(true);
  await db.screenshot({ animations: 'disabled', path: info.outputPath('tabla-movil.png') });
  await button('Añadir vista').click();
  const view = page.getByRole('dialog', { name: 'Añadir vista' });
  await view.getByRole('button', { name: 'Calendario' }).click();
  await view.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(db.locator('.db-add-day').first()).toBeAttached();
  await button('Tabla').click();
  await page.reload();
  await expect(button('URL')).toHaveCount(0);
  await expect(button('Fecha')).toBeVisible();
  await expect(db.getByRole('button', { name: /Café · Frío, Caliente/ })).toBeVisible();
  await button('Ampliar base de datos').click();
  await expect(page.getByRole('dialog', { name: 'Nueva base de datos' })).toBeVisible();
  expect(await fits()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('spreadsheet import previews new fields, persists column changes and rejects incompatible data atomically', async ({ page }) => {
  const { url } = await setup(page);
  await page.goto(url);
  await page.getByLabel('Contenido del documento', { exact: true }).locator('p').first().click();
  await page.keyboard.type('/tabla');
  await page.keyboard.press('Enter');
  const db = page.getByRole('region', { name: 'Nueva base de datos' });
  const button = (name: string) => db.getByRole('button', { name, exact: true });
  const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
  const form = page.getByRole('dialog', { name: 'Importar datos' });
  await expect(button('Nueva página')).toBeVisible();
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await button('Opciones de la base').click();
  await menu('Importar datos').click();
  await form.getByLabel('Archivo CSV o TSV').setInputFiles({
    name: 'obras.csv', mimeType: 'text/csv', buffer: Buffer.from('Libro,Autor,Idioma\n"El amor, el mar",Quignard,Francés\nPiranesi,Clarke,Inglés'),
  });
  await form.getByRole('button', { name: 'Revisar datos' }).click();
  await expect(form.getByRole('cell', { name: 'El amor, el mar' })).toBeVisible();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(0);
  await form.getByRole('button', { name: 'Importar', exact: true }).click();
  await expect(button('Libro')).toBeVisible();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(2);
  await button('Autor').click();
  await menu('Mover a la derecha').click();
  await expect(db.getByRole('columnheader').nth(1)).toHaveText('Idioma');
  const handle = db.getByRole('separator', { name: 'Ajustar ancho de Idioma' });
  await handle.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '160');
  await page.reload();
  await expect(handle).toHaveAttribute('aria-valuenow', '160');
  await expect(db.getByRole('columnheader').nth(1)).toHaveText('Idioma');
  await button('Nueva página').focus();
  await expect(page.locator('.editor-toolbar')).toBeHidden();
  await button('Añadir propiedad').click();
  const field = page.getByRole('dialog', { name: 'Añadir propiedad' });
  await field.getByRole('button', { name: 'Número', exact: true }).click();
  await field.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(button('Número')).toBeVisible();
  await expect(field).toBeHidden();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.evaluate(() => navigator.clipboard.writeText('Ficciones\tEspañol\tBorges\t7\nEmma\tInglés\tAusten\terror'));
  await button('Nueva página').click();
  await db.getByRole('textbox', { name: 'Nombre del registro' }).press('ControlOrMeta+v');
  await form.getByRole('button', { name: 'Revisar datos' }).click();
  await expect(form.getByRole('alert')).toHaveText('Revisa «Número» en la fila 2.');
  await expect(page.locator('.db-table tbody tr')).toHaveCount(2);
  await form.getByLabel('Pegar desde una hoja de cálculo').fill('Ficciones\tEspañol\tBorges\t7\nEmma\tInglés\tAusten\t8');
  await form.getByRole('button', { name: 'Revisar datos' }).click();
  await form.getByRole('button', { name: 'Importar', exact: true }).click();
  await expect(button('Autor · Ficciones · Borges')).toBeVisible();
  await expect(button('Número · Emma · 8')).toBeVisible();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(4);
  await button('Nueva base de datos').click();
  const name = db.getByLabel('Nombre de la base de datos', { exact: true });
  await name.fill('Catálogo de libros');
  await name.press('Enter');
  await expect(page.getByRole('region', { name: 'Catálogo de libros' })).toBeVisible();
});

test('a board starts unclassified and can create a page in a user-defined group', async ({ page }) => {
  const { url } = await setup(page);
  await page.goto(url);
  await page.getByLabel('Contenido del documento', { exact: true }).locator('p').first().click();
  await page.keyboard.type('/tablero');
  await page.keyboard.press('Enter');
  const db = page.getByRole('region', { name: 'Nueva base de datos' });
  await expect(db.locator('.db-lane-title')).toContainText('Sin grupo');
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
  await db.getByRole('button', { name: 'Añadir grupo' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nombre del grupo').fill('Viajes');
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await db.getByRole('button', { name: 'Nueva página en Viajes' }).click();
  await expect(dialog.getByLabel('Grupo')).toHaveValue('Viajes');
  await dialog.getByLabel('Nombre del registro').fill('Ruta del norte');
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(db.getByRole('region', { name: 'Viajes' })).toContainText('Ruta del norte');
});

test('an agent creates a sprint and two assignees can track the same page task', async ({ browser, page, request }, info) => {
  test.setTimeout(100_000);
  const { workspace, doc, url } = await setup(page);
  const reader = await browser.newContext({ locale: 'es-ES', viewport: { width: 390, height: 844 } });
  try {
    const user = identity('Rita');
    await registerTestAccount(reader.request, user);
    await post(page.request, '/api/workspaces/' + workspace.id + '/invitations', { email: user.email, role: 'viewer' });
    await acceptTestInvitation(reader.request, user.email);
    const agent = await authorizeAgent(page.context(), request, workspace, 'Planificador', 180);
    const input = { id: doc.id, operationId: randomUUID(), expectedRevision: doc.revision, name: 'Sprint de edición', source: 'tasks' };
    const created = await agent.tool<DatabaseReceipt>('create_database', input);
    expect(await agent.tool('create_database', input)).toEqual(created);
    await page.goto(url);
    const db = page.getByRole('region', { name: 'Sprint de edición' });
    await db.getByRole('button', { name: 'Nueva tarea' }).click();
    const form = page.getByRole('dialog', { name: 'Nueva tarea' });
    await form.getByLabel('Tarea', { exact: true }).fill('Corregir el prólogo');
    const people = form.getByRole('combobox', { name: 'Responsables' });
    for (const name of ['Rita', 'Planificador']) {
      await people.fill(name);
      await form.getByRole('option', { name: new RegExp(name) }).click();
    }
    await form.getByRole('button', { name: 'Crear tarea' }).click();
    await expect(db.locator('.db-lane').filter({ hasText: 'Corregir el prólogo' })).toContainText('Pendiente');
    const tasks = await agent.tool<TaskPage<DocumentTask>>('list_document_tasks', { documentId: doc.id, blockId: created.blockId });
    expect(tasks.items[0].assignees.map(person => person.name).sort()).toEqual(['Planificador', 'Rita']);
    const personal = await agent.tool<TaskPage<DocumentTask>>('list_my_tasks', { workspaceId: workspace.id });
    expect(personal.items.map(task => task.id)).toContain(tasks.items[0].id);
    const mobile = await reader.newPage();
    await mobile.goto(url);
    const sprint = mobile.getByRole('region', { name: 'Sprint de edición' });
    await expect(sprint.getByRole('button', { name: 'Nueva tarea' })).toHaveCount(0);
    await sprint.getByRole('button', { name: /Corregir el prólogo/ }).click();
    const detail = mobile.getByRole('dialog', { name: 'Detalle de la tarea' });
    await detail.getByRole('button', { name: 'Configuración avanzada' }).click();
    await detail.getByRole('combobox', { name: 'Estado' }).click();
    await mobile.getByRole('option', { name: 'En curso', exact: true }).click();
    await detail.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(sprint.locator('.db-lane').filter({ hasText: 'Corregir el prólogo' })).toContainText('En curso');
    const denied = await reader.request.patch(origin + '/api/documents/' + doc.id + '/databases/' + created.blockId, { headers, data: {
      expectedHash: created.hash, operationId: randomUUID(), changes: [{ op: 'rename', name: 'Otra' }],
    } });
    expect(denied.status()).toBe(403);
    const exported = await agent.tool<{ markdown: string }>('read_document', { id: doc.id });
    expect(exported.markdown).toContain('Sprint de edición');
    expect(exported.markdown).not.toContain('Corregir el prólogo');
    await expect(mobile.getByRole('button', { name: 'Abrir navegación' })).toHaveAccessibleDescription('Notificaciones (1 sin leer)');
    await mobile.screenshot({ animations: 'disabled', path: info.outputPath('sprint-movil.png') });
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    const landing = await post(page.request, '/api/documents', { workspaceId: workspace.id, title: 'Inicio del equipo' });
    await post(page.request, '/api/documents/' + landing.id + '/databases', { name: 'Sprint en inicio', expectedRevision: landing.revision, operationId: randomUUID(), link: { documentId: doc.id, blockId: created.blockId, viewId: 'table' } });
    await mobile.goto(origin + '/app?workspace=' + workspace.id + '&document=' + landing.id);
    const embedded = mobile.getByRole('region', { name: 'Sprint en inicio' });
    await expect(embedded.getByRole('button', { name: 'Corregir el prólogo', exact: true })).toBeVisible();
    await embedded.getByRole('button', { name: /Estado.*Corregir el prólogo/ }).click();
    await embedded.getByRole('combobox', { name: 'Estado' }).selectOption('done');
    await embedded.getByRole('button', { name: 'Guardar celda' }).click();
    await expect.poll(async () => (await (await reader.request.get(origin + '/api/documents/' + doc.id + '/tasks/' + tasks.items[0].id)).json()).status).toBe('done');

    const editor = page.getByLabel('Contenido del documento', { exact: true });
    await editor.locator(':scope > p').first().click();
    await page.keyboard.type('/sprint');
    await expect(page.getByRole('option', { name: 'Seguimiento de sprint' })).toBeVisible();
    await page.keyboard.press('Enter');
    const second = page.getByRole('region', { name: 'Sprint', exact: true });
    await expect(second).toBeVisible();
    await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'saved');
    const found = await agent.tool<{ databases: { blockId: string; name: string }[] }>('read_database', { id: doc.id });
    const nextSprint = found.databases.find(item => item.name === 'Sprint')!;
    const directory = await agent.tool<{ items: CommentTarget[] }>('list_comment_mention_targets', { documentId: doc.id, query: '' });
    const assignees = directory.items.filter(person => person.kind === 'human' && ['Mar', 'Rita'].includes(person.name));
    expect(assignees).toHaveLength(2);
    await agent.tool('create_task', { documentId: doc.id, blockId: nextSprint.blockId, id: randomUUID(), title: 'Revisión editorial', assigneeKeys: assignees.map(person => person.key) });
    await page.reload();
    const card = second.getByRole('button', { name: /Revisión editorial/ });
    await expect(card).toContainText('Mar');
    await expect(card).toContainText('Rita');
    await expect(db.getByText('Revisión editorial')).toHaveCount(0);
  } finally { await reader.close(); }
});

test('the same records open in all eight layouts, including chart drilldown and date ranges', async ({ page, request, browser }, info) => {
  const { workspace, doc, url } = await setup(page);
  const agent = await authorizeAgent(page.context(), request, workspace, 'Organizador', 181);
  const date = await page.evaluate(() => {
    const d = new Date();
    return String(d.getFullYear()) + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-10';
  });
  const end = date.slice(0, 8) + '18';
  const layouts = ['table', 'board', 'gallery', 'list', 'feed', 'dashboard', 'calendar', 'timeline'];
  await agent.tool('create_database', { id: doc.id, expectedRevision: doc.revision, operationId: randomUUID(), name: 'Lanzamientos',
    properties: [{ id: 'inicio', type: 'date', name: 'Inicio' }, { id: 'fin', type: 'date', name: 'Fin' }, { id: 'fase', type: 'select', name: 'Fase', options: ['Diseño', 'Entrega'] }],
    views: layouts.map(layout => ({ id: layout, layout, name: layout, ...(layout === 'table' && { groupBy: 'fase' }), ...(layout === 'timeline' && { dateBy: 'inicio', endDateBy: 'fin' }) })),
    rows: [{ id: 'portada', title: 'Diseñar portada', values: { inicio: date, fin: end, fase: 'Diseño' }, notes: 'Versión impresa' },
      { id: 'imprenta', title: 'Enviar a imprenta', values: { fase: 'Entrega' } }] });
  await page.goto(url);
  const db = page.getByRole('region', { name: 'Lanzamientos' });
  for (const layout of layouts) {
    await db.getByRole('button', { name: layout, exact: true }).click();
    if (layout === 'table') {
      await expect(db.getByRole('rowheader')).toHaveText(['Diseño', 'Entrega']);
      await expect(db.getByRole('rowgroup').filter({ has: page.getByRole('rowheader', { name: 'Diseño' }) })).toContainText('Diseñar portada');
    }
    if (layout === 'dashboard') {
      await expect(db.locator('.db-total strong')).toHaveText('2');
      await db.getByRole('button', { name: /Diseño.*1/ }).click();
    }
    const item = db.getByRole('button', { name: /^Diseñar portada/ }).first();
    await expect(item).toBeVisible();
    if (layout === 'gallery' || layout === 'feed') await expect(item).toContainText('Versión impresa');
    if (layout === 'calendar') {
      await expect(db.locator('.db-day').filter({ hasText: 'Diseñar portada' }).locator('time')).toHaveAttribute('datetime', date);
      await db.getByRole('button', { name: 'Mes siguiente' }).click();
      await expect(item).toHaveCount(0);
      await db.getByRole('button', { name: 'Mes anterior' }).click();
    }
    if (layout === 'timeline') {
      await expect(item).toContainText('18');
      await expect(db.getByRole('button', { name: /Enviar a imprenta/ })).toContainText('Sin fecha');
      await db.screenshot({ animations: 'disabled', path: info.outputPath('cronologia.png') });
    }
    await item.click();
    await expect(page.getByRole('dialog').getByLabel('Nombre del registro')).toHaveValue('Diseñar portada');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();
  }
  const published = await page.request.patch(origin + '/api/documents/' + doc.id + '/publication', { headers, data: { mode: 'public' } });
  expect(published.ok()).toBe(true);
  const guest = await browser.newContext({ locale: 'en-US' });
  try {
    const guide = await guest.newPage();
    const errors: string[] = [];
    guide.on('pageerror', error => errors.push(error.message));
    await guide.goto(origin + '/help/' + workspace.id + '/docs/' + doc.id);
    const publicDb = guide.getByRole('region', { name: 'Lanzamientos' });
    const englishDate = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(date + 'T12:00:00'));
    await expect(publicDb.getByRole('button', { name: 'Inicio · Diseñar portada · ' + englishDate })).toBeVisible();
    await expect(publicDb.getByRole('button', { name: 'New record' })).toHaveCount(0);
    await publicDb.getByRole('button', { name: 'calendar', exact: true }).click();
    await publicDb.getByRole('button', { name: 'Diseñar portada' }).click();
    await expect(guide.getByRole('dialog').getByLabel('Record name')).toBeDisabled();
    await expect(guide.getByRole('dialog').getByLabel('Notes')).toHaveValue('Versión impresa');
    expect(errors).toEqual([]);
  } finally { await guest.close(); }
});

test('related budgets, linked edits, calendar templates and civil-date filters survive reopening', async ({ page, browser }, info) => {
  test.setTimeout(110_000);
  const { workspace, doc: home } = await setup(page);
  const api = page.request;
  const createPage = (title: string) => post(api, '/api/documents', { workspaceId: workspace.id, title });
  const finance = await createPage('Movimientos'), budget = await createPage('Presupuestos');
  const funds = { documentId: finance.id, blockId: randomUUID() }, budgets = { documentId: budget.id, blockId: randomUUID() };
  const formats = await api.patch(origin + '/api/workspaces/' + workspace.id + '/formats', { headers, data: { locale: 'es-MX', timeZone: 'America/Mexico_City', weekStart: 1, currency: 'MXN', savings: 'transfer' } });
  expect(formats.ok()).toBe(true);
  const source = await post(api, '/api/documents/' + finance.id + '/databases', {
    name:'Movimientos', expectedRevision: finance.revision, operationId: funds.blockId,
    properties:[{id:'amount',name:'Importe',type:'number',format:'currency'},{id:'category',name:'Categoría',type:'select',options:['Alimentación','Servicios']},
      {id:'date',name:'Fecha',type:'date'}, {id:'budget',name:'Presupuesto',type:'relation',relation:budgets}],
    rows:[{id:'a',title:'Compra del sábado',values:{amount:850,category:'Alimentación',date:'2026-11-28',budget:{records:['food']}}},
      {id:'b',title:'Compra del domingo',values:{amount:420,category:'Alimentación',date:'2026-11-29',budget:{records:['food']}}}],
    templates:[{id:'franklin',name:'Franklin',blocks:[{id:'pregunta',type:'prompt',text:'¿Qué bien haré hoy?'}],notes:'05–07 · ¿Qué bien haré hoy?\n08–11\n12–13\n14–17\n18–21 · Examen de la noche',values:{},dateProperty:'date'}],defaultTemplate:'franklin',
    views:[{id:'today',name:'Hoy',layout:'table',filters:[{property:'date',operator:'period',value:'today'}]},
      {id:'chart',name:'Gastos por categoría',layout:'dashboard',groupBy:'category',measure:{operation:'sum',field:'amount',hideZero:true}},
      {id:'cal',name:'Calendario',layout:'calendar',dateBy:'date'}],
  });
  await post(api, '/api/documents/' + budget.id + '/databases', { name:'Presupuestos',expectedRevision:budget.revision,operationId:budgets.blockId,
    properties:[{id:'limit',name:'Asignado',type:'number',format:'currency'},{id:'purchases',name:'Compras',type:'relation',relation:{...funds,inverseOf:'budget'}},
      {id:'spent',name:'Gastado',type:'rollup',format:'currency',rollup:{relation:'purchases',field:'amount',operation:'sum'}},
      {id:'left',name:'Restante',type:'formula',format:'currency',formula:{op:'subtract',fields:['limit','spent']}}],
    rows:[{id:'food',title:'Alimentación',values:{limit:4500}}],views:[{id:'summary',layout:'table',name:'Saldo mensual'}] });
  await post(api, '/api/documents/' + home.id + '/databases', { name:'Saldo en inicio',expectedRevision:home.revision,operationId:randomUUID(),link:{...budgets,viewId:'summary'} });
  const url = (id: string, suffix = '') => origin + '/app?workspace=' + workspace.id + '&document=' + id + suffix;
  await page.goto(url(home.id));
  const dashboard = page.getByRole('region', { name:'Saldo en inicio' });
  await expect(dashboard.getByRole('button',{name:/Restante .*Alimentación · .*3,230/})).toBeVisible();
  const editor = await page.context().newPage();
  await editor.goto(url(finance.id, '&db=' + source.blockId + '&dbView=chart'));
  const chart = editor.getByRole('region', { name:'Movimientos' });
  await chart.getByRole('button',{name:/Alimentación.*1,270/}).click();
  await chart.getByRole('button',{name:'Compra del sábado'}).click();
  const sheet = editor.getByRole('dialog', {name:'Detalle del registro'});
  await sheet.getByLabel('Importe', {exact:true}).fill('900');
  await sheet.getByRole('button',{name:'Guardar',exact:true}).click();
  await expect(dashboard.getByRole('button',{name:/Restante .*Alimentación · .*3,180/})).toBeVisible({timeout:20000});
  await dashboard.getByRole('button',{name:/Gastado .*Alimentación · .*1,320/}).click();
  const details = page.getByRole('dialog', {name:'Detalle del registro'});
  await expect(details.getByRole('link', {name:'Compra del sábado'}).first()).toHaveAttribute('href', /record=a/);
  await details.getByRole('button', {name:'Abrir a pantalla completa'}).click();
  await expect(page).toHaveURL(/recordMode=page/);
  await details.getByRole('button', {name:'Volver a la ficha lateral'}).click();
  await expect(page).not.toHaveURL(/recordMode=page/);
  await page.keyboard.press('Escape');
  // Start an hour before Mexico City midnight. Only fastForward crosses the civil date.
  await page.clock.install({ time: new Date('2026-11-29T05:00:00Z') });
  await page.goto(url(finance.id,'&db=' + funds.blockId + '&dbView=today'));
  await expect(page.getByRole('button',{name:'Compra del sábado',exact:true})).toBeVisible();
  await page.clock.fastForward(60 * 60_000 + 1_000);
  await expect(page.getByRole('button',{name:'Compra del domingo',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Compra del sábado',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Calendario',exact:true}).click();
  await page.getByRole('button',{name:'Añadir registro el 2026-11-30'}).click();
  const newRecord = page.getByRole('dialog',{name:'Nuevo registro'});
  await expect(newRecord.getByLabel('Fecha', {exact:true})).toHaveValue('2026-11-30');
  await expect(newRecord.getByLabel('Notas')).toHaveValue(/Examen de la noche/);
  await expect(newRecord.getByLabel('¿Qué bien haré hoy?',{exact:true})).toHaveValue('');
  await page.keyboard.press('Escape');
  await page.goto(url(finance.id,'&db=' + funds.blockId + '&dbView=chart&record=b'));
  await expect(page.getByRole('dialog').getByLabel('Nombre del registro')).toHaveValue('Compra del domingo');
  await page.keyboard.press('Escape');
  await page.screenshot({path:info.outputPath('grafica-vinculada.png'),animations:'disabled'});

  const guest = await browser.newContext({locale:'es-MX'});
  try {
    const reader = identity('Lector'); await registerTestAccount(guest.request, reader);
    await seedLegacyDocumentShare(budget.id, reader.email, 'reader');
    const res = await guest.request.get(origin + '/api/documents/' + budget.id + '/databases/' + budgets.blockId);
    expect(res.ok()).toBe(true);
    const projection = await res.json();
    expect(projection.cells.food.left.state).toBe('unavailable');
    expect(JSON.stringify(projection)).not.toContain('Compra del sábado');
    expect(projection.rows[0].values.left).toBeUndefined();
    await seedLegacyDocumentShare(home.id, reader.email, 'viewer');
    await seedLegacyDocumentShare(finance.id, reader.email, 'viewer');
    const financeApi = origin + '/api/documents/' + finance.id + '/databases/' + funds.blockId;
    expect((await guest.request.get(financeApi)).status()).toBe(403);
    const rendered = await (await guest.request.get(financeApi + '?display=1')).json();
    expect(rendered.database.templates).toBeUndefined();
    expect(rendered.hash).toBe('');
    const readOnly = await guest.newPage();
    await readOnly.goto(url(home.id));
    const embedded = readOnly.getByRole('region', { name: 'Saldo en inicio' });
    await expect(embedded.getByRole('button', {name:/Restante .*Alimentación · .*3,180/})).toBeVisible();
    await expect(embedded.getByRole('button', {name:'Nuevo registro'})).toHaveCount(0);
  } finally { await guest.close(); }
  const another = await createPage('Página de vistas');
  await page.goto(url(another.id));
  await page.getByLabel('Contenido del documento', {exact:true}).locator('p').first().click();
  await page.keyboard.type('/enlazada');
  await page.getByRole('option', {name:'Vista enlazada'}).click();
  await page.getByRole('button', {name:'Elegir la vista de origen'}).click();
  const picker = page.getByRole('dialog', {name:'Enlazar una vista existente'});
  await picker.getByLabel('Página de origen').selectOption(budget.id);
  await picker.getByLabel('Base de origen').selectOption(budgets.blockId);
  await picker.getByLabel('Vista de origen').selectOption('summary');
  await picker.getByRole('button', {name:'Insertar vista'}).click();
  await expect(page.getByRole('region', {name:'Saldo mensual'})).toContainText('3,180');
});
