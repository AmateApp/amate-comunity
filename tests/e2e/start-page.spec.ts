import { openSidebarTools } from '../support/sidebar';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
test('login and the logo open the first document in the first project of the current workspace', async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.230' });
  const suffix = randomUUID();
  const identity = { name: 'Inicio', email: `start-${suffix}@example.test`, password: `Start-${suffix}!` };
  await registerTestAccount(page.request, identity);
  const headers = { Origin: origin };
  async function workspace(name: string) {
    const response = await page.request.post('/api/workspaces', { headers, data: { name } });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  async function create(workspaceId: string, title: string, parentId: string | null = null, kind = 'page') {
    const response = await page.request.post('/api/documents', { headers, data: { workspaceId, title, parentId, kind, ...(kind === 'page' ? { markdown: `Contenido de ${title}` } : {}) } });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const firstWorkspace = await workspace('Primer espacio');
  const standalone = await create(firstWorkspace.id, 'Casa');
  const project = await create(firstWorkspace.id, 'Proyecto Zeta', null, 'folder');
  const guide = await create(firstWorkspace.id, 'Guía', project.id, 'folder');
  await create(firstWorkspace.id, 'Primeros pasos', guide.id);
  const intro = await create(firstWorkspace.id, 'Bienvenida al proyecto', project.id);
  const other = await create(firstWorkspace.id, 'Arquitectura', project.id);
  const secondWorkspace = await workspace('Segundo espacio');
  const secondProject = await create(secondWorkspace.id, 'Otro proyecto', null, 'folder');
  const secondIntro = await create(secondWorkspace.id, 'Documento principal', secondProject.id);
  const secondOther = await create(secondWorkspace.id, 'Otro documento', secondProject.id);
  await page.request.post('/api/auth/sign-out', { headers, data: {} });
  await page.goto(`/sign-in?workspace=${firstWorkspace.id}`);
  await page.getByLabel('Correo electrónico').fill(identity.email);
  await page.getByLabel('Contraseña', { exact: true }).fill(identity.password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`document=${intro.id}`));
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Contenido de Bienvenida al proyecto');
  const workspaceUrl = `/app?workspace=${firstWorkspace.id}`;
  await page.goto(`${workspaceUrl}&document=${other.id}`);
  // Old saved preferences must no longer override the automatic project selection.
  await page.evaluate(({ userId, workspaceId, documentId }) => localStorage.setItem(`amate:start:${userId}:${workspaceId}`, documentId), { userId: (await (await page.request.get('/api/auth/get-session')).json()).user.id, workspaceId: firstWorkspace.id, documentId: standalone.id });
  await page.locator('.sidebar-brand .wordmark').click();
  await expect(page).toHaveURL(new RegExp(`document=${intro.id}`));
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Contenido de Bienvenida al proyecto');
  await openSidebarTools(page);
  await page.getByRole('button', { name: 'Todos los documentos', exact: true }).click();
  await expect(page).toHaveURL(/view=all/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Todos los documentos', exact: true })).toBeVisible();
  // Direct folder navigation stays available, while the logo opens actual content.
  await page.goto(`${workspaceUrl}&document=${project.id}`);
  await expect(page.getByRole('article', { name: 'Contenido de la carpeta' })).toBeVisible();
  await page.locator('.sidebar-brand .wordmark').click();
  await expect(page).toHaveURL(new RegExp(`document=${intro.id}`));
  await page.goto(`/app?workspace=${secondWorkspace.id}&document=${secondOther.id}`);
  await page.locator('.sidebar-brand .wordmark').click();
  await expect(page).toHaveURL(new RegExp(`workspace=${secondWorkspace.id}&document=${secondIntro.id}`));
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Contenido de Documento principal');
});
