import type { Locator, Page } from '@playwright/test';
/** Select the visible option in the shared Radix/shadcn select, including dialogs. */
export async function chooseSelect(page: Page, trigger: Locator, label: string | RegExp) {
  await trigger.click();
  await page.getByRole('option', { name: label, exact: true }).click();
}
