import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { acceptTestInvitation, registerTestAccount } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Settings E2E tests require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
type Workspace = { id: string; name: string; role: 'admin' | 'editor' | 'reader' };

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

async function register(request: APIRequestContext, label: string) {
  const suffix = randomUUID();
  const identity = { name: `Configuración ${label} ${suffix.slice(0, 8)}`, email: `settings-${suffix}@example.test`, password: `Settings-${suffix}!` };
  const account = await registerTestAccount(request, identity);
  return { ...identity, id: account.user.id };
}

async function settings(page: Page, workspaceId: string, tab: "Perfil" | "Zona de peligro" = "Zona de peligro") {
  await page.goto(url(`/app?workspace=${workspaceId}&view=all`));
  await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBe('settings');
  await expect(page.getByRole('tabpanel', { name: 'Preferencias', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: tab, exact: true }).click();
}

test.beforeEach(async ({ context }, info) => {
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': `192.0.2.${1 + (info.line + info.retry * 20) % 250}` });
});

test('profile and notification settings support keyboard and mobile navigation', async ({ page }, info) => {
  const account = await register(page.request, 'perfil');
  const [workspace] = await api<Workspace[]>(page.request, '/api/workspaces');
  await settings(page, workspace.id, 'Perfil');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Tu nombre', { exact: true })).toHaveValue(account.name);
  await expect(page.getByLabel('Contraseña actual', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Nueva contraseña', { exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel')).toHaveCount(1);
  await expect(page.getByRole('tab', { name: 'Perfil', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Asistentes IA', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tabpanel', { name: 'Notificaciones', exact: true })).not.toBeVisible();
  await page.getByRole('tab', { name: 'Perfil', exact: true }).press('ArrowDown');
  await expect(page.getByRole('tab', { name: 'Notificaciones', exact: true })).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Notificaciones', exact: true })).toBeVisible();
  await expect(page.getByLabel('Tu nombre', { exact: true })).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Zona de peligro', exact: true })).not.toBeVisible();
  await page.getByRole('tab', { name: 'Perfil', exact: true }).click();

  const newName = `Perfil actualizado ${randomUUID().slice(0, 8)}`;
  await page.getByLabel('Tu nombre', { exact: true }).fill(newName);
  await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
  await expect.poll(async () => (await api<{ user: { name: string } }>(page.request, '/api/auth/get-session')).user.name).toBe(newName);
  await expect(page.getByRole('heading', { name: 'Perfil', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Tu nombre', { exact: true })).toHaveValue(newName);

  await page.getByRole('tab', { name: 'Zona de peligro', exact: true }).click();
  await expect(page.getByRole('tabpanel')).toHaveCount(1);
  await expect(page.getByLabel('Tu nombre', { exact: true })).not.toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Notificaciones', exact: true })).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Eliminar cuenta', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Eliminar cuenta', exact: true });
  await expect(confirmation.getByLabel(`Escribe «${newName}» para confirmar`, { exact: true })).toBeVisible();
  await expect(confirmation.getByRole('button', { name: 'Eliminar mi cuenta', exact: true })).toBeDisabled();
  await confirmation.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(confirmation).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Eliminar cuenta', exact: true })).toBeFocused();
  await page.screenshot({ path: info.outputPath('settings-mobile.png'), fullPage: true });
});

test('switching settings reuses the workspace chrome and restores the open document and tree', async ({ page }) => {
  await register(page.request, 'navegación');
  const [workspace] = await api<Workspace[]>(page.request, '/api/workspaces');
  const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Lecturas', kind: 'folder' });
  const doc = await api<{ id: string }>(page.request, '/api/documents', 'POST', {
    workspaceId: workspace.id, parentId: folder.id, title: 'Notas de lectura', markdown: 'La página que estaba leyendo.',
  });
  const start = url('/app?workspace=' + workspace.id + '&document=' + doc.id);
  await page.goto(start);
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('La página que estaba leyendo.');
  await page.getByRole('button', { name: 'Contraer Lecturas', exact: true }).click();
  const resize = page.getByRole('separator', { name: 'Ancho de la barra lateral' });
  await resize.press('Shift+ArrowRight');
  const width = await resize.getAttribute('aria-valuenow');
  const original = await page.evaluateHandle(() => Object.fromEntries([
    '.sidebar', '.workspace-switcher', '.sidebar-account', '.workspace-header', '.breadcrumb', '.header-end',
  ].map(selector => [selector, document.querySelector(selector)])));
  async function expectSameChrome() {
    expect(await original.evaluate(elements => Object.entries(elements).every(([selector, element]) =>
      element !== null && element === document.querySelector(selector)))).toBe(true);
    await expect(resize).toHaveAttribute('aria-valuenow', width!);
    await expect(page.getByRole('main')).toHaveCount(1);
  }
  await page.getByRole('button', { name: 'Abrir configuración' }).click();
  await page.getByRole('tab', { name: 'Perfil', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Perfil' })).toBeVisible();
  await expectSameChrome();
  await page.getByRole('button', { name: 'Volver al espacio' }).click();
  await expect(page).toHaveURL(start);
  await expect(page.getByLabel('Título de la página')).toHaveValue('Notas de lectura');
  await expect(page.getByRole('button', { name: 'Expandir Lecturas', exact: true })).toBeVisible();
  await expectSameChrome();
  await page.goBack();
  await expect(page.getByRole('tabpanel', { name: 'Perfil' })).toBeVisible();
  await page.goForward();
  await expect(page.getByLabel('Título de la página')).toHaveValue('Notas de lectura');
  await expectSameChrome();
});

test('preferences keep the workspace context, search sections and share the existing theme and sidebar controls', async ({ page }, info) => {
  await register(page.request, 'preferencias');
  const [workspace] = await api<Workspace[]>(page.request, '/api/workspaces');
  const start = url('/app?workspace=' + workspace.id + '&view=all');
  await page.goto(start);
  await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
  const preferences = page.getByRole('tabpanel', { name: 'Preferencias', exact: true });
  await expect(preferences).toBeVisible();
  expect(new URL(page.url()).searchParams.get('tab')).toBeNull();
  await expect(page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Apariencia' }).click();
  const appearance = page.getByRole('tabpanel', { name: 'Apariencia' });
  await appearance.getByRole('radio', { name: 'Tema oscuro' }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(appearance.getByRole('radio', { name: 'Tema oscuro' })).toBeChecked();
  await appearance.getByRole('radio', { name: 'Tema claro' }).check();
  await page.getByRole('tab', { name: 'Preferencias' }).click();
  await preferences.getByRole('button', { name: 'Personalizar' }).click();
  const shortcuts = page.getByRole('dialog', { name: 'Personalizar barra lateral' });
  const tasks = shortcuts.getByRole('switch', { name: 'Mis tareas' });
  const pinned = await tasks.isChecked();
  const saved = page.waitForResponse(r => r.url().endsWith('/sidebar') && r.request().method() === 'PATCH');
  await tasks.click();
  expect((await saved).ok()).toBeTruthy();
  await expect(tasks).toBeChecked({ checked: !pinned });
  await shortcuts.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(preferences.getByRole('button', { name: 'Personalizar' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('settings-preferences.png') });

  await page.keyboard.press('Alt+KeyK');
  const search = page.getByRole('searchbox', { name: 'Buscar ajustes' });
  await expect(search).toBeFocused();
  await search.fill('sin coincidencias');
  await expect(page.getByRole('status').filter({ hasText: 'No se encontraron ajustes.' })).toBeVisible();
  await search.fill('zona horaria');
  await expect(page.getByRole('tab')).toHaveCount(1);
  await search.press('Enter');
  await expect(page.getByRole('tabpanel', { name: 'Calendario y formatos' })).toBeVisible();
  await page.goBack();
  await expect(preferences).toBeVisible();
  await page.setViewportSize({ width: 360, height: 780 });
  const controls = [
    preferences.getByRole('combobox', { name: 'Idioma de la aplicación' }),
    preferences.getByRole('button', { name: 'Personalizar' }),
  ];
  for (const control of controls) {
    await expect(control).toBeInViewport({ ratio: 1 });
    expect(await control.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const row = element.closest('.settings-row')!.getBoundingClientRect();
      const copy = element.closest('.settings-row')!.querySelector('.settings-row-copy')!.getBoundingClientRect();
      return bounds.left >= row.left && bounds.right <= row.right && bounds.top >= copy.bottom;
    })).toBe(true);
  }
  expect(await page.locator('.settings-page').evaluate(element =>
    element.getBoundingClientRect().bottom >= window.innerHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath('settings-preferences-mobile.png'), animations: 'disabled' });
  const menu = page.getByRole('button', { name: 'Abrir navegación', exact: true });
  await page.keyboard.press('Alt+KeyK');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(search).toBeFocused();
  await search.fill('contrasena');
  await page.getByRole('tab', { name: 'Perfil', exact: true }).click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeFocused();
  await expect(page.getByLabel('Tu nombre', { exact: true })).toBeVisible();
  await menu.click();
  await page.getByRole('button', { name: 'Volver al espacio', exact: true }).click();
  // A direct link or reload can lose the in-memory origin, but always returns to the same workspace.
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).not.toBe('settings');
  await expect.poll(() => new URL(page.url()).searchParams.get('workspace')).toBe(workspace.id);
  await menu.click();
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  await expect(sidebar.getByRole('button', { name: 'Cerrar navegación' })).toBeFocused();
  await sidebar.getByRole('button', { name: 'Abrir configuración' }).click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar.getByRole('tab', { name: 'Preferencias' })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: info.outputPath('settings-sidebar-mobile.png'), animations: 'disabled' });
  await sidebar.getByRole('tab', { name: 'Perfil' }).click();
  await expect(menu).toBeFocused();
});

test('workspace formats save from settings and apply on reopening the link', async ({ page }) => {
  await register(page.request, 'calendario');
  const [workspace] = await api<Workspace[]>(page.request, '/api/workspaces');
  await page.goto(url('/app?workspace=' + workspace.id + '&view=settings&tab=formats'));
  const panel = page.getByRole('tabpanel', { name: 'Calendario y formatos' });
  await panel.getByLabel('Idioma de fechas y números').fill('es-MX');
  await panel.getByLabel('Zona horaria').fill('America/Mexico_City');
  await panel.getByLabel('Inicio de semana').selectOption('1');
  await panel.getByLabel('Moneda del espacio').fill('MXN');
  await panel.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(panel.getByRole('status')).toHaveText('Cambios guardados');
  await page.reload();
  await expect(panel.getByLabel('Moneda del espacio')).toHaveValue('MXN');
  await expect(panel.getByLabel('Zona horaria')).toHaveValue('America/Mexico_City');
  await expect(panel.getByLabel('Ahorro en el balance')).toHaveCount(0);
});

test('owners can find storage by provider, cancel a change and reopen the saved destination', async ({ page }) => {
  await register(page.request, 'almacenamiento');
  const [workspace] = await api<Workspace[]>(page.request, '/api/workspaces');
  await settings(page, workspace.id, 'Perfil');
  const search = page.getByRole('searchbox', { name: 'Buscar ajustes' });
  await search.fill('S3');
  await page.getByRole('tab', { name: 'Almacenamiento', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'Almacenamiento' });
  await expect(panel).toContainText(workspace.name);
  const edit = panel.getByRole('button', { name: 'Cambiar almacenamiento' });
  await edit.click();
  await panel.getByRole('radio', { name: /Amazon S3/ }).check();
  await panel.getByLabel('Nombre del bucket').fill('test-bucket');
  await panel.getByRole('button', { name: 'Cancelar' }).click();
  await edit.click();
  await expect(panel.getByRole('radio', { name: /En mi computadora/ })).toBeChecked();
  await panel.getByRole('button', { name: 'Guardar configuración' }).click();
  await expect(panel.getByRole('status')).toHaveText('Almacenamiento actualizado.');
  await page.reload();
  await expect(panel.getByText('En mi computadora', { exact: true })).toBeVisible();
});

test('a reader must type the workspace name before leaving and immediately loses access', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await register(page.request, 'admin');
  const readerContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const reader = await register(readerContext.request, 'lectora');
    const workspace = await api<Workspace>(page.request, '/api/workspaces', 'POST', { name: `Lectura ${randomUUID().slice(0, 8)}` });
    const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, kind: 'folder', title: 'Archivo compartido' });
    await api(page.request, `/api/workspaces/${workspace.id}/members`, 'POST', { email: reader.email, role: 'reader' });
    await acceptTestInvitation(readerContext.request, reader.email);

    const readerPage = await readerContext.newPage();
    await settings(readerPage, workspace.id);
    await expect(readerPage.getByRole('tab', { name: 'Plan y consumo' })).toHaveCount(0);
    await expect(readerPage.getByRole('tab', { name: /Almacenamiento|Amate Connect|Servidor de correo/ })).toHaveCount(0);
    await expect(readerPage.locator('.settings-page').getByRole('button', { name: 'Eliminar espacio', exact: true })).toHaveCount(0);
    await readerPage.getByRole('button', { name: 'Abandonar espacio', exact: true }).click();
    const confirmation = readerPage.getByRole('dialog', { name: 'Abandonar espacio', exact: true });
    const submit = confirmation.getByRole('button', { name: 'Confirmar abandono', exact: true });
    const input = confirmation.getByLabel(`Escribe «${workspace.name}» para confirmar`, { exact: true });
    await expect(confirmation).toContainText(/no se puede deshacer|irreversible/i);
    await expect(submit).toBeDisabled();
    await input.fill(`${workspace.name} incorrecto`);
    await expect(submit).toBeDisabled();
    expect(await api<Workspace[]>(readerContext.request, '/api/workspaces')).toContainEqual(expect.objectContaining({ id: workspace.id }));
    await input.fill(workspace.name);
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(confirmation).not.toBeVisible();
    await expect.poll(async () => (await api<Workspace[]>(readerContext.request, '/api/workspaces')).some(item => item.id === workspace.id)).toBe(false);
    expect((await readerContext.request.get(url(`/api/documents/${folder.id}`))).status()).toBe(404);
    expect(await api<{ id: string }>(page.request, `/api/documents/${folder.id}`)).toMatchObject({ id: folder.id });
    expect(await api(readerContext.request, '/api/auth/get-session')).not.toBeNull();
  } finally { await readerContext.close(); }
});

test('an administrator confirms the workspace name before permanently deleting its content', async ({ page }) => {
  test.setTimeout(120_000);
  await register(page.request, 'eliminar espacio');
  const workspace = await api<Workspace>(page.request, '/api/workspaces', 'POST', { name: `Descartable ${randomUUID().slice(0, 8)}` });
  const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, kind: 'folder', title: 'Contenido descartable' });
  await settings(page, workspace.id);
  await page.getByRole('button', { name: 'Eliminar espacio', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Eliminar espacio', exact: true });
  const submit = confirmation.getByRole('button', { name: 'Eliminar espacio definitivamente', exact: true });
  await expect(confirmation).toContainText(/no se puede deshacer|irreversible/i);
  await expect(submit).toBeDisabled();
  await confirmation.getByLabel(`Escribe «${workspace.name}» para confirmar`, { exact: true }).fill(workspace.name);
  await confirmation.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(await api<Workspace[]>(page.request, '/api/workspaces')).toContainEqual(expect.objectContaining({ id: workspace.id }));
  await page.getByRole('button', { name: 'Eliminar espacio', exact: true }).click();
  await expect(submit).toBeDisabled();
  await confirmation.getByLabel(`Escribe «${workspace.name}» para confirmar`, { exact: true }).fill(workspace.name);
  await submit.click();
  await expect(confirmation).not.toBeVisible();
  await expect.poll(async () => (await api<Workspace[]>(page.request, '/api/workspaces')).some(item => item.id === workspace.id)).toBe(false);
  expect((await page.request.get(url(`/api/documents/${folder.id}`))).status()).toBe(404);
  expect(await api(page.request, '/api/auth/get-session')).not.toBeNull();
});

test('the last shared administrator must appoint a successor before deleting their account and all sessions', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const owner = await register(page.request, 'titular');
  const memberContext = await browser.newContext({ locale: 'es-ES' });
  try {
    const member = await register(memberContext.request, 'sucesora');
    const workspace = await api<Workspace>(page.request, '/api/workspaces', 'POST', { name: `Continuidad ${randomUUID().slice(0, 8)}` });
    const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: workspace.id, kind: 'folder', title: 'Se conserva con el equipo' });
    await api(page.request, `/api/workspaces/${workspace.id}/members`, 'POST', { email: member.email, role: 'reader' });
    await acceptTestInvitation(memberContext.request, member.email);
    await settings(page, workspace.id);

    await page.getByRole('button', { name: 'Abandonar espacio', exact: true }).click();
    const leave = page.getByRole('dialog', { name: 'Abandonar espacio', exact: true });
    await leave.getByLabel(`Escribe «${workspace.name}» para confirmar`, { exact: true }).fill(workspace.name);
    await leave.getByRole('button', { name: 'Confirmar abandono', exact: true }).click();
    await expect(leave.getByRole('alert')).toContainText(/administrador/i);
    await leave.getByRole('button', { name: 'Cancelar', exact: true }).click();

    await page.getByRole('button', { name: 'Eliminar cuenta', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Eliminar cuenta', exact: true });
    const submit = confirmation.getByRole('button', { name: 'Eliminar mi cuenta', exact: true });
    const input = confirmation.getByLabel(`Escribe «${owner.name}» para confirmar`, { exact: true });
    await expect(confirmation).toContainText(/no se puede deshacer|irreversible/i);
    await input.fill(owner.name.toLowerCase());
    await expect(submit).toBeDisabled();
    await input.fill(owner.name);
    await submit.click();
    await expect(confirmation.getByRole('alert')).toContainText(/administrador/i);
    expect(await api(page.request, '/api/auth/get-session')).not.toBeNull();
    await confirmation.getByRole('button', { name: 'Cancelar', exact: true }).click();

    await api(page.request, `/api/workspaces/${workspace.id}/members`, 'PATCH', { userId: member.id, role: 'admin' });
    await page.getByRole('button', { name: 'Eliminar cuenta', exact: true }).click();
    await input.fill(owner.name);
    await submit.click();
    await expect(page).toHaveURL(/\/sign-in(?:\?|$)/);
    expect(await api(page.request, '/api/auth/get-session')).toBeNull();
    const login = await page.request.post(url('/api/auth/sign-in/email'), { headers: { Origin: origin }, data: { email: owner.email, password: owner.password } });
    expect(login.ok()).toBe(false);
    expect(await api<Workspace[]>(memberContext.request, '/api/workspaces')).toContainEqual(expect.objectContaining({ id: workspace.id, role: 'admin' }));
    expect(await api<{ id: string; title: string }>(memberContext.request, `/api/documents/${folder.id}`)).toMatchObject({ id: folder.id, title: 'Se conserva con el equipo' });
  } finally { await memberContext.close(); }
});

test('deleting a sole-member account purges its private workspaces and documents and revokes every browser session', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)) throw new Error('Account-deletion verification requires the disposable local database.');
  const database = new Client({ connectionString: databaseUrl });
  const secondContext = await browser.newContext({ locale: 'es-ES' });
  await database.connect();
  try {
    const account = await register(page.request, 'cuenta privada');
    const workspaces = await api<Workspace[]>(page.request, '/api/workspaces');
    expect(workspaces.length).toBeGreaterThan(0);
    const workspaceIds = workspaces.map(workspace => workspace.id);
    const documents = await database.query<{ id: string }>('select id from documents where workspace_id = any($1::text[])', [workspaceIds]);
    expect(documents.rowCount).toBeGreaterThan(0);
    const documentIds = documents.rows.map(document => document.id);
    const secondLogin = await secondContext.request.post(url('/api/auth/sign-in/email'), { headers: { Origin: origin }, data: { email: account.email, password: account.password } });
    expect(secondLogin.ok(), await secondLogin.text()).toBeTruthy();
    expect(await api(secondContext.request, '/api/auth/get-session')).not.toBeNull();

    await settings(page, workspaces[0].id);
    await page.getByRole('button', { name: 'Eliminar cuenta', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Eliminar cuenta', exact: true });
    await confirmation.getByLabel(`Escribe «${account.name}» para confirmar`, { exact: true }).fill(account.name);
    await confirmation.getByRole('button', { name: 'Eliminar mi cuenta', exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in\?accountDeleted=1(?:&|$)/);
    await expect(page.getByRole('status')).toContainText('Tu cuenta se eliminó permanentemente.');
    expect(await api(page.request, '/api/auth/get-session')).toBeNull();
    expect(await api(secondContext.request, '/api/auth/get-session')).toBeNull();

    const remaining = await database.query<{ users: number; sessions: number; credentials: number; workspaces: number; documents: number; snapshots: number; updates: number }>(`
      select
        (select count(*)::int from "user" where id = $1) as users,
        (select count(*)::int from session where user_id = $1) as sessions,
        (select count(*)::int from account where user_id = $1) as credentials,
        (select count(*)::int from workspaces where id = any($2::text[])) as workspaces,
        (select count(*)::int from documents where id = any($3::text[])) as documents,
        (select count(*)::int from document_snapshots where document_id = any($3::text[])) as snapshots,
        (select count(*)::int from document_updates where document_id = any($3::text[])) as updates
    `, [account.id, workspaceIds, documentIds]);
    expect(remaining.rows[0]).toEqual({ users: 0, sessions: 0, credentials: 0, workspaces: 0, documents: 0, snapshots: 0, updates: 0 });
  } finally { await database.end(); await secondContext.close(); }
});
