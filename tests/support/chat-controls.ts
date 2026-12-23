import type { Locator, Page } from '@playwright/test';

export async function conversationOption(page: Page, option: string) {
  await page.getByRole('button', { name: 'Opciones de conversación' }).click();
  await page.getByRole('menuitem', { name: option, exact: true }).click();
}

export async function viewActivity(page: Page, reply: Locator) {
  await reply.getByRole('button', { name: 'Opciones de respuesta' }).click();
  await page.getByRole('menuitem', { name: 'Ver actividad' }).click();
  return page.getByRole('dialog', { name: 'Ver actividad', exact: true });
}
