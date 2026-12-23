import type { HighlightPage } from '@/lib/highlights';

export type HighlightItem = HighlightPage['items'][number];
export type Participant = Omit<HighlightItem['author'], 'source'> & { count: number };
export type Filter = 'all' | string[];
export function visibleKeys(filter: Filter, authors: Participant[]) {
  return filter === 'all' ? authors.map(a => a.key) : filter;
}
export function toggleAuthor(filter: Filter, authors: Participant[], key: string): string[] {
  const keys = visibleKeys(filter, authors);
  return keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key];
}
export function savedFilter(key: string, mine: string): Filter {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (raw === 'all' || Array.isArray(raw) && raw.every(k => typeof k === 'string')) return raw;
  } catch { /* The tab also works without local storage. */ }
  return [mine];
}
