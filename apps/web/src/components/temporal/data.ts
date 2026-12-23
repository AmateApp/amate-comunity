'use client';

import { useEffect, useState } from 'react';
import type { TemporalPage } from '@/lib/temporal/query';
import { request } from '../workspace/types';

export function endpoint(id: string) { return '/api/documents/' + encodeURIComponent(id) + '/temporal'; }
export function useTemporalData<T>(url: string | null, version = 0): { data?: T; error?: string } {
  const [result, setResult] = useState<{ url: string; version: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void request<T>(url, { signal: controller.signal, cache: 'no-store' }).then(data => {
      if (!controller.signal.aborted) setResult({ url, version, data });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ url, version, error: error.message });
    });
    return () => controller.abort();
  }, [url, version]);
  return result && result.url === url && result.version === version ? result : {};
}

export function useRecords(url: string | null, version: number) {
  const [cursor, setCursor] = useState<{ url: string; version: number; value: string }>();
  const current = cursor && cursor.url === url && cursor.version === version ? cursor.value : '';
  const { data, error } = useTemporalData<TemporalPage>(url && url + (current ? '&cursor=' + current : ''), version);
  const [previous, setPrevious] = useState<TemporalPage[]>([]);
  const pages = data ? [...(current ? previous : []), data] : [];
  function more() {
    if (!url || !data?.nextCursor) return;
    setPrevious(pages);
    setCursor({ url, version, value: data.nextCursor });
  }
  return { data, error, more, pages };
}
