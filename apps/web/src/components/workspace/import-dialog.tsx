'use client';

import Link from 'next/link';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { z } from 'zod';
import { ArrowLeft, Check, ChevronRight, FileText, FolderOpen, LoaderCircle, Search } from 'lucide-react';
import { clientT, useT } from '@/i18n/client';
import type { NotionPage } from '@/lib/notion/api';
import type { ScribaTurn } from '@/lib/scriba/activity';
import { scribaPath } from '@/lib/workspace-links';
import { submitTurn } from '../scriba/local-inference';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { request } from './types';
import './import-dialog.css';

type Connection = { id: string; name: string | null };
type Status = { oauth: boolean; connection: Connection | null; model: string | null };
type PageList = { pages: NotionPage[]; nextCursor: string | null };
type Entry = { page: NotionPage; documentId?: string; error?: string };
type ImportTarget = { id: string; parentId: string | null; connectionId: string };
type Batch = ImportTarget & { automatic?: boolean; entries: Entry[] };
const savedBatch = z.object({ id: z.uuid(), parentId: z.uuid().nullable(), connectionId: z.uuid(),
  automatic: z.boolean().optional(),
  entries: z.array(z.object({ page: z.object({ id: z.uuid(), title: z.string(), parentId: z.uuid().nullable() }), documentId: z.uuid().optional() })) });

// Keep selected subpages under their selected parents even when Notion lists the child first.
function parentFirst(pages: NotionPage[]) {
  const byId = new Map(pages.map(page => [page.id, page]));
  const ordered: NotionPage[] = [];
  const seen = new Set<string>();
  function visit(page: NotionPage) {
    if (seen.has(page.id)) return;
    seen.add(page.id);
    const parent = page.parentId && byId.get(page.parentId);
    if (parent) visit(parent);
    ordered.push(page);
  }
  pages.forEach(visit);
  return ordered;
}

function listPages(endpoint: string, connectionId: string, query: string, cursor: string | null, signal: AbortSignal) {
  const params = new URLSearchParams({ pages: '', connection: connectionId });
  if (query) params.set('q', query);
  if (cursor) params.set('cursor', cursor);
  return request<PageList>(endpoint + '?' + params, { signal });
}

async function discoverPages(endpoint: string, connectionId: string, signal: AbortSignal) {
  // Newly shared pages may take a moment to appear in Notion's index.
  for (const wait of [0, 1000, 2500]) {
    if (wait) await new Promise(resolve => window.setTimeout(resolve, wait));
    signal.throwIfAborted();
    const pages = new Map<string, NotionPage>();
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const result = await listPages(endpoint, connectionId, '', cursor, signal);
      for (const page of result.pages) pages.set(page.id, page);
      cursor = result.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error(clientT('Notion no respondió. Vuelve a intentarlo.'));
      if (cursor) seen.add(cursor);
    } while (cursor);
    if (pages.size) return parentFirst([...pages.values()]);
  }
  throw new Error(clientT('Notion aún no muestra páginas compartidas. Puedes volver a buscarlas en unos segundos.'));
}

export function ImportDialog({ workspaceId, userId, parentId, destination, open, oauthResult, onClose, onFile, onSkill, onImported, onProgress }: {
  workspaceId: string; userId: string; parentId: string | null; destination: string; open: boolean; oauthResult: string | null;
  onClose: () => void; onSkill?: () => void; onFile: () => void; onImported: () => void; onProgress: () => void;
}) {
  const t = useT();
  const [view, setView] = useState<'sources' | 'notion' | 'advanced'>(oauthResult === 'connected' ? 'advanced' : oauthResult ? 'notion' : 'sources');
  const [status, setStatus] = useState<Status | null>(null);
  const [query, setQuery] = useState('');
  const [list, setList] = useState<PageList>({ pages: [], nextCursor: null });
  const [selected, setSelected] = useState<Map<string, NotionPage>>(new Map());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [token, setToken] = useState('');
  const [batch, setBatch] = useState<Batch | null>(null);
  const [active, setActive] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const search = useRef<AbortController | null>(null);
  const run = useRef<AbortController | null>(null);
  const connecting = useRef<AbortController | null>(null);
  const started = useRef('');
  const endpoint = '/api/workspaces/' + workspaceId + '/notion';
  const connection = status?.connection;
  const connectionId = connection?.id;
  const hasBatch = Boolean(batch);
  const returnId = z.uuid().safeParse(oauthResult).data;
  const storageKey = 'amate-notion-import:' + JSON.stringify([workspaceId, userId]);

  useEffect(() => () => { run.current?.abort(); connecting.current?.abort(); }, []);
  const restore = useEffectEvent(() => {
    try {
      const saved = savedBatch.safeParse(JSON.parse(sessionStorage.getItem(storageKey) ?? 'null'));
      if (saved.success && (!returnId || returnId === saved.data.id)) {
        setBatch(saved.data);
        if (returnId) onProgress();
      }
    } catch { /* Importing also works when tab storage is unavailable. */ }
  });
  useEffect(() => { restore(); }, [storageKey]);
  function remember(job: Batch | null) {
    setBatch(job);
    try {
      if (job && (job.automatic || job.entries.some(entry => !entry.documentId))) sessionStorage.setItem(storageKey, JSON.stringify(job));
      else sessionStorage.removeItem(storageKey);
    } catch { /* Keep progress in memory when the browser denies tab storage. */ }
  }
  useEffect(() => {
    if (!open || view === 'sources') return;
    const ctrl = new AbortController();
    request<Status>(endpoint, { signal: ctrl.signal }).then(data => { if (!ctrl.signal.aborted) setStatus(data); })
      .catch(e => { if (!ctrl.signal.aborted) setError(e.message); });
    return () => ctrl.abort();
  }, [endpoint, open, view, refresh]);

  useEffect(() => {
    if (!open || view !== 'advanced' || !connectionId || hasBatch) return;
    const ctrl = new AbortController();
    search.current = ctrl;
    setLoading(true); setList({ pages: [], nextCursor: null }); setError('');
    const timer = window.setTimeout(() => {
      listPages(endpoint, connectionId, query.trim(), null, ctrl.signal).then(result => { if (!ctrl.signal.aborted) setList(result); })
        .catch(e => { if (!ctrl.signal.aborted) setError(e.message); }).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    }, query ? 220 : 0);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [endpoint, connectionId, open, query, refresh, view, hasBatch]);
  useEffect(() => { setSelected(new Map()); }, [connectionId]);

  async function more() {
    const signal = search.current?.signal;
    if (!connection || !list.nextCursor || loading || !signal) return;
    setLoading(true); setError('');
    try {
      const next = await listPages(endpoint, connection.id, query.trim(), list.nextCursor, signal);
      if (!signal.aborted) setList(old => ({ pages: [...new Map([...old.pages, ...next.pages].map(p => [p.id, p])).values()], nextCursor: next.nextCursor }));
    } catch (e) { if (!signal.aborted) setError((e as Error).message); }
    finally { if (!signal.aborted) setLoading(false); }
  }
  async function changeConnection(action: 'oauth' | 'token' | 'disconnect') {
    if (connecting.current) return;
    const ctrl = new AbortController();
    connecting.current = ctrl;
    const { signal } = ctrl;
    setBusy(true); setError('');
    try {
      if (action === 'oauth') {
        const { url } = await request<{ url: string }>('/api/notion/oauth', { method: 'POST', body: JSON.stringify({ workspaceId, parentId, quick: view === 'notion' }), signal });
        if (!signal.aborted) window.location.assign(url);
      } else {
        let saved: Connection | null = null;
        if (action === 'token') saved = await request<Connection>(endpoint, { method: 'POST', body: JSON.stringify({ token }), signal });
        else await request(endpoint, { method: 'DELETE', body: JSON.stringify({ id: connection!.id }), signal });
        if (signal.aborted) return;
        setStatus(current => current && { ...current, connection: saved });
        setToken(''); setSelected(new Map()); setQuery('');
      }
    } catch (e) { if (!signal.aborted) setError((e as Error).message); }
    finally { connecting.current = null; setBusy(false); }
  }
  async function importPages(job: Batch) {
    if (run.current) return;
    const ctrl = new AbortController();
    run.current = ctrl;
    setError('');
    let entries: Entry[] = job.entries.map(entry => ({ ...entry, error: undefined }));
    try {
      if (job.automatic && !entries.length) {
        setDiscovering(true);
        const pages = await discoverPages(endpoint, job.connectionId, ctrl.signal);
        ctrl.signal.throwIfAborted();
        entries = pages.map(page => ({ page }));
        setDiscovering(false);
      }
      const byId = new Map(entries.map(entry => [entry.page.id, entry]));
      const update = () => remember({ ...job, entries: entries.map(entry => ({ ...entry })) });
      update();
      for (const entry of entries) {
        if (ctrl.signal.aborted) break;
        if (entry.documentId) continue;
        setActive(entry.page.id);
        try {
          const parent = entry.page.parentId && byId.get(entry.page.parentId);
          if (parent && !parent.documentId) throw new Error(t('Primero debe importarse la página superior.'));
          const turn = await submitTurn<ScribaTurn>('/api/workspaces/' + workspaceId + '/scriba', {
            conversationId: job.id, requestId: crypto.randomUUID(),
            question: t('Importar «{{title}}» desde Notion', { title: entry.page.title || t('Sin título') }),
            notionImport: { connectionId: job.connectionId, pageId: entry.page.id, parentId: parent ? parent.documentId! : job.parentId },
          }, ctrl.signal, () => {});
          const created = turn.steps.find(step => step.createdDocumentId);
          if (!created || turn.state !== 'done') throw new Error(t('Esta consulta quedó incompleta.'));
          entry.documentId = created.createdDocumentId;
        } catch (e) { entry.error = (e as Error).message; }
        if (!ctrl.signal.aborted) update();
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message);
    } finally {
      run.current = null;
      if (!ctrl.signal.aborted) { setDiscovering(false); setActive(''); if (entries.some(entry => entry.documentId)) onImported(); }
    }
  }
  function quickImport(target: ImportTarget) {
    setError('');
    remember({ ...target, entries: [], automatic: true });
    onProgress();
  }
  const acceptReturn = useEffectEvent(quickImport);
  useEffect(() => {
    if (!returnId || !open || view !== 'notion' || !connectionId || hasBatch) return;
    const ctrl = new AbortController();
    request<ImportTarget>('/api/notion/oauth', { method: 'POST', signal: ctrl.signal,
      body: JSON.stringify({ workspaceId, parentId, resume: returnId }) })
      .then(target => { if (!ctrl.signal.aborted) acceptReturn(target); })
      .catch(e => { if (!ctrl.signal.aborted) setError(e.message); });
    return () => ctrl.abort();
  }, [returnId, workspaceId, parentId, open, view, connectionId, hasBatch]);
  const resume = useEffectEvent(() => {
    if (!batch?.automatic || started.current === batch.id || (batch.entries.length && batch.entries.every(entry => entry.documentId))) return;
    started.current = batch.id;
    void importPages(batch);
  });
  useEffect(() => {
    if (open && oauthResult === 'progress' && status?.model && connectionId && connectionId === batch?.connectionId) resume();
  }, [open, oauthResult, status?.model, connectionId, batch?.connectionId, batch?.id]);
  function start() {
    if (!connection || !selected.size) return;
    void importPages({ id: crypto.randomUUID(), parentId, connectionId: connection.id,
      entries: parentFirst([...selected.values()]).map(page => ({ page })) });
  }
  function close() {
    connecting.current?.abort();
    setToken(''); setError('');
    if (!run.current) {
      setView('sources'); setSelected(new Map());
      if (batch?.entries.length && batch.entries.every(entry => entry.documentId)) remember(null);
    }
    onClose();
  }
  const titleOf = (page: NotionPage) => page.title || t('Sin título');
  const completed = batch?.entries.filter(entry => entry.documentId).length ?? 0;
  const hasPages = Boolean(batch?.entries.length);
  const finished = hasPages && completed === batch?.entries.length;
  const awaitingPages = batch?.automatic && !hasPages && !error && oauthResult === 'progress' &&
    (!status || (status.model && connectionId === batch.connectionId));
  const modelHint = status?.model ? t('Ambar adaptará las páginas con {{model}}.', { model: status.model })
    : t('Elige una conexión en Configuración → Ambar para comenzar.');
  const allChecked = list.pages.length > 0 && list.pages.every(page => selected.has(page.id));
  const resultMessage = oauthResult === 'cancelled' ? 'Cancelaste la autorización en Notion.' : oauthResult === 'failed' ? 'No se pudo completar la conexión con Notion.' : '';
  return <Dialog open={open} onOpenChange={value => { if (!value) close(); }} className="import-dialog"
    title={t(view === 'sources' ? 'Importar documentos' : view === 'advanced' && !batch ? 'Opciones avanzadas de Notion' : 'Importar desde Notion')}>
    {view === 'sources' ? <div className="import-sources">
      <button type="button" autoFocus onClick={() => { close(); onFile(); }}><FileText /><span><strong>{t('Desde un archivo')}</strong><small>Markdown, TXT, PDF</small></span><ChevronRight /></button>
      {onSkill && <button type="button" onClick={() => { close(); onSkill(); }}><FolderOpen /><span><strong>{t('Importar habilidad')}</strong><small>Agent Skills · ZIP · GitHub</small></span><ChevronRight /></button>}
      {/* Restore the Layers2 import to show Notion again. Pending OAuth returns still work.
      <button type="button" onClick={() => { setError(''); setView('notion'); }}><Layers2 /><span><strong>Notion</strong><small>{t('Conectar e importar con Ambar')}</small></span><ChevronRight /></button>
      */}
    </div> : <>
      {resultMessage && <p role="status" className="dialog-description">{t(resultMessage)}</p>}
      {batch ? <>
        {hasPages ? <><p role="status">{t('{{done}} de {{total}} páginas importadas', { done: completed, total: batch.entries.length })}</p>
        <progress className="w-full" value={completed} max={batch.entries.length} />
        <ul className="notion-pages">{batch.entries.map(({ page, documentId, error: detail }) => <li key={page.id}>
          {documentId ? <Link onClick={close} href={'/app?' + new URLSearchParams({ workspace: workspaceId, document: documentId })}><Check size={16} />{titleOf(page)}</Link>
            : <span>{active === page.id ? <LoaderCircle className="animate-spin" size={16} /> : <FileText size={16} />}{titleOf(page)}</span>}
          {detail && <small role="alert">{detail}</small>}
        </li>)}</ul></> : (discovering || awaitingPages) && <p role="status">{t('Buscando páginas compartidas en Notion…')}</p>}
        {status && !status.model && <p className="dialog-description">{modelHint}</p>}
        {status && batch.connectionId !== connectionId && <p role="alert">{t('Cambió la conexión de Notion. Vuelve a abrir la importación.')}</p>}
        {!active && !discovering && !awaitingPages && <div className="dialog-actions"><Button variant="ghost" onClick={() => { setView('advanced'); setError(''); setSelected(new Map()); remember(null); }}>{t('Elegir otras páginas')}</Button>
          {finished ? <Button onClick={close}>{t('Listo')}</Button> :
            <Button disabled={!status?.model || connectionId !== batch.connectionId} onClick={() => void importPages(batch)}>{t(hasPages ? 'Reintentar pendientes' : 'Volver a buscar páginas')}</Button>}</div>}
      </> : !status || (returnId && view === 'notion' && connection && !error) ? <p role="status">{t('Consultando la conexión…')}</p> : view === 'notion' ? <>
        <p className="dialog-description">{connection ? t('Ambar copiará en «{{destination}}» las páginas compartidas con Amate en «{{source}}».', { destination, source: connection.name || 'Notion' })
          : t('En Notion, elige tu espacio y las páginas que Amate podrá leer. Al aceptar, Ambar las importará en «{{destination}}».', { destination })}</p>
        <Button disabled={busy || !status.model || (!connection && !status.oauth)} onClick={() => {
          if (connection) quickImport({ id: crypto.randomUUID(), parentId, connectionId: connection.id });
          else void changeConnection('oauth');
        }}>{t(connection ? 'Importar páginas compartidas' : 'Conectar con Notion')}</Button>
        {connection && status.oauth && <Button variant="ghost" size="sm" disabled={busy || !status.model} onClick={() => void changeConnection('oauth')}>{t('Cambiar espacio o páginas en Notion')}</Button>}
        {!connection && !status.oauth && <p role="status" className="dialog-description">{t('La conexión rápida con Notion aún no está habilitada en esta instalación de Amate.')}</p>}
        {!status.model && <p className="dialog-description">{modelHint}</p>}
        <div className="notion-advanced"><Button variant="ghost" size="sm" disabled={busy} onClick={() => { setError(''); setView('advanced'); }}>{t('Opciones avanzadas')}</Button></div>
      </> : !connection ? <>
        <p className="dialog-description">{t('Conecta Notion para buscar y seleccionar las páginas que quieres importar desde Amate.')}</p>
        {status.oauth ? <Button disabled={busy} onClick={() => void changeConnection('oauth')}>{t('Conectar y seleccionar en Amate')}</Button>
          : <details className="notion-token"><summary>{t('Configurar OAuth para esta instalación')}</summary>
            <p>{t('Quien administra Amate puede registrar la aplicación en Notion con acceso de lectura, indicar {{callback}} como URL de redirección y configurar NOTION_CLIENT_ID y NOTION_CLIENT_SECRET en el servidor.', { callback: new URL('/api/notion/oauth', window.location.origin).href })} <a href="https://developers.notion.com/guides/authorization/overview" target="_blank" rel="noreferrer">{t('Guía de Notion')}</a></p>
          </details>}
        <details open={!status.oauth || undefined} className="notion-token"><summary>{t('Usar una conexión interna de Notion')}</summary>
          <p>{t('Crea una conexión con permiso de lectura en Notion y comparte con ella las páginas que quieras importar.')} <a href="https://developers.notion.com/guides/connections-and-tokens/internal-connections" target="_blank" rel="noreferrer">{t('Guía de Notion')}</a></p>
          <form onSubmit={event => { event.preventDefault(); void changeConnection('token'); }}>
            <label>{t('Token de la conexión')}<input type="password" autoComplete="off" value={token} maxLength={2048} onChange={e => setToken(e.target.value)} /></label>
            <Button type="submit" disabled={!token.trim() || busy}>{t('Vincular Notion')}</Button>
          </form>
        </details>
      </> : <>
        <div className="notion-connection"><strong>{connection.name || 'Notion'}</strong>
          {status.oauth && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void changeConnection('oauth')}>{t('Elegir páginas en Notion')}</Button>}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void changeConnection('disconnect')}>{t('Desvincular')}</Button></div>
        <label className="notion-search"><Search size={16} /><input aria-label={t('Buscar por título o pegar un enlace de Notion')} placeholder={t('Buscar por título o pegar un enlace de Notion')} value={query} maxLength={2048} onChange={e => setQuery(e.target.value)} /></label>
        <div className="notion-select"><label><input type="checkbox" checked={allChecked} disabled={!list.pages.length} onChange={() => setSelected(old => {
          const next = new Map(old); for (const page of list.pages) { if (allChecked) next.delete(page.id); else next.set(page.id, page); } return next;
        })} />{t('Seleccionar las visibles')}</label><Button variant="ghost" size="sm" onClick={() => setRefresh(n => n + 1)}>{t('Actualizar')}</Button></div>
        <ul className="notion-pages">{list.pages.map(page => <li key={page.id}><label><input type="checkbox" checked={selected.has(page.id)} onChange={e => {
          const next = new Map(selected); if (e.target.checked) next.set(page.id, page); else next.delete(page.id); setSelected(next);
        }} /><FileText size={16} />{titleOf(page)}</label></li>)}</ul>
        {loading && <p role="status" className="dialog-description">{t('Buscando páginas…')}</p>}
        {!loading && !list.pages.length && !error && <p className="dialog-description">{t('No hay páginas visibles. Revisa las páginas compartidas en Notion y pulsa Actualizar.')}</p>}
        {list.nextCursor && <Button variant="ghost" disabled={loading} onClick={() => void more()}>{t('Cargar más páginas')}</Button>}
        <p className="notion-destination"><FolderOpen size={16} />{t('Importar en «{{name}}»', { name: destination })}</p>
        <p className="dialog-description">{modelHint}</p>
        <div className="dialog-actions"><Button disabled={!selected.size || busy || !status.model} onClick={start}>{t('Importar con Ambar ({{count}})', { count: selected.size })}</Button></div>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {error && !status && <Button variant="outline" onClick={() => { setError(''); setRefresh(n => n + 1); }}>{t('Reintentar')}</Button>}
      <div className="notion-footer">{!batch && <button type="button" disabled={busy} onClick={() => { setView(view === 'advanced' ? 'notion' : 'sources'); setToken(''); setError(''); }}><ArrowLeft size={14} />{t('Volver')}</button>}
        <Link href={scribaPath(workspaceId)} onClick={close}>{t('Configuración de Ambar')}</Link></div>
    </>}
  </Dialog>;
}
