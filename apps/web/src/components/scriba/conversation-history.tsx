'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, FilterX, History, MoreHorizontal, Pin, PinOff, SquarePen, Trash2 } from 'lucide-react';
import { useT } from '@/i18n/client';
import type { ConversationPage, ConversationSummary } from '@/lib/scriba/conversations';
import { SessionPeriodPicker } from './session-period-picker';
import { Dialog } from '../ui/dialog';
import { dateLabel, request } from '../workspace/types';
import { ChatTooltip } from './chat-tooltip';

function SessionLabel({ session }: { session: ConversationSummary }) {
  const t = useT();
  const state = session.state === 'failed' ? 'Consulta interrumpida' : session.state === 'working' ? 'En curso' : 'Completado';
  return <span>{session.title}{session.updatedAt && <small className="scriba-thread-date">
    {dateLabel(session.updatedAt)} · {t(state)}{session.result && session.result !== session.title ? ' · ' + session.result : ''}
  </small>}</span>;
}

function SessionList({ url, selected, waiting, choose, rename, changed, deleted, revision }: {
  url: string; selected?: string; waiting: boolean; choose: (id: string) => void; rename: (session: ConversationSummary) => void;
  changed: () => void; deleted: (id: string) => void; revision: number;
}) {
  const t = useT();
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [after, setAfter] = useState(''), [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [filters, setFilters] = useState({ q: '', from: '', until: '' });
  const [removing, setRemoving] = useState<ConversationSummary>();
  const [busy, setBusy] = useState(false);
  const openingActionDialog = useRef(false);
  function filter(change: Partial<typeof filters>) {
    setFilters(previous => ({ ...previous, ...change }));
    setAfter(''); setNext(null); setItems([]);
  }
  async function mutate(session: ConversationSummary, remove: boolean) {
    setBusy(true); setError('');
    try {
      await request(url + '?conversation=' + session.id, { method: remove ? 'DELETE' : 'PATCH',
        body: JSON.stringify(remove ? {} : { pinned: !session.pinned }) });
      if (remove) { setRemoving(undefined); deleted(session.id); }
      setAfter(''); setNext(null); setRetry(n => n + 1); changed();
    } catch (cause) { setError((cause as Error).message); setRemoving(undefined); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    const params = new URLSearchParams({ sessions: '', q: filters.q });
    if (after) params.set('cursor', after);
    for (const key of ['from', 'until'] as const) {
      if (!filters[key]) continue;
      const date = new Date(filters[key] + 'T00:00:00');
      if (key === 'until') date.setDate(date.getDate() + 1);
      params.set(key, date.toISOString());
    }
    const timer = setTimeout(() => void request<ConversationPage>(url + '?' + params, { signal: controller.signal, cache: 'no-store' })
      .then(page => {
        if (controller.signal.aborted) return;
        setItems(previous => {
          if (!after) return page.items;
          const seen = new Set(previous.map(item => item.id));
          return [...previous, ...page.items.filter(item => !seen.has(item.id))];
        });
        setNext(page.nextCursor);
      }).catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); }), filters.q ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [url, after, retry, filters, revision]);
  return <>
    <div className="scriba-session-filters">
      <input className="input" type="search" aria-label={t('Buscar en las sesiones')} placeholder={t('Buscar en las sesiones')} maxLength={200}
        value={filters.q} onChange={event => filter({ q: event.target.value })}/>
      <SessionPeriodPicker from={filters.from} until={filters.until} onChange={(from, until) => filter({ from, until })}/>
      <ChatTooltip label={t('Limpiar filtros')} canDisable>
        <button type="button" className="icon-button" aria-label={t('Limpiar filtros')} disabled={!filters.q && !filters.from && !filters.until}
          onClick={() => filter({ q: '', from: '', until: '' })}><FilterX size={17}/></button>
      </ChatTooltip>
    </div>
    <ul className="scriba-session-list">{items.map(session => <li key={session.id}>
      <button type="button" disabled={waiting} aria-current={session.id === selected || undefined} onClick={() => choose(session.id)}>
        {session.pinned && <Pin size={14} aria-label={t('Sesión fijada')}/>}<SessionLabel session={session}/>{session.id === selected && <Check size={16} aria-hidden="true"/>}
      </button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="icon-button" disabled={busy} aria-label={t('Acciones de {{title}}', { title: session.title })} title={t('Acciones de {{title}}', { title: session.title })}>
          <MoreHorizontal size={18}/>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content" align="end" sideOffset={5}
          onCloseAutoFocus={event => { if (openingActionDialog.current) { event.preventDefault(); openingActionDialog.current = false; } }}>
          <DropdownMenu.Item className="dropdown-item" onSelect={() => { openingActionDialog.current = true; setAfter(''); rename(session); }}>
            <SquarePen size={15}/>{t('Renombrar conversación')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="dropdown-item" onSelect={() => void mutate(session, false)}>
            {session.pinned ? <PinOff size={15}/> : <Pin size={15}/>} {t(session.pinned ? 'Desfijar sesión' : 'Fijar sesión')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="dropdown-item" disabled={waiting || session.state === 'working'} onSelect={() => { openingActionDialog.current = true; setRemoving(session); }}>
            <Trash2 size={15}/>{t('Eliminar sesión')}
          </DropdownMenu.Item>
        </DropdownMenu.Content></DropdownMenu.Portal>
      </DropdownMenu.Root>
    </li>)}</ul>
    {error && <p role="alert" className="form-error">{error} <button className="text-link" onClick={() => setRetry(n => n + 1)}>{t('Reintentar')}</button></p>}
    {loading ? <p role="status" className="muted">{t('Cargando…')}</p> : !error && (next
      ? <button className="button ghost" onClick={() => setAfter(next)}>{t('Cargar más sesiones')}</button>
      : !items.length && <p className="muted">{t(filters.q || filters.from || filters.until ? 'Ninguna sesión coincide con la búsqueda.' : 'Sin conversaciones todavía')}</p>)}
    {removing && <Dialog open onOpenChange={open => { if (!open && !busy) setRemoving(undefined); }} title={t('Eliminar sesión')}>
      <p>{t('¿Eliminar la sesión «{{title}}»?', { title: removing.title })}</p>
      <button className="button ghost" disabled={busy} onClick={() => setRemoving(undefined)}>{t('Cancelar')}</button>
      <button className="button" disabled={busy} onClick={() => void mutate(removing, true)}>{t('Eliminar sesión')}</button>
    </Dialog>}
  </>;
}

export function ConversationMenu({ url, recent, current, ready, waiting, onSelect, onRenamed, focusChat, children }: {
  children: ReactNode;
  url: string; recent: ConversationSummary[]; current?: ConversationSummary; ready: boolean; waiting: boolean;
  onSelect: (id: string) => void; onRenamed: () => void; focusChat: () => void;
}) {
  const t = useT(), trigger = useRef<HTMLButtonElement>(null);
  const opening = useRef(false), choseSession = useRef(false);
  const [all, setAll] = useState(false), [rename, setRename] = useState<ConversationSummary>();
  const [title, setTitle] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    if (choseSession.current) { choseSession.current = false; focusChat(); } else trigger.current?.focus();
  };
  return <>
    <DropdownMenu.Root>
      <ChatTooltip label={t('Opciones de conversación')}>
        <DropdownMenu.Trigger ref={trigger} className="icon-button" aria-label={t('Opciones de conversación')}><MoreHorizontal size={20}/></DropdownMenu.Trigger>
      </ChatTooltip>
      <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content scriba-conversation-menu" align="end" sideOffset={8} collisionPadding={10}
        onCloseAutoFocus={event => {
          if (opening.current) { opening.current = false; event.preventDefault(); }
          else if (choseSession.current) restoreFocus(event);
        }}>
        <DropdownMenu.Item className="dropdown-item" disabled={!ready || waiting} onSelect={() => onSelect(crypto.randomUUID())}>
          <SquarePen size={16}/>{t('Nueva conversación')}
        </DropdownMenu.Item>
        <DropdownMenu.Item className="dropdown-item" onSelect={() => { opening.current = true; setAll(true); }}>
          <History size={16}/>{t('Historial de sesiones')}
        </DropdownMenu.Item>
        {children}
        {current && <DropdownMenu.Item className="dropdown-item" onSelect={() => {
          opening.current = true; setRename(current); setTitle(current.title); setError('');
        }}><SquarePen size={16}/>{t('Renombrar conversación')}</DropdownMenu.Item>}
        {recent.length > 0 && <>
          <DropdownMenu.Separator className="dropdown-separator"/>
          <DropdownMenu.Label className="dropdown-label">{t('Sesiones recientes')}</DropdownMenu.Label>
          <DropdownMenu.Group className="scriba-recent-items" aria-label={t('Sesiones recientes')}>
            {recent.map(session => <DropdownMenu.Item className="dropdown-item" key={session.id} disabled={waiting} aria-current={session.id === current?.id || undefined}
              onSelect={() => { choseSession.current = true; onSelect(session.id); }}>
              <SessionLabel session={session}/>{session.id === current?.id && <Check size={14} aria-hidden="true"/>}
            </DropdownMenu.Item>)}
          </DropdownMenu.Group>
        </>}
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
    {all && <Dialog open onOpenChange={setAll} onCloseAutoFocus={restoreFocus} title={t('Historial de sesiones')} className="scriba-sessions-dialog">
      <SessionList revision={revision} changed={onRenamed} deleted={id => { if (current?.id === id) onSelect(crypto.randomUUID()); }}
        rename={session => { setRename(session); setTitle(session.title); setError(''); }} url={url} selected={current?.id} waiting={waiting} choose={id => { choseSession.current = true; onSelect(id); setAll(false); }}/>
    </Dialog>}
    {rename && <Dialog open onOpenChange={open => { if (!open) setRename(undefined); }} onCloseAutoFocus={all ? undefined : restoreFocus} title={t('Renombrar conversación')}>
      <form className="db-form" onSubmit={async event => {
        event.preventDefault(); if (!title.trim() || saving) return;
        setSaving(true); setError('');
        try { await request(url + '?conversation=' + rename.id, { method: 'PATCH', body: JSON.stringify({ title: title.trim() }) }); onRenamed(); setRevision(n => n + 1); setRename(undefined); }
        catch (cause) { setError((cause as Error).message); } finally { setSaving(false); }
      }}>
        <label className="db-field">{t('Título de la conversación')}<input className="input" autoFocus required maxLength={80} value={title} onChange={e => setTitle(e.target.value)}/></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button" disabled={!title.trim() || saving}>{t('Guardar')}</button>
      </form>
    </Dialog>}
  </>;
}
