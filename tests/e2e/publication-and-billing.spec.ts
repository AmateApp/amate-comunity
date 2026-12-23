import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

test.use({ serviceWorkers: 'block' });

test('an admin imports a PDF, publishes it, and can retract access from an anonymous visitor', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(120000);
  const origin = new URL(process.env.WEB_URL!).origin;
  const id = randomUUID();
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.247' });
  await registerTestAccount(page.request, {
    name: 'Acme Admin',
    email: 'support-' + id + '@example.test',
    password: 'Support-' + id + '!',
  });
  const create = async (path: string, data: object) => {
    const r = await page.request.post(origin + path, { headers: { Origin: origin }, data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const workspace = await create('/api/workspaces', { name: 'Acme' });
  const folder = await create('/api/documents', { workspaceId: workspace.id, kind: 'folder', title: 'Portal' });
  const hidden = await create('/api/documents', {
    workspaceId: workspace.id,
    title: 'Guía interna',
    markdown: 'Interno',
  });
  const guest = await browser.newContext({ locale: 'es-MX' });
  const reader = await guest.newPage();
  try {
    await page.goto(origin + '/app?workspace=' + workspace.id + '&document=' + folder.id);
    await expect(page.getByRole('button', { name: 'Compartir carpeta', exact: true })).toBeVisible();
    const pdfPage = await guest.newPage();
    await pdfPage.setContent('<h1>Autenticación de dos pasos</h1><p>Abre Seguridad y escanea el código QR.</p>');
    const pdf = await pdfPage.pdf();
    await pdfPage.close();
    await page
      .getByLabel('Importar Markdown, texto o PDF', { exact: true })
      .setInputFiles({ name: 'Autenticación.pdf', mimeType: 'application/pdf', buffer: pdf });
    await expect(page).toHaveURL(/document=/);
    await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(folder.id);
    const doc = new URL(page.url()).searchParams.get('document');
    const base = origin + '/help/' + workspace.id;
    expect((await guest.request.get(base + '/docs/' + doc)).status()).toBe(404);
    await page.goto(origin + '/app?workspace=' + workspace.id + '&document=' + folder.id);
    await page.getByRole('button', { name: 'Opciones de Portal', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Compartir', exact: true }).click();
    await page.getByRole('tab', { name: 'Publicar', exact: true }).click();
    await page.getByRole('button', { name: 'Publicar carpeta', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir enlace público' })).toBeVisible();
    await reader.goto(base + '/docs/' + doc);
    await expect(reader.getByRole('article')).toContainText('Seguridad');
    expect((await guest.request.get(base + '/docs/' + hidden.id)).status()).toBe(404);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await reader.goto(base);
    await expect(reader.getByRole('link', { name: 'Portal' })).toBeVisible();
    await expect(reader.getByText('Guía interna')).toHaveCount(0);
    await page.goto(origin + '/app?workspace=' + workspace.id + '&document=' + folder.id);
    await page.getByRole('button', { name: 'Opciones de Portal', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Compartir', exact: true }).click();
    await page.getByRole('tab', { name: 'Publicar', exact: true }).click();
    await page.getByRole('button', { name: 'Retirar publicación', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Publicar carpeta', exact: true })).toBeVisible();
    expect((await guest.request.get(base)).status()).toBe(404);
    expect((await guest.request.get(base + '/docs/' + doc)).status()).toBe(404);
    await reader.setViewportSize({ width: 390, height: 844 });
    await reader.screenshot({ path: info.outputPath('acme-mobile.png') });
    expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await reader.goto(origin + '/pricing');
    await expect(reader.locator('.pricing-offers h2')).toHaveText(['Community', 'Enterprise']);
    await expect(reader.getByText(/identidad visual de tu organización/)).toHaveCount(1);
    expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await reader.screenshot({ path: info.outputPath('pricing-mobile.png'), fullPage: true });
    await expect(reader.locator('a.button[href="/app"]')).toBeVisible();
  } finally {
    await guest.close();
  }
});

test('an admin sees the two editions, workspace usage and local storage', async ({ page }, info) => {
  const origin = new URL(process.env.WEB_URL!).origin;
  const id = randomUUID();
  await registerTestAccount(page.request, { name: 'Billing admin', email: id + '@example.test', password: 'Billing-' + id });
  const created = await page.request.post(origin + '/api/workspaces', { headers: { Origin: origin }, data: { name: 'Facturación' } });
  expect(created.ok()).toBe(true);
  const workspace = await created.json();
  const invite = await page.request.post(origin + '/api/workspaces/' + workspace.id + '/invitations', {
    headers: { Origin: origin }, data: { email: 'reserved-' + id + '@example.test', role: 'reader' },
  });
  expect(invite.ok()).toBe(true);
  const endpoint = '/api/workspaces/' + workspace.id + '/billing';
  expect((await page.request.post(endpoint + '/checkout', { headers: { Origin: origin }, data: {} })).status()).toBe(404);
  await page.goto(origin + '/app?view=settings&workspace=' + workspace.id + '&tab=plan');
  await expect(page.getByRole('heading', { name: 'Plan y consumo' })).toBeVisible();
  await expect(page.locator('.pricing-offers section')).toHaveCount(2);
  await expect(page.locator('.pricing-offers [aria-current]')).toContainText('Community');
  await expect(page.getByRole('heading', { name: 'Enterprise' })).toBeVisible();
  const usage = page.getByRole('button', { name: 'Consumo del espacio', exact: true });
  const seatsUsage = page.getByRole('article', { name: 'Asientos ocupados y reservados' });
  await expect(usage).toHaveAttribute('aria-expanded', 'true');
  await expect(seatsUsage.getByRole('meter')).toHaveAttribute('aria-valuetext', /^2 de /);
  await expect(seatsUsage.getByText('Invitaciones pendientes').locator('..')).toContainText('1');
  await expect(page.getByRole('article', { name: 'Documentos e imágenes' })).toContainText('Espacio disponible');
  await page.screenshot({ animations: 'disabled', path: info.outputPath('workspace-usage-desktop.png') });
  await usage.click();
  await expect(seatsUsage).toBeHidden();
  await page.getByRole('button', { name: 'Cambiar almacenamiento' }).click();
  await expect(page.getByRole('radio', { name: /En mi computadora/ })).toBeChecked();
  await page.getByRole('radio', { name: /En la nube/ }).check();
  await expect(page.getByLabel('Nombre del bucket')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('workspace-usage-mobile.png'), fullPage: true });
});
