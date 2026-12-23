import type { Page } from '@playwright/test';

/** Follow the same disclosure on desktop and on the mobile navigation drawer. */
export async function openSidebarTools(page: Page) {
  const sidebar = page.getByRole('complementary', { name: /Navegación principal|Main navigation/ });
  const drawer = page.getByRole('button', { name: /^(Abrir navegación|Open navigation)$/ });
  if (await drawer.isVisible() && !await page.locator('.sidebar-open').count()) await drawer.click();
  const trigger = sidebar.getByRole('button', { name: /^(Más del espacio|More workspace tools)$/ });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
}

export async function createFromSidebar(page: Page, action: 'Nueva página' | 'Nueva carpeta' | 'Crear desde plantilla') {
  await page.getByRole('button', { name: 'Crear en Documentos', exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
