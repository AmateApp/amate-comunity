import { appName } from '../lib/app-name';
import { createInstance } from 'i18next';
import es from './es.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };
import type { Locale } from './locale';
import { displayCompanionName } from '../lib/scriba/companion-name';

export const resources = { es: { translation: es }, en: { translation: en } };
export const options = { resources, fallbackLng: 'es', keySeparator: false as const, nsSeparator: false as const, interpolation: { escapeValue: false, defaultVariables: { appName } }, initAsync: false };
// Immutable catalogs: every call supplies its locale, so concurrent users never share a selected language.
const messages = createInstance();
void messages.init(options);
export type Values = Record<string, unknown>;
export function format(locale: Locale, message: string, values?: Values): string {
  return String(messages.t(message, { companion: displayCompanionName(null, locale), ...values, lng: locale, defaultValue: message }));
}
