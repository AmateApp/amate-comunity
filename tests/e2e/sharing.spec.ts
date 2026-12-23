import { createFromSidebar } from '../support/sidebar';
import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { emailLink, joinTestWorkspace, registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const url = (path: string) => new URL(path, origin).toString();
async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { headers: { Origin: origin }, data } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
function identity(name: string) {
  const id = randomUUID();
  return { name, email: `share-${id}@example.test`, password: `Share-${id}!` };
}

async function openNodeShare(page: Page, title: string) {
  await page.getByRole('button', { name: 'Opciones de ' + title, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Compartir', exact: true }).click();
}

test('a folder grants one workspace member editing access within its subtree', async ({ page, browser }, info) => {
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.231' });
  await registerTestAccount(page.request, identity('Propietaria'));
  const guestContext = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.232' } });
  try {
    const person = identity('Persona invitada');
    await registerTestAccount(guestContext.request, person);
    const space = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: 'Estudio compartido' });
    const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, title: 'Carpeta del cliente', kind: 'folder' });
    const doc = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, parentId: folder.id, title: 'Propuesta', markdown: '# Propuesta\n\nTexto visible para el cliente.' });
    const secret = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, title: 'Finanzas internas', markdown: 'Confidencial.' });

    const outsideShare = await page.request.post(url('/api/documents/' + folder.id + '/shares'), { headers: { Origin: origin }, data: { email: person.email, role: 'editor' } });
    expect(outsideShare.status()).toBe(403);
    expect((await guestContext.request.get(url(`/api/documents/${doc.id}`))).status()).toBe(404);
    expect((await api<{ id: string }[]>(guestContext.request, '/api/workspaces')).some(item => item.id === space.id)).toBe(false);

    await joinTestWorkspace(page.request, guestContext.request, space.id);
    await page.goto(url(`/app?workspace=${space.id}&document=${folder.id}`));
    const proposal = page.locator('.document-tree').getByRole('button', { name: 'Propuesta', exact: true });
    await expect(proposal).toHaveAccessibleDescription('Solo miembros del espacio');
    await openNodeShare(page, 'Carpeta del cliente');
    const dialog = page.getByRole('dialog', { name: 'Compartir carpeta' });
    await expect(dialog).toContainText('El permiso incluye esta carpeta y todo su contenido.');
    await dialog.getByRole('button', { name: 'Invitar', exact: true }).click();
    await dialog.getByLabel('Compartir por correo', { exact: true }).fill(person.email);
    await dialog.getByLabel('Rol de la persona', { exact: true }).click();
    await expect(page.getByRole('option')).toHaveCount(3);
    await expect(page.getByRole('option', { name: 'Editor', exact: true })).toHaveAccessibleDescription('Crea, edita y comparte páginas y carpetas.');
    await page.getByRole('option', { name: 'Editor', exact: true }).click();
    await dialog.getByRole('button', { name: 'Invitar', exact: true }).click();
    await expect(page.locator('.toast')).toContainText('Compartido');
    await expect(proposal).toHaveAccessibleDescription('Compartido con personas');
    await expect(dialog.locator('.share-person').filter({ hasText: person.email })).toContainText('Con acceso');
    await page.screenshot({ path: info.outputPath('compartir.png') });
    const link = await emailLink(guestContext.request, person.email, '/app');
    expect(link.searchParams.get('document')).toBe(folder.id);

    const guest = await guestContext.newPage();
    await guest.goto(link.toString());
    await expect(guest.locator('.workspace-switcher')).toContainText('Estudio compartido');
    const tree = guest.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
    await expect(tree).toContainText('Propuesta');
    await expect(tree).toContainText('Finanzas internas');
    expect(await api(guestContext.request, '/api/documents/' + secret.id)).toMatchObject({ role: 'viewer' });
    const root = await guestContext.request.post(url('/api/documents'), { headers: { Origin: origin }, data: { workspaceId: space.id, title: 'En la raíz' } });
    expect(root.status()).toBe(403);

    await guest.goto(url(`/app?workspace=${space.id}&document=${doc.id}`));
    const content = guest.getByLabel('Contenido del documento', { exact: true });
    await expect(content).toHaveAttribute('contenteditable', 'true');
    await expect(content).toContainText('Texto visible para el cliente.');
    await content.click();
    await guest.keyboard.press('ControlOrMeta+End');
    await guest.keyboard.type(' Añadido por la invitada.');
    await expect(guest.locator('.save-status')).toHaveAttribute('data-state', 'saved', { timeout: 20_000 });
    await expect.poll(async () => (await api<{ markdown: string }>(page.request, `/api/documents/${doc.id}`)).markdown, { timeout: 20_000 }).toContain('Añadido por la invitada.');
    await guest.screenshot({ path: info.outputPath('invitada.png'), fullPage: true });

    // The inherited editor role ends while the membership continues.
    await dialog.getByRole('button', { name: 'Quitar acceso a Persona invitada', exact: true }).click();
    await expect(page.locator('.toast')).toContainText('Acceso retirado');
    expect(await api(guestContext.request, '/api/documents/' + doc.id)).toMatchObject({ role: 'viewer' });
    expect((await api<{ id: string }[]>(guestContext.request, '/api/workspaces')).some(item => item.id === space.id)).toBe(true);
  } finally { await guestContext.close(); }
});

test('shares with workspace members, retries failed addresses and publishes selected content from the navbar', async ({ page, browser }, info) => {
  const owner = identity('Ana Rivera'), colleague = identity('Mar Costa');
  const second = identity('Segunda');
  const teammate = await browser.newContext({ locale: 'es-ES' });
  const reader = await browser.newContext({ locale: 'es-ES' });
  const visitor = await browser.newContext();
  try {
    await registerTestAccount(page.request, owner);
    await registerTestAccount(reader.request, colleague);
    await registerTestAccount(teammate.request, second);
    const space = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: 'Cuaderno de campo' });
    await joinTestWorkspace(page.request, reader.request, space.id);
    await joinTestWorkspace(page.request, teammate.request, space.id);
    const createPage = (title: string, markdown: string) => api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, title, markdown });
    const doc = await createPage('Notas de otoño', 'La edición de otoño reúne las notas del equipo.');
    const other = await createPage('Borrador privado', 'Ideas del próximo número.');
    const resource = '/api/documents/' + doc.id;
    const path = '/app?workspace=' + space.id + '&document=' + doc.id;
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.goto(url(path));
    await openNodeShare(page, 'Notas de otoño');
    const panel = page.getByRole('dialog', { name: 'Compartir página', exact: true });
    await panel.getByRole('button', { name: 'Copiar enlace', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url(path));
    await panel.getByRole('button', { name: 'Invitar', exact: true }).click();
    const suggestion = panel.getByRole('button', { name: new RegExp(colleague.name) });
    await expect(suggestion).toBeVisible();
    await suggestion.click();
    const recipients = panel.getByLabel('Compartir por correo', { exact: true });
    await recipients.fill(second.email);
    await panel.getByLabel('Rol de la persona').click();
    await page.getByRole('option', { name: 'Lector', exact: true }).click();
    await expect(panel.getByText('Lee las páginas y participa en los comentarios.')).toBeVisible();

    // Retrying only the unconfirmed address must not resend a successful invitation.
    const sent: string[] = [];
    let fail = true;
    await page.route('**' + resource + '/shares', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const { email } = route.request().postDataJSON();
      sent.push(email);
      if (email === second.email && fail) {
        fail = false;
        return route.fulfill({ status: 503, json: { error: { message: 'Servicio temporalmente ocupado.' } } });
      }
      return route.continue();
    });
    await panel.getByRole('button', { name: 'Invitar', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText(second.email);
    await expect(recipients).toHaveValue(second.email);
    await panel.getByRole('button', { name: 'Invitar', exact: true }).click();
    await expect(panel.getByRole('tab', { name: 'Compartir', exact: true })).toBeVisible();
    expect(sent).toEqual([colleague.email, second.email, second.email]);
    await expect(panel.locator('.share-person').filter({ hasText: colleague.name })).toContainText('Con acceso');
    await expect(panel.locator('.share-person').filter({ hasText: second.email })).toContainText('Con acceso');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('compartir-pagina.png') });
    await page.unroute('**' + resource + '/shares');

    const readPage = await reader.newPage();
    await readPage.goto(url(path));
    await openNodeShare(readPage, 'Notas de otoño');
    const readPanel = readPage.getByRole('dialog', { name: 'Compartir página', exact: true });
    await expect(readPanel.getByRole('button', { name: 'Copiar enlace', exact: true })).toBeVisible();
    await expect(readPanel.getByRole('button', { name: 'Invitar', exact: true })).toHaveCount(0);
    await expect(readPanel.getByRole('tab', { name: 'Publicar', exact: true })).toHaveCount(0);

    await page.bringToFront();
    await panel.getByRole('button', { name: 'Compartir espacio', exact: true }).click();
    const workspacePanel = page.getByRole('dialog', { name: 'Compartir espacio', exact: true });
    const workspacePath = '/app?workspace=' + space.id + '&view=all';
    await workspacePanel.getByRole('button', { name: 'Copiar enlace', exact: true }).click();
    await expect(workspacePanel.getByRole('button', { name: 'Copiado' })).toBeVisible();
    const invitation = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    expect(invitation.origin).toBe(origin);
    expect(invitation.pathname).toMatch(/^\/i\/[A-Za-z0-9_-]{22}$/);
    await workspacePanel.getByRole('button', { name: 'Copiar enlace', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(invitation.href);
    await page.goto(url(workspacePath));
    await page.getByRole('button', { name: 'Compartir espacio', exact: true }).click();
    await workspacePanel.getByRole('tab', { name: 'Publicar', exact: true }).click();
    await expect(workspacePanel.getByRole('link', { name: 'Abrir sitio público' })).toHaveCount(0);
    await workspacePanel.getByRole('button', { name: 'Notas de otoño' }).click();
    await expect(workspacePanel).toContainText('La edición de otoño reúne las notas del equipo.');
    await workspacePanel.getByRole('button', { name: 'Publicar página', exact: true }).click();
    const publicLink = workspacePanel.getByRole('link', { name: 'Abrir enlace público' });
    await expect(publicLink).toBeVisible();
    const treeNote = page.locator('.document-tree').getByRole('button', { name: 'Notas de otoño', exact: true });
    await expect(treeNote).toHaveAccessibleDescription('Publicado en la web');
    const publicUrl = await publicLink.getAttribute('href');
    const anonymousPage = await visitor.newPage();
    await anonymousPage.goto(publicUrl!);
    await expect(anonymousPage.getByRole('article')).toContainText('La edición de otoño');
    expect((await visitor.request.get(url('/help/' + space.id + '/docs/' + other.id))).status()).toBe(404);
    await page.bringToFront();
    await workspacePanel.getByRole('button', { name: 'Copiar enlace público' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(publicUrl);
    await workspacePanel.getByRole('button', { name: 'Sitio público del espacio' }).click();
    await expect(workspacePanel.getByRole('link', { name: 'Abrir sitio público' })).toHaveAttribute('href', url('/help/' + space.id));
    await workspacePanel.getByRole('button', { name: /Notas de otoño/ }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(workspacePanel.getByRole('button', { name: 'Retirar publicación' })).toBeInViewport();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('publicar-movil.png') });
    await workspacePanel.getByRole('button', { name: 'Retirar publicación' }).click();
    await expect(workspacePanel.getByRole('button', { name: 'Publicar página', exact: true })).toBeVisible();
    expect((await visitor.request.get(publicUrl!)).status()).toBe(404);
    await page.keyboard.press('Escape');
    await expect(workspacePanel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Compartir espacio', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Abrir navegación', exact: true }).click();
    await expect(treeNote).toHaveAccessibleDescription('Compartido con personas');
  } finally { await reader.close(); await teammate.close(); await visitor.close(); }
});

test('the workspace name opens the marked home page from the header and mobile sidebar', async ({ page }, info) => {
  await registerTestAccount(page.request, identity('Administradora'));
  const name = 'Taller de lectura';
  const space = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name });
  const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, kind: 'folder', title: 'Cuaderno' });
  const createPage = (title: string) => api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, parentId: folder.id, title });
  const first = await createPage('Bienvenida'), second = await createPage('Lecturas');
  const documentUrl = (id: string) => url(`/app?workspace=${space.id}&document=${id}`);
  const sidebar = page.getByRole('complementary', { name: 'Navegación principal' });
  const tree = sidebar.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
  const badge = (id: string) => tree.locator(`[data-document-id="${id}"]`).getByRole('img', { name: 'Página de inicio' });
  const headerName = page.getByRole('navigation', { name: 'Ubicación' }).getByRole('link', { name, exact: true });
  async function changeHome(action: string) {
    await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Organizar', exact: true }).click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  }

  await page.goto(documentUrl(first.id));
  await changeHome('Establecer como página de inicio');
  await expect(badge(first.id)).toBeVisible();
  await tree.getByRole('button', { name: 'Lecturas', exact: true }).click();
  await expect(page).toHaveURL(documentUrl(second.id));
  await headerName.click();
  await expect(page).toHaveURL(documentUrl(first.id));
  await tree.getByRole('button', { name: 'Lecturas', exact: true }).click();
  await changeHome('Establecer como página de inicio');
  await expect(badge(second.id)).toBeVisible();
  await expect(badge(first.id)).toHaveCount(0);
  await page.reload();
  await expect(badge(second.id)).toBeVisible();

  await tree.getByRole('button', { name: 'Cuaderno', exact: true }).click();
  await expect(page).toHaveURL(documentUrl(folder.id));
  await page.setViewportSize({ width: 390, height: 844 });
  const navigation = page.getByRole('button', { name: 'Abrir navegación', exact: true });
  await navigation.click();
  await expect(sidebar).toBeInViewport({ ratio: 1 });
  await expect(badge(second.id)).toBeVisible();
  const gap = await badge(second.id).evaluate(house =>
    house.getBoundingClientRect().left - house.previousElementSibling!.getBoundingClientRect().right);
  expect(gap).toBeLessThanOrEqual(12);
  await page.screenshot({ path: info.outputPath('home-sidebar-mobile.png'), animations: 'disabled' });
  await sidebar.getByRole('link', { name, exact: true }).click();
  await expect(page).toHaveURL(documentUrl(second.id));
  await expect(navigation).toHaveAttribute('aria-expanded', 'false');

  await page.setViewportSize({ width: 1280, height: 800 });
  await changeHome('Quitar como página de inicio');
  await expect(badge(second.id)).toHaveCount(0);
  await headerName.click();
  await expect(page).toHaveURL(url(`/app?workspace=${space.id}&view=all`));
});

test('a new invitee registers, configures a personal space and discovers the classroom and companion', async ({ page, browser }) => {
  const owner = identity('Docente'), student = identity('Alumno');
  const visitor = await browser.newContext({ locale: 'es-MX', reducedMotion: 'reduce' });
  try {
    await registerTestAccount(page.request, owner);
    const space = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: 'Clases de matematicas' });
    const home = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: space.id, title: 'Guía de bienvenida', markdown: 'Empieza aquí.' });
    await page.goto(url('/app?workspace=' + space.id + '&document=' + home.id));
    await page.getByRole('button', { name: 'Opciones del documento', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Organizar' }).click();
    await page.getByRole('menuitem', { name: 'Establecer como página de inicio' }).click();
    await expect(page.getByText('Página de inicio actualizada.')).toBeVisible();
    const endpoint = '/api/workspaces/' + space.id + '/invite-link';
    const { url: invitation } = await api<{ url: string }>(page.request, endpoint, 'POST', {});
    const join = await visitor.newPage();
    await join.goto(invitation);
    await expect(join.getByRole('heading', { name: 'Para ver el workspace Clases de matematicas crea una cuenta.' })).toBeVisible();
    await expect(join.getByText('Docente te invita con el rol de lector.')).toBeVisible();
    await expect(join.locator('meta[property="og:url"]')).toHaveAttribute('content', invitation);
    await expect(join.locator('meta[property="og:image"]')).toHaveAttribute('content', url('/brand/invitation.png'));
    await join.getByLabel('Correo electrónico').fill(student.email);
    await join.getByRole('button', { name: 'Enviar enlace de activación' }).click();
    await expect(join.getByRole('heading', { name: 'Revisa tu correo.' })).toBeVisible();
    await join.goto((await emailLink(visitor.request, student.email)).href);
    await join.getByLabel('Nombre', { exact: true }).fill(student.name);
    await join.getByLabel('Contraseña', { exact: true }).fill(student.password);
    await join.getByLabel('Confirmar contraseña').fill(student.password);
    await join.getByRole('button', { name: 'Activar mi cuenta' }).click();
    await expect(join.getByLabel('Correo electrónico')).toHaveValue(student.email);
    await join.getByLabel('Contraseña', { exact: true }).fill(student.password);
    await join.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await join.getByRole('button', { name: 'Aceptar invitación' }).click();
    await join.getByRole('button', { name: 'Continuar', exact: true }).click();
    await join.getByRole('button', { name: 'Continuar', exact: true }).click();
    await join.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(join.getByRole('radio', { name: /Ollama/ })).toBeChecked();
    await join.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
    await join.getByRole('button', { name: 'Continuar sin instalar' }).click();
    const tour = join.locator('.amate-invitation-tour');
    await expect(tour).toContainText('Clases de matematicas');
    await tour.getByRole('button', { name: 'Siguiente' }).click();
    await expect(tour).toContainText('Tu espacio personal');
    await tour.getByRole('button', { name: 'Siguiente' }).click();
    await expect(tour).toContainText('Tu compañero Amber');
    await tour.getByRole('button', { name: 'Listo' }).click();
    await expect(join).toHaveURL(url('/app?workspace=' + space.id + '&document=' + home.id));
    await expect(join.getByRole('button', { name: 'Abrir Amber' })).toBeVisible();
    await join.getByRole('button', { name: 'Cambiar de espacio' }).click();
    await join.getByRole('menuitem', { name: /Mi espacio/ }).click();
    await expect(join.locator('.workspace-switcher')).toContainText('Mi espacio');
    const { user } = await api<{ user: { id: string } }>(visitor.request, '/api/auth/get-session');
    await api(page.request, '/api/workspaces/' + space.id + '/members', 'DELETE', { userId: user.id });
    await join.goto(invitation);
    await expect(join.getByRole('button', { name: 'Aceptar invitación' })).toHaveCount(0);
    await expect(join.getByRole('heading')).toContainText('enlace');
  } finally { await visitor.close(); }
});

test('an operations team prepares a release, navigates to a passage and reuses a folder', async ({ page }) => {
  await registerTestAccount(page.request, identity('Responsable'));
  const w = await api<{ id: string }>(page.request, '/api/workspaces', 'POST', { name: 'Operaciones' });
  const folder = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: w.id, kind: 'folder', title: 'Protocolos' });
  const doc = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: w.id, parentId: folder.id, title: 'Recepción',
    markdown: '# Contexto\n\n' + 'Antecedentes del protocolo.\n\n'.repeat(35) + '## Control de entrada\n\nConsulta el folio heliotropo.' });
  const hidden = await api<{ id: string }>(page.request, '/api/documents', 'POST', { workspaceId: w.id, parentId: folder.id, title: 'Contratos internos' });
  await api(page.request, '/api/documents/' + hidden.id + '/publication', 'PATCH', { mode: 'private' });
  const route = (id: string) => url('/app?workspace=' + w.id + '&document=' + id);
  await page.goto(route(folder.id));
  await openNodeShare(page, 'Protocolos');
  await page.getByRole('tab', { name: 'Publicar', exact: true }).click();
  await page.locator('.share-impact summary').click();
  await expect(page.locator('.share-impact li').filter({ hasText: 'Contratos internos' })).toContainText('Solo miembros del espacio');
  await expect(page.locator('.share-impact li').filter({ hasText: 'Recepción' })).toContainText('Publicado en la web');
  await page.getByRole('button', { name: 'Publicar carpeta', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Ver como visitante' })).toBeVisible();
  await page.goto(route(doc.id));
  await page.getByRole('button', { name: 'Compartir página', exact: true }).click();
  await page.getByRole('tab', { name: 'Publicar', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Publicar por versiones' }).check();
  await expect(page.getByText('Versión 1', { exact: true })).toBeVisible();
  const visitor = await page.context().newPage();
  try {
    const href = await page.getByRole('link', { name: 'Ver como visitante' }).getAttribute('href');
    await visitor.goto(href!);
    await expect(visitor.getByRole('link', { name: 'Inicia sesión', exact: true })).toBeVisible();
    await expect(visitor.getByRole('textbox', { name: 'Escribe un comentario' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await api(page.request, '/api/documents/' + doc.id, 'PATCH', { title: 'Protocolo vigente', expectedRevision: 0, operationId: randomUUID() });
    await visitor.reload();
    await expect(visitor.getByRole('heading', { name: 'Recepción', exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Compartir página', exact: true }).click();
    await page.getByRole('tab', { name: 'Publicar', exact: true }).click();
    await page.getByRole('button', { name: 'Publicar cambios' }).click();
    await expect(page.getByText('Versión 2', { exact: true })).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByRole('heading', { name: 'Protocolo vigente', exact: true })).toBeVisible();
  } finally { await visitor.close(); }
  await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.locator('[data-ambar-control="search"]').click();
  await page.getByRole('textbox', { name: 'Buscar documentos' }).fill('heliotropo');
  const hit = page.getByRole('button', { name: 'Protocolo vigente', exact: true });
  await expect(hit).toContainText('Consulta el folio heliotropo');
  await hit.click();
  await expect(page).toHaveURL(/section=/);
  await expect(page.locator('[data-reading-content]').getByRole('heading', { name: 'Control de entrada' })).toBeInViewport();

  await page.goto(route(folder.id));
  await page.getByRole('button', { name: 'Opciones de la carpeta' }).click();
  await page.getByRole('menuitem', { name: 'Exportar y reutilizar' }).click();
  await page.getByRole('menuitem', { name: 'Guardar como plantilla' }).click();
  await page.getByLabel('Nombre de la plantilla').fill('Entrega de proyecto');
  await page.getByRole('button', { name: 'Guardar como plantilla', exact: true }).click();
  await expect(page.getByText('Plantilla guardada.', { exact: true })).toBeVisible();
  await createFromSidebar(page, 'Crear desde plantilla');
  await expect(page.getByLabel('Ubicación de destino')).toHaveValue(folder.id);
  await page.getByLabel('Nombre de la copia').fill('Entrega de diciembre');
  await page.getByRole('dialog').getByRole('button', { name: 'Crear desde plantilla' }).click();
  await expect(page).not.toHaveURL(route(folder.id));
  await expect(page.getByRole('button', { name: 'Opciones de Entrega de diciembre', exact: true })).toBeVisible();
  const copyId = new URL(page.url()).searchParams.get('document');
  expect((await page.request.get(url('/help/' + w.id + '/docs/' + copyId))).status()).toBe(404);
  await page.route('**/scriba?connection', route => route.fulfill({ status: 503, json: { error: { message: 'No se pudo conectar con el proveedor del modelo.' } } }));
  await page.locator('.scriba-trigger').click();
  await expect(page.getByText('No se pudo conectar con el proveedor del modelo.', { exact: false })).toBeVisible();
});
