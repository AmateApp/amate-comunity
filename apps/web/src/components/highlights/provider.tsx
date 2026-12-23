'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HighlightPage } from '@/lib/highlights';
import { request } from '../workspace/types';
import { savedFilter, visibleKeys, type Filter, type HighlightItem, type Participant } from './filter';
import './highlights.css';

type Highlights = {
  documentId: string; mine: string; authors: Participant[]; visible: HighlightItem[]; filter: Filter; items: HighlightItem[];
  choose: (filter: Filter) => void; refresh: () => void; ready: boolean; error: string;
};
const Context = createContext<Highlights | null>(null);
export const useHighlights = () => useContext(Context);
const empty: HighlightItem[] = [];

export function invalidateHighlights(documentId: string, delay = 0) {
  window.dispatchEvent(new CustomEvent('amate-highlights', { detail: { documentId, delay } }));
}

export function HighlightsProvider({ documentId, workspaceId, user, children }: {
  documentId?: string; workspaceId: string; user: { id: string; name: string; image?: string | null }; children: ReactNode;
}) {
  const key = 'amate:highlights:' + JSON.stringify([user.id, workspaceId, documentId]);
  const mine = 'user:' + user.id;
  const [selection, setSelection] = useState<{ key: string; filter: Filter }>();
  const [data, setData] = useState<{ key: string; items: HighlightItem[]; error: string }>();
  const choose = useCallback((filter: Filter) => {
    setSelection({ key, filter });
    try { localStorage.setItem(key, JSON.stringify(filter)); } catch { /* Keep the in-memory preference. */ }
  }, [key]);
  const refresh = useCallback(() => { if (documentId) invalidateHighlights(documentId); }, [documentId]);
  useEffect(() => {
    if (!documentId) return;
    const doc = documentId;
    const read = () => setSelection({ key, filter: savedFilter(key, mine) });
    read();
    const sync = (event: StorageEvent) => { if (!event.key || event.key === key) read(); };
    let timer: ReturnType<typeof setTimeout>, controller: AbortController | undefined;
    async function load() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const url = '/api/documents/' + encodeURIComponent(doc) + '/highlights';
      try {
        let page = await request<HighlightPage>(url, { signal, cache: 'no-store' });
        const items = [...page.items];
        while (page.nextOffset !== null) {
          const params = new URLSearchParams({ offset: String(page.nextOffset), contentRevision: page.contentRevision,
            annotationsRevision: String(page.annotationsRevision) });
          page = await request<HighlightPage>(url + '?' + params, { signal, cache: 'no-store' });
          items.push(...page.items);
        }
        if (!signal.aborted) setData({ key, items, error: '' });
      } catch (error) {
        if (signal.aborted) return;
        if ((error as { status?: number }).status === 409) timer = setTimeout(load, 350);
        else setData({ key, items: empty, error: (error as Error).message });
      }
    }
    const changed = (event: Event) => {
      const { documentId: id, delay } = (event as CustomEvent<{ documentId: string; delay: number }>).detail;
      if (id !== doc) return;
      clearTimeout(timer);
      timer = setTimeout(load, delay);
    };
    const focus = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('amate-highlights', changed);
    document.addEventListener('visibilitychange', focus);
    window.addEventListener('storage', sync);
    void load();
    return () => {
      controller?.abort(); clearTimeout(timer);
      window.removeEventListener('amate-highlights', changed);
      document.removeEventListener('visibilitychange', focus);
      window.removeEventListener('storage', sync);
    };
  }, [key, mine, documentId]);
  const items = data?.key === key ? data.items : empty;
  const value = useMemo((): Highlights | null => {
    if (!documentId) return null;
    const filter = selection?.key === key ? selection.filter : [mine];
    const people = new Map<string, Participant>();
    people.set(mine, { key: mine, kind: 'human', userId: user.id, clientId: null, name: user.name, image: user.image ?? null, count: 0 });
    for (const { author } of items) {
      const person = people.get(author.key);
      if (person) person.count++;
      else people.set(author.key, { ...author, count: 1 });
    }
    const authors = [...people.values()];
    const keys = new Set(visibleKeys(filter, authors));
    return { documentId, mine, authors, filter, choose, refresh, items, ready: data?.key === key && !data.error,
      visible: items.filter(mark => keys.has(mark.author.key)), error: data?.key === key ? data.error : '' };
  }, [documentId, selection, key, mine, user.id, user.name, user.image, items, choose, refresh, data]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
