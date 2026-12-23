const english = document.documentElement.lang === 'en';

export function t(es: string, en: string) {
  return english ? en : es;
}
