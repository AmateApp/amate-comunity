'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bell, Box, CheckCheck, ChevronDown, ChevronLeft, CircleHelp, Ellipsis, Info, RefreshCw, Volume2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useT, clientLocale } from '@/i18n/client';
import { notificationLink, notificationStates, type InboxEntry, type NotificationFilter, type NotificationPreferences, type NotificationSummary, type NotificationState } from '@/lib/notification-types';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { useVisibleRefresh } from '@/components/comments/use-visible-refresh';
import { SettingsGroup } from './settings-fields';
import { request } from './types';
import { NotificationRow } from './notification-row';
import { useNotificationFeed } from './use-notification-feed';
import { useNotificationSounds, useSounds } from './notification-sounds';
import './notifications.css';

export function useNotificationSummary(userId?: string, documentId?: string) {
  const sounds = useNotificationSounds(userId);
  const { receive } = sounds;
  const [summary, setSummary] = useState({ userId, documentId, unread: 0, mentions: 0 });
  const controller = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!userId || !navigator.onLine) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    try {
      const query = new URLSearchParams({ sounds: '1' });
      if (documentId) query.set('document', documentId);
      const data = await request<NotificationSummary>('/api/notifications/summary?' + query, { signal: abort.signal });
      if (abort.signal.aborted) return;
      setSummary({ userId, documentId, unread: data.unread, mentions: data.mentions ?? 0 });
      if (data.signals) receive(data.signals);
    } catch { /* Refresh when the page becomes visible or the connection returns. */ }
  }, [userId, documentId, receive]);
  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      void refresh();
      timer = setTimeout(schedule, document.hidden ? 30_000 : 10_000);
    };
    schedule();
    window.addEventListener('focus', schedule);
    window.addEventListener('online', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      controller.current?.abort(); clearTimeout(timer);
      window.removeEventListener('focus', schedule); window.removeEventListener('online', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [refresh, userId]);
  const updateUnread = useCallback((unread: number) => {
    controller.current?.abort();
    setSummary(current => ({ ...current, userId, unread, mentions: unread ? current.mentions : 0 }));
    if (unread && documentId) void refresh();
  }, [userId, documentId, refresh]);
  return { sounds, unread: summary.userId === userId ? summary.unread : 0,
    mentions: summary.userId === userId && summary.documentId === documentId ? summary.mentions : 0, updateUnread };
}

const recipients = { all: 'Todas', human: 'Para mí', agent: 'Mis agentes' } as const;
const stateLabels = { all: 'Todos', unread: 'Sin leer', read: 'Leídas', pending: 'Pendientes' } as const;
const agentHelp = 'El agente recibe los avisos en su bandeja. Si tiene una suscripción activa, también le avisamos al instante.';

export function NotificationCenter({ userId, onClose, onUnread, restoreFocus, onPreferences }: {
  userId: string; onClose: () => void; onUnread: (count: number) => void; restoreFocus: () => void; onPreferences: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [filter, setFilter] = useState<NotificationFilter>('human');
  const [state, setState] = useState<NotificationState>('all');
  const [agentId, setAgentId] = useState('');
  const [help, setHelp] = useState(false);
  const helpRegion = useRef<HTMLDivElement>(null);
  const focusHelp = useRef(false);
  const [notice, setNotice] = useState('');
  const params = new URLSearchParams({ filter, state });
  if (agentId) params.set('agentId', agentId);
  const feed = useNotificationFeed(params.toString(), onUnread);
  const { page, busy, loading, error, load } = feed;
  useEffect(() => {
    if (state === 'pending' && page && !page.hasPending) setState('all');
    if (agentId && page && !page.agents.some(agent => agent.id === agentId)) setAgentId('');
  }, [state, agentId, page]);

  function selectRecipient(value: NotificationFilter) {
    setFilter(value); setState('all'); setAgentId(''); setHelp(false); setNotice('');
  }
  function mark(entry?: InboxEntry, go?: () => void) {
    if (entry?.recipient.kind === 'agent') return;
    setNotice('');
    return feed.change('read', { filter, state, read: entry ? !entry.readAt : true, ...(entry && { id: entry.id }) }, go);
  }
  async function snooze(id: string, minutes: 60 | 1440) {
    setNotice('');
    if (await feed.change('snooze', { id, minutes })) setNotice(t(minutes === 60 ? 'Recordatorio pospuesto una hora.' : 'Recordatorio pospuesto 24 horas.'));
  }
  function open(entry: InboxEntry) {
    const go = () => { onClose(); router.push(notificationLink(entry)); };
    // The exchange view acknowledges only messages that this device opened successfully.
    if (entry.recipient.kind === 'human' && !entry.readAt && !entry.exchangeId) void mark(entry, go);
    else go();
  }
  const agents = (page ?? feed.lastPage)?.agents ?? [];
  const hasPending = page?.hasPending ?? state === 'pending';
  const showState = filter !== 'agent' || hasPending || state !== 'all';
  const empty = state === 'unread' ? 'Sin notificaciones sin leer' : state === 'read' ? 'Sin notificaciones leídas'
    : filter === 'agent' ? agentId ? 'Sin notificaciones para este agente' : 'Sin notificaciones para tus agentes'
    : filter === 'human' ? 'Sin notificaciones para ti' : 'Sin notificaciones';
  return <Dialog.Root open onOpenChange={value => { if (!value) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="dialog-content notification-dialog" onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
        <header className="notification-header">
          <Dialog.Close className="icon-button" aria-label={t('Cerrar')}><ChevronLeft size={22} aria-hidden="true" /></Dialog.Close>
          <Dialog.Title>{t('Notificaciones')}</Dialog.Title>
          <Dialog.Description className="sr-only">{t('Menciones, tareas y recordatorios para ti y tus agentes.')}</Dialog.Description>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger className="icon-button" aria-label={t('Opciones de notificaciones')}><Ellipsis size={22} aria-hidden="true" /></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content notification-menu" align="end" sideOffset={4} collisionPadding={8}
              onCloseAutoFocus={event => {
                if (focusHelp.current && helpRegion.current) {
                  event.preventDefault();
                  helpRegion.current.focus();
                }
                focusHelp.current = false;
              }}>
              <DropdownMenu.Item className="dropdown-item" disabled={busy || loading} onSelect={() => { setNotice(''); void load(); }}><RefreshCw />{t('Actualizar')}</DropdownMenu.Item>
              {filter !== 'agent' && <DropdownMenu.Item className="dropdown-item" disabled={busy || !page?.canMarkPersonal} onSelect={() => void mark()}><CheckCheck />{t('Marcar mis avisos como leídos')}</DropdownMenu.Item>}
              <DropdownMenu.Separator className="dropdown-separator" />
              <DropdownMenu.Item className="dropdown-item" onSelect={() => { focusHelp.current = !help; setHelp(!help); }}><CircleHelp />{t('Cómo funciona')}</DropdownMenu.Item>
              <DropdownMenu.Item className="dropdown-item" onSelect={onPreferences}><Volume2 />{t('Sonidos y correo')}</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
        </header>
        <Tabs value={filter} onValueChange={value => selectRecipient(value as NotificationFilter)} className="notification-tabs">
          <TabsList className="notification-filters amate-tabs" aria-label={t('Filtrar notificaciones')}>
            {(Object.keys(recipients) as NotificationFilter[]).map(key => <TabsTrigger key={key} value={key} disabled={busy}>{t(recipients[key])}</TabsTrigger>)}
          </TabsList>
          <TabsContent value={filter} className="notification-panel">
            <NotificationScroller key={filter} feed={feed}>
              <div className="notification-selectors">
                {filter === 'agent' && agents.length > 1 && <label className="notification-select"><span>{t('Agente')}</span>
                  <select aria-label={t('Agente')} disabled={busy} value={agentId} onChange={e => { setAgentId(e.target.value); setState('all'); }}>
                    <option value="">{t('Todos')}</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                  </select><ChevronDown size={16} aria-hidden="true" /></label>}
                {showState && <label className="notification-select"><span>{t('Estado')}</span>
                  <select aria-label={t('Estado')} disabled={busy} value={state} onChange={e => { setState(e.target.value as NotificationState); setNotice(''); }}>
                    {notificationStates.filter(key => key !== 'pending' || hasPending).map(key => <option key={key} value={key}>{t(stateLabels[key])}</option>)}
                  </select><ChevronDown size={16} aria-hidden="true" /></label>}
              </div>
              {filter === 'agent' && <p className="notification-hint"><Info size={17} aria-hidden="true" />{t(agentHelp)}</p>}
              {help && <div className="notification-help" role="region" aria-label={t('Cómo funciona')} tabIndex={-1} ref={helpRegion}>
                <p>{t('El punto del menú y el contador muestran tus menciones, asignaciones y recordatorios sin leer.')}</p>
                <p>{t('Puedes revisar los avisos de tus agentes. Cada agente gestiona la lectura de su bandeja.')}</p>
              </div>}
              {page && page.items.length > 0 && <ul className="notification-list">{page.items.map(entry => <NotificationRow key={entry.id} entry={entry} userId={userId} busy={busy}
                onRead={() => void mark(entry)} onOpen={() => open(entry)}
                onSnooze={minutes => void snooze(entry.id, minutes)} />)}</ul>}
              {error && <div className="notification-feedback"><p className="form-error" role="alert">{error}</p>
                <Button variant="outline" onClick={() => void load(feed.retryFirst)}>{t('Reintentar')}</Button></div>}
              {!loading && !error && page?.items.length === 0 && <div className="notification-empty" role="status">
                {filter === 'agent' ? <Box aria-hidden="true" /> : <Bell aria-hidden="true" />}<p>{t(empty)}</p>
              </div>}
            </NotificationScroller>
          </TabsContent>
        </Tabs>
        <span className={notice ? 'notification-notice' : 'sr-only'} role="status">{notice}</span>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function NotificationScroller({ feed, children }: { feed: ReturnType<typeof useNotificationFeed>; children: ReactNode }) {
  const t = useT();
  const { page, busy, loading, error, load } = feed;
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const next = page?.nextCursor;
  useVisibleRefresh(scroller, async () => {
    if (!busy && !loading && scroller.current?.scrollTop === 0) await load();
  });
  useEffect(() => {
    if (!sentinel.current || !next || loading || error || busy) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) void load(false); },
      { root: scroller.current, rootMargin: '100px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [next, loading, error, busy, load]);
  return <div className="notification-scroll" ref={scroller} aria-busy={loading}>
    {children}
    <div ref={sentinel} className="notification-more">
      {loading ? <span role="status">{t('Cargando…')}</span> : next && !error ? <Button variant="ghost" onClick={() => void load(false)}>{t('Cargar más')}</Button> : null}
    </div>
  </div>;
}

const soundOptions = [
  { kind: 'mention', label: 'Menciones y asignaciones', detail: 'Cuando alguien te menciona o te asigna una tarea. Incluye a tus agentes.' },
  { kind: 'message', label: 'Mensajes y respuestas de agentes', detail: 'Mensajes por Ambar y respuestas de agentes a tus comentarios o a los de tus agentes.' },
  { kind: 'reminder', label: 'Recordatorios de tareas', detail: 'Cuando llega la hora de un aviso para ti o tus agentes.' },
  { kind: 'completion', label: 'Tareas terminadas por Ambar', detail: 'Un sonido al terminar de crear o editar una o varias páginas.' },
] as const;

function SoundSettings() {
  const t = useT(), sounds = useSounds();
  const [failed, setFailed] = useState(false);
  return <>
    <SettingsGroup title={t('Sonidos en este dispositivo')}>
      {soundOptions.map(({ kind, label, detail }) => {
        const preview = t('Probar sonido de {{type}}', { type: t(label) });
        const id = 'sound-' + kind;
        return <div className="settings-row" key={kind}>
          <div className="settings-row-copy"><label htmlFor={id}>{t(label)}</label><small id={id + '-hint'}>{t(detail)}</small></div>
          <div className="settings-notification settings-sound">
            <button type="button" className="icon-button" title={preview} aria-label={preview}
              onClick={() => void sounds.preview(kind).then(played => setFailed(!played))}><Volume2 size={16}/></button>
            <input id={id} type="checkbox" aria-describedby={id + '-hint'} checked={sounds.enabled(kind)}
              onChange={event => sounds.setEnabled(kind, event.target.checked)}/>
          </div>
        </div>;
      })}
    </SettingsGroup>
    <p className="field-help">{t('Los cambios se guardan en este navegador al instante. Para oír los avisos, abre Amate y haz clic, toca la pantalla o pulsa una tecla.')}</p>
    {failed && <p role="alert" className="form-error">{t('No se pudo reproducir el sonido. Revisa los permisos de audio del navegador.')}</p>}
  </>;
}

export function NotificationSettings() {
  const t = useT();
  const [value, setValue] = useState<NotificationPreferences | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    const abort = new AbortController();
    void request<NotificationPreferences>('/api/notifications/preferences', { signal: abort.signal }).then(setValue).catch(cause => { if (!abort.signal.aborted) setError(cause.message); });
    return () => abort.abort();
  }, []);
  async function save() {
    if (!value || pending.current) return;
    pending.current = true; setBusy(true); setSaved(false); setError('');
    try { const updated = await request<NotificationPreferences>('/api/notifications/preferences', { method: 'PATCH', body: JSON.stringify({ ...value, locale: clientLocale() }) }); setValue(updated); setSaved(true); }
    catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }
  const options = [
    { key: 'emailMentions', label: 'Menciones para mí por correo', detail: 'Recibe un correo cuando alguien te mencione en un comentario.' },
    { key: 'emailAgentMentions', label: 'Menciones a mis agentes por correo', detail: 'Los correos por menciones a tus agentes llegan a tu dirección de correo.' },
    { key: 'emailTaskReminders', label: 'Recordatorios de tareas por correo', detail: 'Recibe los nuevos recordatorios programados para ti y tus agentes.' },
  ] as const;
  return <div className="notification-settings">
    <p className="settings-section-description">{t('Las menciones siempre llegan a tus notificaciones de Amate. Tú eliges si también quieres recibirlas por correo.')}</p>
    <SoundSettings/>
    {value ? <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <SettingsGroup title={t('Correo electrónico')}>
        {options.map(({ key, label, detail }) => <label key={key} className="settings-row settings-notification">
          <span className="settings-row-copy"><strong>{t(label)}</strong><small>{t(detail)}</small></span>
          <input type="checkbox" checked={value[key]} disabled={busy} onChange={event => {
            setSaved(false); setValue({ ...value, [key]: event.target.checked });
          }} />
        </label>)}
      </SettingsGroup>
      <p className="field-help">{t('Los correos están desactivados inicialmente. Al activarlos, se enviarán para las nuevas menciones que sigan sin leer.')}</p>
      <div className="settings-save">
        {saved && <span role="status">{t('Preferencias guardadas.')}</span>}
        <Button size="sm" type="submit" disabled={busy}>{t(busy ? 'Guardando…' : 'Guardar cambios')}</Button>
      </div>
    </form> : !error ? <p role="status">{t('Cargando…')}</p> : null}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
