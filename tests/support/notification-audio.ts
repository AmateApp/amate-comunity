import type { Page } from '@playwright/test';

// Observe the real Web Audio output graph without replacing the context or its autoplay rules.
export async function observeChimes(page: Page) {
  await page.addInitScript(() => {
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      const data = document.documentElement.dataset;
      data.chimes = String(Number(data.chimes ?? 0) + 1);
      return create.call(this);
    };
  });
  return () => page.evaluate(() => Number(document.documentElement.dataset.chimes ?? 0));
}
