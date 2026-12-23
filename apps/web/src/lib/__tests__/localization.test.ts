import { describe, expect, it } from 'vitest';
import { resolveLocale, requestLocale } from '../../i18n/locale';
import { format } from '../../i18n/messages';
import es from '../../i18n/es.json';
import en from '../../i18n/en.json';
import spanishGuides from '../onboarding/guides.json';
import englishGuides from '../onboarding/guides.en.json';
import { createDocument, readDocument } from '@amate/editor';
import { renderEmail } from '../email';

describe('English and Spanish localization', () => {
  it('prefers an explicit choice and negotiates regional tags by quality', () => {
    expect(resolveLocale('es', 'en-US,en;q=0.9')).toBe('es');
    expect(resolveLocale('en', 'es-MX,es;q=0.9')).toBe('en');
    expect(resolveLocale(null, 'fr-CA,es-MX;q=0.8,en;q=0.7')).toBe('es');
    expect(resolveLocale(null, 'es;q=0.2,en-GB;q=0.9')).toBe('en');
    expect(resolveLocale(null, 'es;q=0,en;q=1')).toBe('en');
    expect(resolveLocale('invalid', 'ja-JP')).toBe('en');
    expect(requestLocale(new Headers({ cookie: 'other=1; amate_locale=es', 'accept-language': 'en-US' }))).toBe('es');
  });
  it('isolates translations between concurrent languages, including interpolations and plurals', async () => {
    expect(await Promise.all(['en', 'es', 'en', 'es'].map(async locale => format(locale as 'en' | 'es', 'Nueva página')))).toEqual(['New page', 'Nueva página', 'New page', 'Nueva página']);
    expect(format('en', 'Último cambio de {{value0}}', { value0: 'María' })).toBe('Latest change by María');
    expect(format('en', 'blockEditorsCount', { count: 2 })).toBe('2 editors');
    expect(format('es', 'blockEditorsCount', { count: 2 })).toBe('2 editores');
  });
  it('keeps both catalogs complete with matching interpolation names', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    const variables = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort();
    for (const key of Object.keys(es) as (keyof typeof es)[]) {
      expect(en[key].length, key).toBeGreaterThan(0);
      expect(variables(en[key]), key).toEqual(variables(es[key]));
    }
  });
  it('provides the complete onboarding tree in both languages with valid canonical editor content', () => {
    expect(englishGuides.map(({ key, parentKey, kind }) => ({ key, parentKey, kind }))).toEqual(spanishGuides.map(({ key, parentKey, kind }) => ({ key, parentKey, kind })));
    expect(englishGuides).toHaveLength(5);
    expect(englishGuides.at(-1)).toMatchObject({ key: 'contributing', title: 'Contributing', parentKey: 'guide-0' });
    expect(englishGuides[0]).toMatchObject({ kind: 'folder', title: 'Getting started with {{appName}}' });
    expect(spanishGuides[0].title).toBe('Primeros pasos en {{appName}}');
    for (const guide of [...spanishGuides.slice(1), ...englishGuides.slice(1)]) {
      expect(guide).toMatchObject({ kind: 'page', parentKey: 'guide-0' });
      const document = createDocument(guide.markdown!);
      try { expect(readDocument(document).markdown.length, guide.title).toBeGreaterThan(50); }
      finally { document.destroy(); }
    }
  });
  it('localizes email content and language while escaping user-controlled text', () => {
    const message = renderEmail({ locale: 'en', to: 'local@example.test', subject: 'Activa tu cuenta de Amate', title: 'Tus ideas empiezan aquí.', description: '<script>untrusted</script>', action: 'Crear mi contraseña', expiry: 'Este enlace vence en una hora y solo puede utilizarse una vez.', url: 'https://example.test/activate', idempotencyKey: 'test' });
    expect(message.subject).toBe('Activate your a·mate account');
    expect(message.html).toContain('<html lang="en">');
    expect(message.text).toContain('Create my password');
    expect(message.html).toContain('&lt;script&gt;untrusted&lt;/script&gt;');
    expect(message.html).not.toContain('<script>');
  });
});
