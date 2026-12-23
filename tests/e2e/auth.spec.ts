import { openSidebarTools } from '../support/sidebar';
import { chooseSelect } from "../support/select-choice";
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { emailLink, registerTestAccount } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl) throw new Error('WEB_URL is required for disposable authentication tests.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, webUrl).toString();
test.beforeEach(async ({ context }, info) => {
  // Each disposable browser represents a separate client; keep the real login limits.
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': `192.0.2.${1 + (info.line + info.retry * 20) % 250}` });
});

test('login and signup show the enabled sign-in methods and honor their configuration', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const googleConfigured = Boolean(process.env.AUTH_GOOGLE_CLIENT_ID && process.env.AUTH_GOOGLE_CLIENT_SECRET);
  const appleVisible = process.env.AUTH_APPLE_ENABLED === 'true';
  for (const [path, theme] of [['/sign-in', 'light'], ['/sign-up', 'dark']] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(url(path));
    const google = page.getByRole('button', { name: 'Continuar con Google', exact: true });
    const apple = page.getByRole('button', { name: 'Continuar con Apple', exact: true });
    if (googleConfigured) {
      await expect(google).toBeVisible();
      await expect(google).toBeEnabled();
      await expect(google).toHaveCSS('border-radius', '999px');
      await expect.poll(() => google.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    } else {
      await expect(page.locator('.auth-provider-google')).toHaveCount(0);
    }
    await expect(page.locator('.auth-providers')).toHaveCount(googleConfigured || appleVisible ? 1 : 0);
    await expect(page.getByLabel('Correo electrónico')).toBeVisible();
    if (appleVisible) {
      await expect(apple).toBeVisible();
      await expect(apple).toHaveCSS('border-radius', '999px');
      await expect(apple.locator('.auth-provider-apple-icon')).toHaveCSS('background-image', new RegExp(`apple-logo-${theme}\\.png`));
      expect((await page.request.get(url(`/auth/apple-logo-${theme}.png`))).ok()).toBe(true);
      await expect(apple).toBeDisabled();
    } else {
      await expect(apple).toHaveCount(0);
    }
    await expect(page.locator('#auth-provider-status')).toHaveCount(appleVisible ? 1 : 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  if (!appleVisible) {
    const response = await page.request.post(url('/api/auth/sign-in/social'), { headers: { Origin: origin }, data: { provider: 'apple' } });
    expect(response.status()).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'PROVIDER_NOT_FOUND' });
  }
  if (googleConfigured) {
    await page.route('https://accounts.google.com/**', route => route.fulfill({ body: 'Google OAuth' }));
    await page.getByRole('button', { name: 'Continuar con Google', exact: true }).click();
    await page.waitForURL('https://accounts.google.com/**');
    expect(new URL(page.url()).searchParams.get('redirect_uri')).toBe(url('/api/auth/callback/google'));
  }
});

test('a disposable user activates by email, confirms a password, then signs in explicitly', async ({ page }, info) => {
  const suffix = randomUUID(), email = `auth-${suffix}@example.test`, name = `Prueba ${suffix.slice(0, 8)}`, password = `Amate-test-${suffix}!`;
  await page.goto(url('/sign-up'));
  await expect(page.getByLabel('Contraseña', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Nombre', { exact: true })).toHaveCount(0);
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByRole('button', { name: 'Enviar enlace de activación', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Revisa tu correo.' })).toBeVisible();
  expect(await (await page.request.get(url('/api/auth/get-session'))).json()).toBeNull();
  const link = await emailLink(page.request, email);
  await page.goto(link.toString());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByLabel('Confirmar contraseña', { exact: true }).fill('Una contraseña diferente');
  await page.getByRole('button', { name: 'Activar mi cuenta', exact: true }).click();
  await expect(page.getByRole('alert', { name: 'Error del formulario' })).toContainText('no coinciden');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('activation-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByLabel('Confirmar contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Activar mi cuenta', exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in\?activated=1$/);
  await expect(page.getByRole('status')).toContainText('cuenta está activa');
  expect(await (await page.request.get(url('/api/auth/get-session'))).json()).toBeNull();
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page).toHaveURL(/\/app(?:\?|$)/);
  await expect(page.getByText(/En a·mate, personas y agentes leen y escriben juntos/)).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByRole('radio', { name: /Ollama/ })).toBeChecked();
  await page.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
  await page.getByRole('button', { name: 'Continuar sin instalar' }).click();
  await expect(page.getByRole('button', { name: 'Abrir Amber', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  const accountMenu = page.getByRole('button', { name: `Menú de cuenta de ${name}`, exact: true });
  await expect(accountMenu.locator('strong')).toHaveText('Prueba');
  await expect(page.getByLabel('Título de la página')).toHaveValue('Tu primer documento');
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('En a·mate, tú y tus agentes');
  await expect(page.locator('.sidebar-pages').getByRole('button', { name: 'Primeros pasos en a·mate', exact: true })).toBeVisible();
  await expect(page.locator('.sidebar-pages').getByRole('button', { name: 'Para desarrolladores', exact: true })).toHaveCount(0);
  await accountMenu.click();
  await page.getByRole('menuitem', { name: 'Perfil', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Perfil', exact: true })).toBeVisible();
  await accountMenu.click();
  await page.getByRole('menuitem', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  expect(await (await page.request.get(url('/api/auth/get-session'))).json()).toBeNull();
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page).toHaveURL(/\/app(?:\?|$)/);
});

test('an incorrect password leaves the browser unauthenticated', async ({ page, request }) => {
  const email = `negative-${randomUUID()}@example.test`;
  await registerTestAccount(request, { name: 'Cuenta temporal', email, password: `Valid-${randomUUID()}!` });
  await page.goto(url('/sign-in'));
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill('Incorrect-password-123!');
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page.getByRole('alert', { name: 'Error del formulario' })).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in/);
  expect(await (await page.request.get(url('/api/auth/get-session'))).json()).toBeNull();
});

test('recovers a password by email and revokes the old browser session', async ({ page }) => {
  const email = `recovery-${randomUUID()}@example.test`, oldPassword = `Before-${randomUUID()}!`, password = `After-${randomUUID()}!`;
  await registerTestAccount(page.request, { name: 'Recuperación temporal', email, password: oldPassword });
  await page.goto(url('/sign-in'));
  await page.getByRole('link', { name: 'Olvidé mi contraseña' }).click();
  await expect(page.getByRole('heading', { name: 'Recupera tu contraseña.' })).toBeVisible();
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByRole('button', { name: 'Enviar enlace de recuperación' }).click();
  await expect(page.getByRole('status')).toContainText('Si existe una cuenta');
  await page.goto((await emailLink(page.request, email, '/reset-password')).toString());
  const passwordField = page.getByLabel('Contraseña', { exact: true });
  const confirmationField = page.getByLabel('Confirmar contraseña', { exact: true });
  const showPassword = page.getByRole('button', { name: 'Mostrar contraseña', exact: true });
  const hidePassword = page.getByRole('button', { name: 'Ocultar contraseña', exact: true });
  await expect(passwordField).toHaveAttribute('type', 'password');
  await expect(confirmationField).toHaveAttribute('type', 'password');
  await passwordField.fill(password);
  await confirmationField.fill(password);
  await showPassword.click();
  await expect(passwordField).toHaveAttribute('type', 'text');
  await expect(passwordField).toHaveValue(password);
  await expect(confirmationField).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Mostrar confirmación de contraseña' }).press('Space');
  await expect(confirmationField).toHaveAttribute('type', 'text');
  await expect(confirmationField).toHaveValue(password);
  await hidePassword.click();
  await expect(passwordField).toHaveAttribute('type', 'password');
  await expect(confirmationField).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(page).toHaveURL(/\/sign-in\?reset=1$/);
  expect(await (await page.request.get(url('/api/auth/get-session'))).json()).toBeNull();
  await page.getByLabel('Correo electrónico').fill(email);
  await expect(passwordField).toHaveAttribute('type', 'password');
  await passwordField.fill(oldPassword);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page.getByRole('alert', { name: 'Error del formulario' })).toBeVisible();
  await passwordField.fill(password);
  await showPassword.press('Enter');
  await expect(passwordField).toHaveAttribute('type', 'text');
  await expect(passwordField).toHaveValue(password);
  await hidePassword.click();
  await expect(passwordField).toHaveAttribute('type', 'password');
  await expect(passwordField).toHaveValue(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page).toHaveURL(/\/app(?:\?|$)/);
});

test('invites a new collaborator who activates an account and signs into the assigned workspace', async ({ page, browser }, info) => {
  const ownerEmail = `owner-${randomUUID()}@example.test`, email = `collaborator-${randomUUID()}@example.test`, password = `Collaborator-${randomUUID()}!`;
  await registerTestAccount(page.request, { name: 'Administradora temporal', email: ownerEmail, password: `Owner-${randomUUID()}!` });
  const created = await page.request.post(url('/api/workspaces'), { headers: { Origin: origin }, data: { name: 'Equipo por invitación' } });
  expect(created.ok()).toBeTruthy(); const workspace = await created.json() as { id: string };
  await page.goto(url(`/app?workspace=${workspace.id}`));
  await openSidebarTools(page);
  await page.getByRole('button', { name: 'Miembros del espacio' }).click();
  await page.getByRole('button', { name: 'Invitar', exact: true }).click();
  await page.getByLabel('Invitar por correo').fill(email);
  await chooseSelect(page, page.getByLabel('Rol del nuevo miembro'), 'Lector');
  await page.getByRole('button', { name: 'Invitar', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Invitaciones pendientes' })).toContainText(email);
  const pendingRole = page.getByRole('combobox', { name: 'Rol de ' + email, exact: true });
  await chooseSelect(page, pendingRole, 'Lector avanzado');
  await expect(pendingRole).toHaveText('Lector avanzado');
  await page.screenshot({ path: info.outputPath('pending-invitation.png'), fullPage: true });
  const context = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '203.0.113.230' } });
  try {
    const collaborator = await context.newPage();
    await collaborator.goto((await emailLink(page.request, email, '/invitation')).toString());
    await collaborator.getByLabel('Nombre', { exact: true }).fill('Colaboradora temporal');
    await collaborator.getByLabel('Contraseña', { exact: true }).fill(password);
    await collaborator.getByLabel('Confirmar contraseña', { exact: true }).fill(password);
    await collaborator.getByRole('button', { name: 'Crear cuenta y aceptar', exact: true }).click();
    await expect(collaborator).toHaveURL(/\/sign-in\?activated=1&workspace=/);
    expect(await (await collaborator.request.get(url('/api/auth/get-session'))).json()).toBeNull();
    await collaborator.getByLabel('Correo electrónico').fill(email);
    await collaborator.getByLabel('Contraseña', { exact: true }).fill(password);
    await collaborator.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await expect(collaborator).toHaveURL(current => current.pathname === '/app'
      && current.searchParams.get('workspace') === workspace.id
      && current.searchParams.get('tour') === 'invitation');
    await collaborator.getByRole('button', { name: 'Continuar', exact: true }).click();
    await collaborator.getByRole('button', { name: 'Continuar', exact: true }).click();
    await collaborator.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(collaborator.getByRole('radio', { name: /Ollama/ })).toBeChecked();
    await collaborator.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
    await collaborator.getByRole('button', { name: 'Continuar sin instalar' }).click();
    await expect(collaborator.locator('.amate-invitation-tour')).toContainText('Equipo por invitación');
    await expect(collaborator.getByRole('button', { name: 'Abrir Amber' })).toBeVisible();
    const memberships = await (await collaborator.request.get(url('/api/workspaces'))).json();
    expect(memberships).toContainEqual(expect.objectContaining({ id: workspace.id, role: 'reader' }));
    const denied = await collaborator.request.post(url('/api/documents'), { headers: { Origin: origin }, data: { workspaceId: workspace.id, title: 'Sin permiso' } });
    expect(denied.status()).toBe(403);
    expect(await (await page.request.get(url(`/api/workspaces/${workspace.id}/invitations`))).json()).toEqual([]);
    await page.bringToFront();
    await expect(page.locator('.share-person').filter({ hasText: email })).toContainText('Con acceso', { timeout: 35_000 });
    await expect(page.getByRole('region', { name: 'Invitaciones pendientes' })).toHaveCount(0);
  } finally { await context.close(); }
});
