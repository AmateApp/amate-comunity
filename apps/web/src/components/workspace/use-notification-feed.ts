'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxPage } from '@/lib/notification-types';
import { request } from './types';

type Feed = { query: string; loading: boolean; page?: InboxPage; error?: string; retryFirst?: boolean };

export function useNotificationFeed(query: string, onUnread: (unread: number) => void) {
  const [feed, setFeed] = useState<Feed>({ query, loading: true });
  const [busy, setBusy] = useState(false);
  const activeQuery = useRef<string | null>(null);
  const fetching = useRef<AbortController | null>(null);
  const mutating = useRef(false);
  const next = useRef<string | null>(null);

  const load = useCallback(async (first = true) => {
    if (activeQuery.current !== query || (!first && (!next.current || fetching.current))) return;
    fetching.current?.abort();
    const controller = new AbortController();
    fetching.current = controller;
    const params = new URLSearchParams(query);
    if (!first && next.current) params.set('cursor', next.current);
    setFeed(prev => ({ ...prev, loading: true, error: undefined }));
    try {
      const page = await request<InboxPage>('/api/notifications?' + params, { signal: controller.signal });
      if (controller.signal.aborted) return;
      next.current = page.nextCursor;
      setFeed(prev => {
        if (first || !prev.page || prev.query !== query) return { query, page, loading: false };
        const entries = new Map(prev.page.items.map(item => [item.id, item]));
        for (const item of page.items) entries.set(item.id, item);
        return { query, page: { ...page, items: [...entries.values()] }, loading: false };
      });
      onUnread(page.unread);
    } catch (cause) {
      if (!controller.signal.aborted) setFeed(prev => ({ query, page: prev.query === query ? prev.page : undefined,
        loading: false, error: (cause as Error).message, retryFirst: first }));
    } finally {
      if (fetching.current === controller) fetching.current = null;
    }
  }, [query, onUnread]);

  useEffect(() => {
    activeQuery.current = query;
    next.current = null;
    void load();
    return () => { activeQuery.current = null; fetching.current?.abort(); };
  }, [query, load]);

  async function change(action: 'read' | 'snooze', body: object, onSaved?: () => void) {
    if (mutating.current) return;
    mutating.current = true;
    fetching.current?.abort();
    setBusy(true);
    try {
      const result = await request<{ unread: number }>('/api/notifications/' + action, { method: 'PATCH', body: JSON.stringify(body) });
      onUnread(result.unread);
      if (activeQuery.current !== query) return;
      if (onSaved) onSaved();
      else await load();
      return true;
    } catch (cause) {
      if (activeQuery.current === query) setFeed(prev => ({ ...prev, query, loading: false, error: (cause as Error).message, retryFirst: true }));
    } finally { mutating.current = false; setBusy(false); }
  }
  const current: Feed = feed.query === query ? feed : { query, loading: true };
  return { ...current, busy, load, change, lastPage: feed.page };
}
