export const locales = ['es', 'en'] as const;
export type Locale = typeof locales[number];
export const localeCookie = 'amate_locale';
export const defaultLocale: Locale = 'en';

export function isLocale(value: unknown): value is Locale { return value === 'es' || value === 'en'; }

/** Explicit choice wins; regional variants follow the browser's ranked preferences. */
export function resolveLocale(preference?: string | null, acceptLanguage = ''): Locale {
  if (isLocale(preference)) return preference;
  const languages = acceptLanguage.split(',').map((entry, index) => {
    const [tag, ...parameters] = entry.trim().split(';');
    const quality = parameters.find(value => value.trim().startsWith('q='));
    const weight = quality ? Number(quality.trim().slice(2)) : 1;
    return { language: tag.toLowerCase().split('-')[0], weight, index };
  }).filter(value => Number.isFinite(value.weight) && value.weight > 0 && value.weight <= 1).sort((a, b) => b.weight - a.weight || a.index - b.index);
  return languages.find(value => isLocale(value.language))?.language as Locale | undefined ?? defaultLocale;
}
export function requestLocale(headers: Headers): Locale {
  const preference = headers.get('cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(`${localeCookie}=`))?.slice(localeCookie.length + 1);
  return resolveLocale(preference, headers.get('accept-language') ?? '');
}
