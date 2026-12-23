import { openSidebarTools } from '../support/sidebar';
import { chooseSelect } from "../support/select-choice";
import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { acceptTestInvitation, registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const url = (path: string) => new URL(path, origin).toString();
async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
function identity(name: string) {
  const id = randomUUID();
  return { name, email: `roles-${id}@example.test`, password: `Roles-${id}!` };
}

test('basic and advanced readers have distinct controls and server permissions in both languages', async ({ page, browser }, info) => {
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.217' });
  await registerTestAccount(page.request, identity('Administración'));
  const readerContext = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.218' } });
  try {
    const person = identity('Persona lectora');
    const account = await registerTestAccount(readerContext.request, person);
    const space = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: 'Roles de lectura' });
    const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, title: 'Carpeta compartida', kind: 'folder' });
    const doc = await api<{ id: string }>(page.request, '/api/documents', 'POST', {
      workspaceId: space.id, parentId: folder.id, title: 'Documento compartido',
      markdown: '# Contenido visible\n\nTexto con **formato**.\n\n- Un bloque de lista\n- Otro bloque\n\n| Columna | Valor |\n| --- | --- |\n| Lectura | Sí |',
    });
    const path = `/app?workspace=${space.id}&document=${doc.id}`;
    await page.goto(url(path));
    await openSidebarTools(page);
    await page.getByRole('button', { name: 'Miembros del espacio', exact: true }).click();
    await page.getByRole('button', { name: 'Invitar', exact: true }).click();
    const roles = page.getByLabel('Rol del nuevo miembro', { exact: true });
    await roles.click();
    await expect(page.getByRole('option')).toHaveCount(4);
    for (const label of ['Editor', 'Lector avanzado', 'Lector', 'Administrador']) {
      await expect(page.getByRole('option', { name: label, exact: true })).toHaveAccessibleDescription(/.+/);
    }
    await page.keyboard.press('Escape');
    await page.getByLabel('Invitar por correo', { exact: true }).fill(person.email);
    await chooseSelect(page, roles, 'Lector');
    await page.getByRole('button', { name: 'Invitar', exact: true }).click();
    await expect(page.locator('.toast')).toContainText('Invitación enviada');
    await acceptTestInvitation(readerContext.request, person.email);
    await page.keyboard.press('Escape');

    const reader = await readerContext.newPage();
    const attributionRequests: string[] = [];
    reader.on('request', request => { if (/\/block-(editors|edits)(\/|$)/.test(new URL(request.url()).pathname)) attributionRequests.push(request.url()); });
    await reader.goto(url(path));
    const content = reader.getByLabel('Contenido del documento, solo lectura', { exact: true });
    await expect(content).toHaveAttribute('contenteditable', 'false');
    await expect(content.getByRole('heading', { name: 'Contenido visible' })).toBeVisible();
    await expect(content.locator('strong')).toHaveText('formato');
    await expect(content.locator('table')).toContainText('Lectura');
    await expect(reader.getByRole('button', { name: 'Copiar página' })).toBeVisible();
    expect((await reader.request.patch(url(`/api/documents/${doc.id}`), { headers: { Origin: origin }, data: {
      navigationLabel: { text: 'GET', color: '#b9d8ff' }, expectedRevision: 0, operationId: randomUUID(),
    } })).status()).toBe(403);
    await reader.getByRole('button', { name: 'Cambiar de espacio' }).click();
    await expect(reader.locator('.workspace-dropdown [aria-current=true] small')).toHaveText('Lector');
    await reader.keyboard.press('Escape');
    await reader.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
    await expect(reader.getByRole('menu').getByRole('menuitem')).toHaveText(['Añadir a favoritos', 'Información del documento', 'Idioma', 'Tema']);
    await expect(reader.getByRole('menuitemcheckbox', { name: 'Visualizar editores' })).toHaveCount(0);
    await reader.keyboard.press('Escape');
    await reader.getByRole('navigation', { name: 'Páginas y carpetas del espacio' }).getByRole('button', { name: 'Opciones de Documento compartido', exact: true }).click();
    await expect(reader.getByRole('menu').getByRole('menuitem')).toHaveText(['Añadir a favoritos', 'Compartir']);
    await reader.keyboard.press('Escape');
    await expect(reader.locator('.block-editors-footer')).toHaveCount(0);
    expect(attributionRequests).toEqual([]);
    const detail = await api<{ markdown: string; sections: unknown[] }>(reader.request, `/api/documents/${doc.id}`);
    expect(detail.markdown).toBe(''); expect(detail.sections).toEqual([]);
    const versions = await api<{ id: string }[]>(page.request, `/api/documents/${doc.id}/versions`);
    const authors = await api<{ blocks: { editors: { changeId: string }[] }[] }>(page.request, `/api/documents/${doc.id}/block-editors`);
    for (const suffix of ['export', 'temporal', 'temporal/source', 'versions', `versions/${versions[0].id}`, 'block-editors', `block-edits/${authors.blocks[0].editors[0].changeId}`]) {
      const response = await reader.request.get(url(`/api/documents/${doc.id}/${suffix}`));
      expect(response.status(), suffix).toBe(403);
    }
    await reader.screenshot({ path: info.outputPath('lector.png'), fullPage: true });
    await reader.goto(url(`/app?workspace=${space.id}&document=${folder.id}`));
    await expect(reader.getByRole('heading', { name: 'Carpeta compartida', exact: true })).toBeVisible();
    await expect(reader.getByRole('button', { name: /Documento compartido/ }).first()).toBeVisible();

    // The existing role ID retains its advanced permissions.
    await openSidebarTools(page);
    await page.getByRole('button', { name: 'Miembros del espacio', exact: true }).click();
    const memberRole = page.getByLabel('Rol de Persona lectora', { exact: true });
    await chooseSelect(page, memberRole, 'Lector avanzado');
    await expect(memberRole).toBeEnabled();
    await expect(memberRole).toHaveText('Lector avanzado');
    await page.keyboard.press('Escape');
    await readerContext.addCookies([{ name: 'amate_locale', value: 'en', url: origin }]);
    await reader.goto(url(path));
    await reader.getByRole('button', { name: 'Switch workspace' }).click();
    await expect(reader.locator('.workspace-dropdown [aria-current=true] small')).toHaveText('Advanced reader');
    await reader.keyboard.press('Escape');
    await reader.getByRole('button', { name: 'Document options', exact: true }).click();
    await expect(reader.getByRole('menuitemcheckbox', { name: 'Show editors', exact: true })).toBeVisible();
    await reader.getByRole('menuitem', { name: 'Export and reuse', exact: true }).click();
    await expect(reader.getByRole('menuitem', { name: 'Download for offline reading', exact: true })).toBeVisible();
    await expect(reader.getByRole('menuitem', { name: 'Export Markdown', exact: true })).toBeVisible();
    const downloadPromise = reader.waitForEvent('download');
    await reader.getByRole('menuitem', { name: 'Export Markdown', exact: true }).click();
    expect((await downloadPromise).suggestedFilename()).toBe('Documento compartido.md');
    expect((await api<{ markdown: string }>(reader.request, `/api/documents/${doc.id}/export`)).markdown).toContain('Texto con **formato**');
    expect((await reader.request.get(url(`/api/documents/${doc.id}/block-editors`))).status()).toBe(200);
    await reader.getByRole('button', { name: 'Document options', exact: true }).click();
    await reader.getByRole('menuitem', { name: 'Document information' }).click();
    await reader.getByRole('button', { name: 'Version history', exact: true }).click();
    await expect(reader.getByRole('dialog', { name: 'Every idea has a history', exact: true })).toBeVisible();
    await reader.getByRole('tab', { name: 'Effective dates' }).click();
    await expect(reader.locator('.temporal-history')).toContainText('No record for that date');
    await expect(reader.getByRole('button', { name: 'Record from this page' })).toHaveCount(0);
    expect((await reader.request.get(url('/api/documents/' + doc.id + '/temporal/source'))).status()).toBe(403);
    await reader.keyboard.press('Escape');
    await reader.getByRole('button', { name: 'Document options', exact: true }).click();
    await reader.getByRole('menuitemcheckbox', { name: 'Show editors', exact: true }).click();
    await expect(reader.locator('.block-editors-footer').first()).toBeVisible();

    // A role downgrade closes privileged access, including an already open page.
    await api(page.request, `/api/workspaces/${space.id}/members`, 'PATCH', { userId: account.user.id, role: 'viewer' });
    const recovery = reader.getByRole('dialog', { name: 'a·mate', exact: true });
    await recovery.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(recovery).toBeHidden();
    await reader.getByRole('button', { name: 'Switch workspace' }).click();
    await expect(reader.locator('.workspace-dropdown [aria-current=true] small')).toHaveText('Reader', { timeout: 25_000 });
    await reader.keyboard.press('Escape');
    await reader.getByRole('button', { name: 'Document options', exact: true }).click();
    await expect(reader.getByRole('menu').getByRole('menuitem')).toHaveText(['Add to favorites', 'Document information', 'Language', 'Theme']);
    await expect(reader.getByRole('menuitemcheckbox', { name: 'Show editors' })).toHaveCount(0);
    await reader.keyboard.press('Escape');
    await reader.getByRole('navigation', { name: 'Workspace pages and folders' }).getByRole('button', { name: 'Options for Documento compartido', exact: true }).click();
    await expect(reader.getByRole('menu').getByRole('menuitem')).toHaveText(['Add to favorites', 'Share']);
    await reader.keyboard.press('Escape');
    await expect(reader.locator('.block-editors-footer')).toHaveCount(0);
    expect((await reader.request.get(url(`/api/documents/${doc.id}/export`))).status()).toBe(403);
  } finally { await readerContext.close(); }
});
