'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { useRouter } from 'next/navigation';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, Languages } from 'lucide-react';
import { format, options, type Values } from './messages';
import { isLocale, localeCookie, resolveLocale, type Locale } from './locale';
import { displayCompanionName } from '../lib/scriba/companion-name';

export const CompanionNameContext = createContext<string | null>(null);

export function clientLocale(): Locale {
  return typeof document === 'undefined' ? 'es' : resolveLocale(document.documentElement.lang, navigator.languages.join(','));
}
export function clientT(message: string, values?: Values) {
  const name = message.includes('Ambar') && typeof document !== 'undefined' && document.getElementById('companion-scope')?.dataset.companionName;
  return format(clientLocale(), message, name ? { companion: name, ...values } : values);
}

export function LanguageProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const [instance] = useState(() => { const value = createInstance(); void value.init({ ...options, lng: locale }); return value; });
  useEffect(() => { void instance.changeLanguage(locale); document.documentElement.lang = locale; }, [instance, locale]);
  return <I18nextProvider i18n={instance}>{children}</I18nextProvider>;
}
export function useT() {
  const { t, i18n } = useTranslation();
  const name = useContext(CompanionNameContext);
  const companion = displayCompanionName(name, i18n.language === 'en' ? 'en' : 'es');
  return useCallback((message: string, values?: Values): string => String(t(message, { companion, ...values, defaultValue: message })), [t, companion]);
}
export function useAppLanguage() {
  const { i18n } = useTranslation();
  const router = useRouter();
  const locale = isLocale(i18n.language) ? i18n.language : 'es';
  function select(value: string) {
    if (!isLocale(value)) return;
    document.cookie = `${localeCookie}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
    document.documentElement.lang = value;
    void i18n.changeLanguage(value);
    router.refresh();
  }
  return { locale, select };
}

export const appLanguages = [['es', 'Español'], ['en', 'English']] as const;

export function LanguageToggle() {
  const t = useT();
  const { locale, select } = useAppLanguage();
  const label = t('Cambiar idioma');
  return <DropdownMenu.Root><DropdownMenu.Trigger className="language-toggle" aria-label={label} title={label}><Languages size={15} aria-hidden="true" /><span>{locale.toUpperCase()}</span></DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content" align="end" sideOffset={6} aria-label={t('Idioma')}><DropdownMenu.RadioGroup value={locale} onValueChange={select}>{appLanguages.map(([value, label]) => <DropdownMenu.RadioItem key={value} value={value} className="dropdown-item" lang={value}>{label}<DropdownMenu.ItemIndicator className="ml-auto"><Check size={14} aria-hidden="true" /></DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>)}</DropdownMenu.RadioGroup></DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>;
}
