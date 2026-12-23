import type { Locale } from '../../i18n/locale';

export const defaultCompanionName = 'Amber';
export const companionNameLimit = 48;
export function displayCompanionName(name: string | null, locale: Locale) {
  return name ?? (locale === 'es' ? 'Ambar' : defaultCompanionName);
}
