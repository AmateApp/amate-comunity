import { resolveLocale } from '@/i18n/locale';

export function applicationAppearance() {
  const root = document.documentElement;
  const theme = root.dataset.theme;
  const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  return {
    theme: dark ? 'dark' as const : 'light' as const,
    language: resolveLocale(root.lang, navigator.languages.join(',')),
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
}

export function observeAppearance(update: () => void, signal: AbortSignal) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'lang'] });
  for (const query of ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']) {
    matchMedia(query).addEventListener('change', update, { signal });
  }
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
}
