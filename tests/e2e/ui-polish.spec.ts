import { openSidebarTools } from '../support/sidebar';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';
const webUrl = process.env.WEB_URL!;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('UI checks require disposable local services.');
const origin = new URL(webUrl).origin;

test('both themes show shortcut hints, the navbar order and padded shadcn selects', async ({ page }, info) => {
  await registerTestAccount(page.request, { name: 'Rita', email: `ux-${randomUUID()}@example.test`, password: `UX-${randomUUID()}!` });
  const space = await (await page.request.post(`${origin}/api/workspaces`, { headers: { Origin: origin }, data: { name: 'Ideas del equipo' } })).json() as { id: string };
  const doc = await (await page.request.post(`${origin}/api/documents`, { headers: { Origin: origin }, data: { workspaceId: space.id, title: 'Plan de trabajo', markdown: '# Ideas\n\nUna página para conversar.' } })).json() as { id: string };
  await page.goto(`${origin}/app?workspace=${space.id}&view=all`);
  const hints = page.locator('.overview-actions [data-slot="kbd"]');
  await expect(hints).toHaveCount(4);
  await expect(page.locator('.overview-actions [aria-keyshortcuts*="Meta+K"] kbd')).toHaveText(/^(⌘K|Ctrl\+K)$/);
  for (const theme of ['light', 'dark']) {
    await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
    await page.getByRole('tab', { name: 'Apariencia', exact: true }).click();
    await page.getByRole('radio', { name: theme === 'light' ? 'Tema claro' : 'Tema oscuro', exact: true }).check();
    await page.getByRole('button', { name: 'Volver al espacio', exact: true }).click();
    const readColors = () => hints.evaluateAll(elements => elements.map(element => {
      // Transparent shortcut backgrounds show the button beneath them. Let Chrome
      // composite the ancestor colors and convert CSS colors to sRGB for WCAG.
      const ctx = document.createElement('canvas').getContext('2d')!;
      const backgrounds = [];
      for (let node: Element | null = element; node; node = node.parentElement) backgrounds.push(getComputedStyle(node).backgroundColor);
      for (const paint of backgrounds.reverse()) { ctx.fillStyle = paint; ctx.fillRect(0, 0, 1, 1); }
      const pixel = () => Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
      const background = pixel();
      ctx.fillStyle = getComputedStyle(element).color; ctx.fillRect(0, 0, 1, 1);
      return { color: pixel(), background };
    }));
    const luminance = (color: number[]) => color.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    await expect.poll(async () => Math.min(...(await readColors()).map(({ color, background }) => {
      const fg = luminance(color), bg = luminance(background);
      return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
    }))).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ animations: 'disabled', path: info.outputPath(`shortcuts-${theme}.png`) });
  }
  await page.goto(`${origin}/app?workspace=${space.id}&document=${doc.id}`);
  await expect(page.getByRole('button', { name: 'Opciones del documento', exact: true })).toBeVisible();
  const actions = page.locator('.header-end');
  await expect(actions.getByRole('link', { name: 'Ir a los comentarios', exact: true })).toHaveCount(0);
  const highlights = actions.getByRole('button', { name: /^Subrayados/ });
  await expect(highlights).toHaveCSS('background-color', 'rgb(244, 223, 122)');
  const [marker, sharing, menu] = await Promise.all([
    highlights.boundingBox(),
    actions.getByRole('button', { name: 'Compartir página' }).boundingBox(),
    actions.getByRole('button', { name: 'Opciones del documento', exact: true }).boundingBox(),
  ]);
  expect(sharing!.x - (marker!.x + marker!.width)).toBeGreaterThanOrEqual(12);
  expect(menu!.x - (sharing!.x + sharing!.width)).toBeGreaterThanOrEqual(12);
  await openSidebarTools(page);
  await page.getByRole('button', { name: 'Miembros del espacio', exact: true }).click();
  await page.getByRole('button', { name: 'Invitar', exact: true }).click();
  const select = page.getByRole('combobox', { name: 'Rol del nuevo miembro', exact: true });
  await expect(select).toHaveAttribute('data-slot', 'select-trigger');
  expect(await select.evaluate(element => parseFloat(getComputedStyle(element).paddingRight))).toBeGreaterThanOrEqual(12);
  await select.click(); await page.getByRole('option', { name: 'Lector avanzado', exact: true }).click();
  await expect(select).toHaveText('Lector avanzado');
  await select.press('ArrowDown'); await page.getByRole('option', { name: 'Lector', exact: true }).press('Enter');
  await expect(select).toHaveText('Lector');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('select-mobile.png') });
});

test('the saved theme loads early and survives client rendering recovery', async ({ page }) => {
  const scriptErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error' && message.text().includes('Encountered a script tag')) scriptErrors.push(message.text());
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => localStorage.setItem('amate-theme', 'dark'));
  let resumeHydration!: () => void;
  const hydration = new Promise<void>(resolve => { resumeHydration = resolve; });
  await page.route(/\/_next\/static\/.*\.js(?:\?.*)?$/, async route => {
    await hydration;
    await route.continue();
  });
  const heading = page.getByRole('heading', { level: 1 });
  try {
    await page.goto(`${origin}/sign-in`, { waitUntil: 'commit' });
    await expect(heading).toBeVisible();
    await expect(page.locator('head script[src="/theme-init.js"]')).toHaveAttribute('blocking', 'render');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const serverHeading = await heading.innerText();
    await heading.evaluate(element => { element.textContent = 'Hydration recovery fixture'; });
    resumeHydration();
    await expect(heading).toHaveText(serverHeading);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(scriptErrors).toEqual([]);
  } finally { resumeHydration(); }
});
