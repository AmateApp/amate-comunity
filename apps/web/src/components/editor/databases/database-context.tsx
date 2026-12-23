'use client';

import { createContext, useContext, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { defaultFormats, type DatabaseProjection, type DatabaseTarget, type LinkedView, type WorkspaceFormats } from '@amate/editor';
import { useT } from '@/i18n/client';
import { request, type DocumentSummary } from '@/components/workspace/types';

const DatabaseWorkspace = createContext<{ workspace: string; documents: DocumentSummary[]; formats: WorkspaceFormats; formatsReady: boolean; formatsError?: string }>({ workspace: '', documents: [], formats: defaultFormats, formatsReady: false });
export const useDatabaseWorkspace = () => useContext(DatabaseWorkspace);
export function DatabaseProvider({ workspace, documents, children }: { workspace: string; documents: DocumentSummary[]; children: ReactNode }) {
  const [loaded, setLoaded] = useState<{ workspace: string; formats?: WorkspaceFormats; error?: string }>();
  const current = loaded?.workspace === workspace ? loaded : undefined;
  useEffect(() => {
    if (!workspace) return;
    const controller = new AbortController();
    let latest = 0;
    function load() {
      const sequence = ++latest;
      void request<WorkspaceFormats>('/api/workspaces/' + workspace + '/formats', { signal: controller.signal, cache: 'no-store' })
        .then(formats => { if (!controller.signal.aborted && sequence === latest) setLoaded({ workspace, formats }); })
        .catch(error => { if (!controller.signal.aborted && sequence === latest) setLoaded({ workspace, error: error.message }); });
    }
    load(); window.addEventListener('amate-formats', load); window.addEventListener('focus', load);
    return () => { controller.abort(); window.removeEventListener('amate-formats', load); window.removeEventListener('focus', load); };
  }, [workspace]);
  return <DatabaseWorkspace.Provider value={{ workspace, documents, formats: current?.formats ?? defaultFormats, formatsReady: !!current?.formats, formatsError: current?.error }}>{children}</DatabaseWorkspace.Provider>;
}
export const projectionUrl = (target: DatabaseTarget) => '/api/documents/' + target.documentId + '/databases/' + target.blockId;

export function useProjection(url: string, sync = false, revision?: string) {
  const [state, setState] = useState<{ url: string; data?: DatabaseProjection; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let sequence = 0;
    async function refresh() {
      const current = ++sequence;
      try {
        const data = await request<DatabaseProjection>(url, { signal: controller.signal, cache: 'no-store' });
        if (!controller.signal.aborted && current === sequence) setState({ url, data });
      } catch (cause) {
        if (!controller.signal.aborted && current === sequence) setState({ url, error: (cause as Error).message });
      }
    }
    void refresh();
    if (sync) {
      const refreshVisible = () => { if (!document.hidden) void refresh(); };
      const timer = window.setInterval(refreshVisible, 5000);
      window.addEventListener('amate-database', refreshVisible);
      window.addEventListener('focus', refreshVisible);
      document.addEventListener('visibilitychange', refreshVisible);
      return () => { controller.abort(); clearInterval(timer); window.removeEventListener('amate-database', refreshVisible); window.removeEventListener('focus', refreshVisible); document.removeEventListener('visibilitychange', refreshVisible); };
    }
    return () => controller.abort();
  }, [url, sync, revision]);
  return state?.url === url ? state : undefined;
}

export function SourcePicker({ initial, onSelect, views = false }: { initial?: DatabaseTarget; views?: boolean; onSelect: (target?: LinkedView, data?: DatabaseProjection) => void }) {
  const t = useT(), { documents } = useDatabaseWorkspace();
  const [page, setPage] = useState(initial?.documentId ?? ''), [block, setBlock] = useState(initial?.blockId ?? '');
  const [view, setView] = useState(initial && 'viewId' in initial ? String(initial.viewId) : '');
  const [items, setItems] = useState<{ blockId: string; name: string }[]>([]), [error, setError] = useState('');
  const result = useProjection(page && block ? projectionUrl({ documentId: page, blockId: block }) : '');
  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    void request<{ databases: typeof items }>('/api/documents/' + page + '/databases', { signal: controller.signal }).then(r => { if (!controller.signal.aborted) setItems(r.databases); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [page]);
  const data = result?.data;
  const commitSelection = useEffectEvent(onSelect);
  useEffect(() => {
    const selected = data?.database.views.find(v => v.id === view) ?? data?.database.views[0];
    if (data && selected) commitSelection({ documentId: data.documentId, blockId: data.blockId, viewId: selected.id }, data);
  }, [data, view]);
  return <div className="db-form"><label className="db-field">{t('Página de origen')}<select className="input" required value={page} onChange={e => {
    setPage(e.target.value); setItems([]); setBlock(''); setView(''); setError(''); onSelect();
  }}><option value="">—</option>{documents.filter(d => d.kind === 'page' && d.role !== 'viewer').map(d => <option key={d.id} value={d.id}>{d.title}</option>)}</select></label>
    {page && <label className="db-field">{t('Base de origen')}<select required className="input" value={block} onChange={e => { setBlock(e.target.value); setView(''); onSelect(); }}>
      <option value="">—</option>{items.map(i => <option key={i.blockId} value={i.blockId}>{i.name}</option>)}</select></label>}
    {views && data && <label className="db-field">{t('Vista de origen')}<select className="input" value={view || data.database.views[0]?.id} onChange={e => setView(e.target.value)}>{data.database.views.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>}
    {(error || result?.error) && <p role="alert">{error || result?.error}</p>}
  </div>;
}
