import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { registerTestAccount, emailLink } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL!).origin;
const url = (path: string) => new URL(path, origin).toString();
test.use({ locale: 'en-US' });
const identity = () => { const id = randomUUID(); return { name: 'Locale test', email: `locale-${id}@example.test`, password: `Locale-${id}!` }; };
async function api<T>(request: APIRequestContext, path: string, data?: unknown): Promise<T> {
  const response = data ? await request.post(url(path), { headers: { Origin: origin }, data }) : await request.get(url(path));
  expect(response.ok(), await response.text()).toBeTruthy(); return await response.json() as T;
}
async function choose(page: Page, language: 'English' | 'Español') {
  const location = new URL(page.url());
  const workspace = location.pathname === '/app';
  const openSettings = workspace && location.searchParams.get('view') !== 'settings';
  if (openSettings) await page.getByRole('button', { name: /^(Open settings|Abrir configuración)$/ }).click();
  if (workspace) await page.getByRole('combobox', { name: /^(App language|Idioma de la aplicación)$/ }).click();
  else await page.getByRole('button', { name: /^(Change language|Cambiar idioma)$/ }).click();
  // Workspace tabs update local history. Finish the locale's server refresh before navigating again.
  const refreshed = workspace ? page.waitForResponse(response =>
    new URL(response.url()).pathname === '/app' && response.request().headers().rsc === '1') : undefined;
  await page.getByRole(workspace ? 'option' : 'menuitemradio', { name: language, exact: true }).click();
  if (refreshed) await (await refreshed).finished();
  await expect(page.locator('html')).toHaveAttribute('lang', language === 'English' ? 'en' : 'es');
  if (openSettings) await page.getByRole('button', { name: /^(Volver al espacio|Back to workspace)$/ }).click();
}

test('the copilot and its existing private folder follow the active language', async ({ page }) => {
  await registerTestAccount(page.request, identity());
  const [workspace] = await api<{ id: string }[]>(page.request, '/api/workspaces');
  await page.goto(url('/app?view=agents&workspace=' + workspace.id));
  await expect(page.getByRole('heading', { name: 'Amber', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open Amber', exact: true }).click();
  const chat = page.getByRole('dialog', { name: /^(Amber|Ambar)$/ });
  await expect(chat).toHaveAccessibleName('Amber');
  await expect(chat.getByRole('textbox', { name: 'Message for Amber' })).toBeVisible();
  await chat.getByRole('button', { name: 'Conversation options' }).click();
  const memory = page.getByRole('menuitemcheckbox', { name: 'Use memory in this chat' });
  await expect(memory).toBeChecked();
  await memory.click();
  await expect(memory).not.toBeChecked();
  await memory.press('Escape');
  await expect(chat.getByRole('button', { name: /Conversation context/ })).toHaveCount(0);
  await chat.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('tab', { name: 'Preferences', exact: true }).click();
  await choose(page, 'Español');
  await page.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
  await expect(chat).toHaveAccessibleName('Ambar');
  await expect(chat.getByRole('textbox', { name: 'Mensaje para Ambar' })).toBeVisible();
  await chat.getByRole('button', { name: 'Opciones de conversación' }).click();
  await page.getByRole('menuitem', { name: 'Abrir carpeta de memoria' }).click();
  await expect(page.getByRole('heading', { name: 'Memoria Ambar', exact: true })).toBeVisible();
  const folderId = new URL(page.url()).searchParams.get('document');
  expect(folderId).toBeTruthy();
  await choose(page, 'English');
  await expect(page.getByRole('heading', { name: 'Amber memory', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Amber memory · a·mate');
  expect(new URL(page.url()).searchParams.get('document')).toBe(folderId);
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Amber', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Amber' }).getByRole('heading', { name: 'Amber', exact: true })).toBeVisible();
});

test('English onboarding, live language selection, persistence and unchanged document content', async ({ page }, info) => {
  await registerTestAccount(page.request, identity());
  const [workspace] = await api<{ id: string; name: string }[]>(page.request, '/api/workspaces');
  expect(workspace.name).toBe('My workspace');
  const guides = await api<{ id: string; title: string }[]>(page.request, `/api/documents?workspaceId=${workspace.id}`);
  expect(guides).toHaveLength(4);
  expect(guides.map(guide => guide.title).sort()).toEqual(['Getting started with a·mate', 'Organize and share', 'Work with your agents', 'Your first document']);
  const welcome = guides.find(guide => guide.title === 'Your first document')!;
  expect(welcome).toBeDefined();
  const initial = await api<{ markdown: string }>(page.request, `/api/documents/${welcome.id}`);
  expect(initial.markdown).toContain('In a·mate, you and your agents');
  await page.goto(url(`/app?workspace=${workspace.id}&document=${welcome.id}`));
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await expect(page.getByRole('button', { name: /^Search documents/ })).toBeVisible();
  await expect(page.locator('.document-format-tag')).toHaveCount(0);
  await expect(page.locator('.document-history-button')).toHaveCount(0);
  await page.getByRole('button', { name: 'Document options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Document information', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Version history', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const content = page.getByLabel('Document content', { exact: true });
  await content.press('ControlOrMeta+End');
  await page.keyboard.insertText(' A user edit that must survive a language change.');
  await choose(page, 'Español');
  await expect(page.getByRole('button', { name: /^Buscar documentos/ })).toBeVisible();
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('A user edit that must survive a language change.');
  await expect(page.locator('.save-status')).toHaveText('Guardado');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByLabel('Título de la página')).toHaveValue('Your first document');
  await expect(page.locator('.workspace-header').getByRole('button', { name: 'Compartir página', exact: true })).toBeVisible();
  expect((await api<{ markdown: string }>(page.request, `/api/documents/${welcome.id}`)).markdown).toContain('A user edit that must survive a language change.');
  await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preferencias', exact: true })).toBeVisible();
  await expect(page.locator('.workspace-header .share-trigger')).toHaveCount(0);
  await choose(page, 'English');
  await expect(page.getByRole('tab', { name: 'Profile', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Agents', exact: true }).click();
  await page.getByRole('tab', { name: 'Connect new', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Connect your own agents', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Danger zone', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Delete account', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('english-settings-mobile.png'), fullPage: true, animations: 'disabled' });
});

test('explicit Spanish choice travels with activation email to a fresh English browser', async ({ page, browser }) => {
  const account = identity();
  await page.goto(url('/sign-up'));
  await expect(page.getByRole('heading', { name: 'Your space for ideas.' })).toBeVisible();
  await choose(page, 'Español');
  await page.getByLabel('Correo electrónico', { exact: true }).fill(account.email);
  await page.getByRole('button', { name: 'Enviar enlace de activación', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Revisa tu correo.' })).toBeVisible();
  const link = await emailLink(page.request, account.email);
  expect(link.searchParams.get('lang')).toBe('es');
  const other = await browser.newContext({ locale: 'en-GB' });
  try {
    const activation = await other.newPage();
    const response = await activation.goto(link.toString());
    expect(await response!.text()).toContain('<html lang="es"');
    await expect(activation.locator('html')).toHaveAttribute('lang', 'es');
    await activation.getByLabel('Nombre', { exact: true }).fill(account.name);
    await activation.getByLabel('Contraseña', { exact: true }).fill(account.password);
    await activation.getByLabel('Confirmar contraseña', { exact: true }).fill(account.password);
    await activation.getByRole('button', { name: 'Activar mi cuenta', exact: true }).click();
    await expect(activation).toHaveURL(/\/sign-in\?activated=1/);
    await activation.getByLabel('Correo electrónico', { exact: true }).fill(account.email);
    await activation.getByLabel('Contraseña', { exact: true }).fill(account.password);
    await activation.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await activation.getByRole('button', { name: 'Continuar', exact: true }).click();
    await activation.getByRole('button', { name: 'Continuar', exact: true }).click();
    await activation.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(activation.getByRole('radio', { name: /Ollama/ })).toBeChecked();
    await activation.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
    await activation.getByRole('button', { name: 'Continuar sin instalar' }).click();
    await expect(activation.getByLabel('Título de la página')).toHaveValue('Tu primer documento');
    const [workspace] = await api<{ name: string }[]>(other.request, '/api/workspaces');
    expect(workspace.name).toBe('Mi espacio');
  } finally { await other.close(); }
});

test('a new invited account gets guides in the recipient browser language', async ({ page, browser }) => {
  await registerTestAccount(page.request, identity());
  const [workspace] = await api<{ id: string }[]>(page.request, '/api/workspaces');
  const invited = identity();
  await api(page.request, `/api/workspaces/${workspace.id}/members`, { email: invited.email, role: 'editor' });
  const link = await emailLink(page.request, invited.email, '/invitation');
  const recipient = await browser.newContext({ locale: 'es-MX' });
  try {
    const invitation = await recipient.newPage();
    await invitation.goto(link.toString());
    await invitation.getByLabel('Nombre', { exact: true }).fill(invited.name);
    await invitation.getByLabel('Contraseña', { exact: true }).fill(invited.password);
    await invitation.getByLabel('Confirmar contraseña', { exact: true }).fill(invited.password);
    await invitation.getByRole('button', { name: 'Crear cuenta y aceptar', exact: true }).click();
    await expect(invitation).toHaveURL(/\/sign-in\?activated=1&workspace=/);
    await api(recipient.request, '/api/auth/sign-in/email', { email: invited.email, password: invited.password });
    const personal = (await api<{ id: string; name: string }[]>(recipient.request, '/api/workspaces')).find(space => space.name === 'Mi espacio')!;
    expect(personal).toBeDefined();
    const guides = await api<{ title: string }[]>(recipient.request, `/api/documents?workspaceId=${personal.id}`);
    expect(guides).toHaveLength(4);
    expect(guides.map(guide => guide.title).sort()).toEqual(['Organiza y comparte', 'Primeros pasos en a·mate', 'Trabaja con tus agentes', 'Tu primer documento']);
  } finally { await recipient.close(); }
});

test('SSR negotiates regional preferences and uses English for unsupported languages', async ({ browser }) => {
  for (const [language, expected] of [['es-MX', 'es'], ['en-GB', 'en'], ['fr-FR', 'en']]) {
    const context = await browser.newContext({ locale: language });
    try {
      const page = await context.newPage();
      const response = await page.goto(url('/sign-in'));
      expect(await response!.text()).toContain(`<html lang="${expected}"`);
      await expect(page.getByRole('heading', { name: expected === 'es' ? 'Bienvenido de nuevo.' : 'Welcome back.' })).toBeVisible();
    } finally { await context.close(); }
  }
});

test('missing pages return a branded, localized 404 with a working way back', async ({ browser }, info) => {
  for (const [locale, colorScheme] of [['es-MX', 'light'], ['en-US', 'dark']] as const) {
    const context = await browser.newContext({ locale, colorScheme, viewport: { width: 320, height: 740 } });
    try {
      const page = await context.newPage();
      const response = await page.goto(url('/missing-' + randomUUID()));
      expect(response?.status()).toBe(404);
      const main = page.getByRole('main');
      const heading = locale === 'es-MX' ? 'Página no encontrada' : 'Page not found';
      await expect(main.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
      await expect(page).toHaveTitle(heading + ' · a·mate');
      await expect(main.getByRole('img', { name: 'a·mate' }).locator('.am-motion-logo-wordmark')).toBeVisible();
      await expect(main.getByText('404', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      await page.screenshot({ path: info.outputPath(`404-${locale}.png`) });
      const back = main.getByRole('link', { name: locale === 'es-MX' ? 'Volver a a·mate' : 'Back to a·mate' });
      await expect(back).toHaveAttribute('href', '/app');
      await back.click();
      await expect(page).toHaveURL(/\/sign-in\b/);
    } finally { await context.close(); }
  }
});
