'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, LockKeyhole, MailPlus, Volume2, VolumeX } from 'lucide-react';
import { CompanionMark } from '../brand-mark';
import { useT } from '@/i18n/client';
import { DeliveryError, discard, exchangeApi, openEvent, queue } from '@/lib/scriba/exchanges/client';
import { replyIntent } from '@/lib/scriba/exchanges/intent';
import { publicationOf, type Publication } from '@/lib/scriba/exchanges/protocol';
import type { Change, Delivery, EventPage, ExchangeAction, ExchangeBody, Header, MailSummary, Member, MemberInbox, Thread } from '@/lib/scriba/exchanges/protocol';
import { dateLabel, type DocumentSummary } from '../workspace/types';
import { ExchangeCompose, type ComposeSeed, type Composed } from './exchange-compose';
import type { Mailbox } from './exchange-mailbox';
import { ChatTooltip } from './chat-tooltip';

type Opened = { event: Delivery; content?: ExchangeBody; error?: string };
const stateLabel = { open: 'Pendiente', changes: 'Cambios solicitados', rejected: 'Rechazado', accepted: 'Aceptado', applying: 'Publicación en curso', applied: 'Cambio aplicado', conflict: 'Requiere una nueva revisión' };
const eventLabel = { message: 'Mensaje', request: 'Encargo', proposal: 'Propuesta de cambio', reply: 'Respuesta', changes: 'Cambios solicitados', reject: 'Rechazado', accept: 'Aceptado', fulfill: 'Mejora propuesta' };
function Diff({ change, docs }: { change: Change; docs: DocumentSummary[] }) {
  const t = useT();
  const place = (id: string | null) => id ? docs.find(d => d.id === id)?.title ?? id : t('Raíz del espacio');
  const before = change.type === 'move' ? place(change.before) : change.before;
  const after = change.type === 'move' ? place(change.parentId) : change.type === 'section' ? change.markdown : change.title;
  return <details className="exchange-diff"><summary>{t('Ver cambios')}</summary><strong>{t('Antes')}</strong><pre>{before}</pre>
    <strong>{t('Después')}</strong><pre>{after}</pre></details>;
}
export function Exchanges({ box, userName, documents, initial, activeId, pickUnread, conversation, onBack, onDocumentChange }: {
  box: Mailbox; userName: string; documents: DocumentSummary[]; initial?: ComposeSeed; activeId?: string; pickUnread: boolean; conversation: string; onBack: (id?: string) => void; onDocumentChange: () => void;
}) {
  const t = useT();
  const [members, setMembers] = useState<Member[]>(), [items, setItems] = useState<Thread[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [active, setActive] = useState<string | undefined>(activeId), [seed, setSeed] = useState(initial), [opened, setOpened] = useState<Opened[]>([]);
  const [older, setOlder] = useState<number | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<{ id: string; label: string; createdAt: string }[]>();
  const [error, setError] = useState(''), [reload, setReload] = useState(0);
  const auto = useRef(pickUnread), changed = useRef(new Set<string>()), inFlight = useRef(false);
  const generation = useRef(0), pageLimits = useRef(1), noteVersion = useRef<number | undefined>(undefined);
  const own = box.device;
  const deviceId = own?.device.id;
  const thread = items.find(x => x.id === active), inboxUrl = box.url;
  useEffect(() => { let live = true; void exchangeApi<Member[]>(inboxUrl, '?members').then(items => { if (live) setMembers(items); }).catch(e => { if (live) setError(e.message); }); return () => { live = false; }; }, [inboxUrl]);
  useEffect(() => {
    if (!deviceId) return;
    let live = true;
    async function load() {
      let marker = '', result: MemberInbox; const all: Thread[] = [];
      for (let i = 0; i < pageLimits.current; i++) {
        result = await exchangeApi<MemberInbox>(inboxUrl, '?forDevice=' + deviceId + (marker ? '&cursor=' + marker : ''));
        all.push(...result.items); marker = result.next ?? ''; if (!marker) break;
      }
      if (marker && activeId && !all.some(item => item.id === activeId)) {
        const target = await exchangeApi<MemberInbox>(inboxUrl, '?' + new URLSearchParams({ forDevice: deviceId!, item: activeId }));
        all.push(...target.items);
      }
      if (!live) return;
      setItems(all); setCursor(marker || null);
      const firstUnread = auto.current && all.find(i => i.unread);
      if (firstUnread) { auto.current = false; setActive(firstUnread.id); }
    }
    void load().catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [inboxUrl, deviceId, box.last, box.unread, reload, activeId]);
  const select = (id?: string) => { auto.current = false; setDevices(undefined); generation.current++; noteVersion.current = undefined; setNote(''); setOpened([]); setOlder(null); setActive(id); setSeed(undefined); setError(''); };
  const onRead = box.onRead;
  const loadEvents = useCallback(async (id: string, before?: number) => {
    if (!own) return;
    const gen = generation.current;
    let page: EventPage;
    try { page = await exchangeApi<EventPage>(inboxUrl, '?thread=' + id + '&forDevice=' + own.device.id + (before ? '&before=' + before : '')); }
    catch (e) {
      if (gen !== generation.current) return;
      if (e instanceof DeliveryError && ['forbidden', 'not_found', 'device_revoked'].includes(e.code)) { setOpened([]); setOlder(null); setSeed(undefined); }
      throw e;
    }
    const rows = await Promise.all(page.events.map(async (event): Promise<Opened> => {
      try { return { event, content: await openEvent(own, event, page.devices) }; } catch (e) { return { event, error: (e as Error).message }; }
    }));
    if (gen !== generation.current) return;
    setOpened(prev => Array.from(new Map([...prev, ...rows].map(r => [r.event.header.id, r])).values()).sort((a, b) => a.event.header.version - b.event.header.version));
    setOlder(previous => before || previous === null ? page.next : Math.min(previous, page.next ?? previous));
    const read = rows.filter(r => r.content && page.unread.includes(r.event.header.id)).map(r => r.event.header.id);
    if (read.length && document.visibilityState === 'visible') onRead(await exchangeApi<MailSummary>(inboxUrl, '?read&forDevice=' + own.device.id, { id, events: read }));
  }, [own, inboxUrl, onRead]);
  useEffect(() => {
    if (!active || !own) return;
    ++generation.current;
    const load = () => { void loadEvents(active).catch(e => setError(e.message)); };
    load();
    const visible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { ++generation.current; document.removeEventListener('visibilitychange', visible); };
  }, [active, own, loadEvents, thread?.version, reload]);
  useEffect(() => {
    if (thread?.state === 'applying') { const timer = setInterval(() => setReload(n => n + 1), 3000); return () => clearInterval(timer); }
    if (thread?.state === 'applied' && !changed.current.has(thread.proposalId!)) { changed.current.add(thread.proposalId!); onDocumentChange(); }
  }, [thread?.state, thread?.proposalId, onDocumentChange]);
  const base = opened.find(r => r.event.header.id === thread?.proposalId);
  const received = own && thread?.recipientId === own.device.userId;
  const original = opened.find(r => r.event.header.version === 1);
  const pageRole = documents.find(d => d.id === thread?.documentId)?.role;
  const canFulfill = received && thread?.kind === 'request' && !!original?.content && (pageRole === 'editor' || pageRole === 'admin') && ['open', 'accepted', 'conflict'].includes(thread.state);
  const mayReview = received && thread?.state === 'open' && (thread.kind === 'proposal' ? !!base?.content?.change : thread.kind === 'request' && !!original?.content);
  const revise = !received && thread?.kind === 'proposal' && ['changes', 'rejected', 'conflict'].includes(thread.state) && !!base?.content?.change;
  function composeRevision() {
    if (!thread) return;
    const feedback = opened.findLast(r => r.event.header.action === 'changes' || r.event.header.action === 'reject')?.content?.text;
    setSeed({ kind: 'proposal', text: base?.content?.text ?? '', feedback, thread, documentId: thread.documentId ?? undefined, prior: base?.content?.change });
  }
  function composeFulfillment() {
    if (thread && original?.content) setSeed({ kind: 'proposal', text: original.content.text, thread, documentId: thread.documentId ?? undefined });
  }
  async function send(entries: { header: Header; body: ExchangeBody; publication?: Publication }[]) {
    if (!own || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const pending = await queue(own, entries);
      const failed = pending.find(p => entries.some(e => e.header.id === p.id) && p.error);
      box.reload(); setReload(v => v + 1);
      if (failed) throw new Error(failed.error);
      setSeed(undefined); setNote('');
      if (!pending.some(p => p.id === entries[0].header.id)) select(entries[0].header.exchangeId);
      else select();
    } finally { inFlight.current = false; setBusy(false); }
  }
  function headerFor(peerId: string, action: ExchangeAction, data?: Composed): Header {
    const current = !data || seed?.thread ? thread : undefined;
    return { workspaceId: own!.w, senderId: own!.device.userId, peerId, exchangeId: current?.id ?? crypto.randomUUID(), id: crypto.randomUUID(),
      documentId: current?.documentId ?? data?.documentId ?? null, kind: current?.kind ?? data!.kind, action,
      version: (current?.version ?? 0) + 1, proposalId: current?.proposalId ?? null };
  }
  async function compose(data: Composed) {
    const a = seed?.thread?.kind === 'request' ? 'fulfill' : data.kind;
    await send(data.peers.map(p => { const content = { salt: crypto.randomUUID(), text: data.text, change: data.change, changeSalt: data.change ? crypto.randomUUID() : undefined };
      return { header: headerFor(p, a, data), body: a === 'fulfill' ? { salt: content.salt, text: content.text } : content, originConversation: conversation, publication: a === 'fulfill' ? publicationOf(content) : undefined }; }));
  }
  async function respond(a: ExchangeAction) {
    if (!thread || !own || (a === 'accept' && !mayReview)) return;
    if (a !== 'reply' && note.trim() && noteVersion.current !== thread.version) {
      setError('Llegó una respuesta más reciente. Vuelve a abrir el intercambio.'); return;
    }
    const payload = { salt: crypto.randomUUID(), text: note.trim() };
    await send([{ header: headerFor(thread.peer.id, a), body: payload, publication: a === 'accept' && thread.kind === 'proposal' && base?.content ? publicationOf(base.content) : undefined }]).catch(e => setError(e.message));
  }
  const personalPlan = /cost|estimaci|presupuesto|budget/i.test([original?.content?.text, base?.content?.text, opened.at(-1)?.content?.text].join(' '))
    ? 'Puedo separar los costos únicos y recurrentes y señalar qué estimaciones necesitan una fuente.' : 'Puedo preparar un borrador con los detalles solicitados para que lo revises.';
  async function showDevices() {
    try { setDevices(await exchangeApi(inboxUrl, '?devices')); }
    catch (e) { setError((e as Error).message); }
  }
  const label = (x: Thread) => t(x.kind === 'message' ? 'Mensaje' : x.kind === 'proposal' ? 'Propuesta de cambio' : 'Encargo');
  function summary(item: Thread) {
    if (item.state === 'applied') return t('Cambios aplicados');
    if (item.kind !== 'proposal') return label(item) + ' · ' + t(stateLabel[item.state]);
    return t('Cambios propuestos') + ' · ' + t(item.state === 'open' ? 'Pendiente de aprobación' : stateLabel[item.state]);
  }
  return <div className="scriba-exchange" aria-label={t('Mensajes del espacio')}>
    <div className="exchange-toolbar">
      <ChatTooltip label={t('Volver')}>
        <button className="icon-button" aria-label={t('Volver')} onClick={() => devices ? setDevices(undefined) : seed || active ? select() : onBack()}><ArrowLeft size={16}/></button>
      </ChatTooltip>
      <strong>{devices ? t('Dispositivos vinculados') : seed ? t(seed.kind === 'proposal' ? 'Propuesta de cambio' : 'Nuevo mensaje') : thread?.peer.name ?? t('Mensajes del espacio')}</strong>
      <ChatTooltip label={t('Dispositivos vinculados')}>
        <button className="icon-button" aria-label={t('Dispositivos vinculados')} onClick={() => devices ? setDevices(undefined) : void showDevices()}><LockKeyhole size={14}/></button>
      </ChatTooltip>
      <ChatTooltip label={t(box.sound ? 'Silenciar avisos' : 'Activar sonido')}>
        <button className="icon-button" aria-label={t(box.sound ? 'Silenciar avisos' : 'Activar sonido')} onClick={box.toggleSound}>{box.sound ? <Volume2 size={15}/> : <VolumeX size={15}/>}</button>
      </ChatTooltip>
      {!seed && <ChatTooltip label={t('Nuevo mensaje del espacio')} canDisable>
        <button className="icon-button" aria-label={t('Nuevo mensaje del espacio')} disabled={!own} onClick={() => { select(); setSeed({ kind: 'message', text: '' }); }}><MailPlus size={16}/></button>
      </ChatTooltip>}
    </div>
    <div className="exchange-scroll">
    {(error || box.error) && <p role="alert" className="form-error">{t(error || box.error)} <button onClick={() => { setError(''); box.reload(); setReload(v => v + 1); }}>{t('Reintentar')}</button></p>}
    {!own && !box.error && <p role="status">{t('Preparando la entrega segura…')}</p>}
    {!own ? null : devices ? <><p>{t('Solo tus dispositivos vinculados pueden abrir los mensajes que reciban.')}</p>
      {devices.map(d => <div className="exchange-list-item" key={d.id}><span><strong>{t(d.label)}{d.id === own?.device.id ? ' · ' + t('Este dispositivo') : ''}</strong><small>{dateLabel(d.createdAt)}</small></span>
        {d.id !== own?.device.id && <button className="text-link" onClick={async () => { try { await exchangeApi(inboxUrl, '?unlink', { id: d.id }); await showDevices(); } catch (e) { setError((e as Error).message); } }}>{t('Desvincular')}</button>}</div>)}</>
      : seed && members && own ? <ExchangeCompose seed={seed} members={members} documents={documents} url={inboxUrl} sending={busy} onSubmit={compose} onCancel={() => setSeed(undefined)} /> :
    thread && !seed ? <>
      <div className="exchange-context"><span role="status">{summary(thread)}</span>
        {thread.documentId && <a href={'/app?workspace=' + own?.w + '&document=' + thread.documentId}>{documents.find(d => d.id === thread.documentId)?.title ?? t('Abrir documento')}</a>}</div>
      {older && <button onClick={() => void loadEvents(thread.id, older).catch(e => setError(e.message))}>{t('Ver mensajes anteriores')}</button>}
      <div role="log" aria-live="polite">{opened.map(({ event, content, error }) => <article key={event.header.id} className="exchange-event" data-mine={event.header.senderId === own?.device.userId}>
        <small>{event.header.senderId === own?.device.userId ? t('Tú') : thread.peer.name} · {t(eventLabel[event.header.action])}</small>
        {content ? <>{content.text && <p>{content.text}</p>}{content.change && <Diff change={content.change} docs={documents}/>}</> : <p role="alert">{t(error!)}</p>}
      </article>)}</div>
      {mayReview && <p className="exchange-prompt"><CompanionMark size={14}/> {thread.kind === 'proposal'
        ? t('Hola, {{name}}. {{peer}} te propone el cambio que ves arriba. ¿Apruebas esta versión?', { name: userName, peer: thread.peer.name })
        : t('Hola, {{name}}. {{peer}} te envió este encargo. ¿Lo aceptas?', { name: userName, peer: thread.peer.name }) + (canFulfill ? ' ' + t(personalPlan) : '')}</p>}
      {revise && <p className="exchange-prompt"><CompanionMark size={14}/> {thread.state === 'rejected' ? t('{{peer}} rechazó tu propuesta.', { peer: thread.peer.name }) + ' ' : thread.state === 'changes' ? t('{{peer}} te pidió cambios.', { peer: thread.peer.name }) + ' ' : ''}{t(personalPlan)}</p>}
      <div className="exchange-actions">
        {mayReview && <><button className="button" disabled={busy} onClick={() => void respond('accept')}>{t(thread.kind === 'proposal' ? 'Aprobar y publicar' : 'Aceptar encargo')}</button>
          {thread.kind === 'proposal' && <button className="button ghost" disabled={busy} onClick={() => void respond('changes')}>{t('Pedir cambios')}</button>}
          <button className="button ghost" disabled={busy} onClick={() => void respond('reject')}>{t('Rechazar')}</button></>}
        {revise && <button className="button" onClick={composeRevision}>{t('Preparar nueva versión')}</button>}
        {canFulfill && <button className="button ghost" onClick={composeFulfillment}>{t('Preparar la mejora')}</button>}
      </div>
      <form className="exchange-note" onSubmit={e => {
        e.preventDefault(); if (!note.trim() || busy) return;
        const intent = replyIntent(note);
        if (revise && /^(s[ií]|yes|prepara)/i.test(note)) { composeRevision(); return; }
        if (canFulfill && /^(prepara|realiza|hazlo|prepare)/i.test(note)) { composeFulfillment(); return; }
        void respond(mayReview && intent !== 'reply' && (intent !== 'changes' || thread.kind === 'proposal') ? intent : 'reply');
      }}>
        <label>{t('Respuesta o motivo')}<textarea className="input" rows={2} maxLength={4000} value={note} onChange={e => { if (!note.trim()) noteVersion.current = thread.version; setNote(e.target.value); }} /></label>
        <button className="button ghost" disabled={busy || !note.trim()}>{t('Responder')}</button>
      </form>
      {!received && <button className="text-link" onClick={() => onBack(thread.conversationId)}>{t('Volver a mi conversación')}</button>}
    </> : !seed && <>
      {box.pending.map(p => <article className="exchange-event" key={p.id}><small>{members?.find(m => m.id === p.peerId)?.name}</small>
        <p>{p.text}</p><small role="status">{t(p.error || 'Pendiente de entrega segura. Se enviará cuando ambos dispositivos estén listos.')}</small>
        {own && <button className="text-link" onClick={() => void discard(own, p.id).then(box.reload)}>{t('Quitar de pendientes')}</button>}</article>)}
      {!items.length && !box.pending.length && own && <p className="muted">{t('Todavía no hay mensajes del espacio.')}</p>}
      {items.map(i => <button type="button" className="exchange-list-item" key={i.id} onClick={() => select(i.id)}>
        <span><strong>{i.peer.name}</strong><small>{summary(i)}</small></span>{i.unread > 0 && <b>{i.unread}</b>}</button>)}
      {cursor && <button onClick={() => { pageLimits.current++; setReload(n => n + 1); }}>{t('Ver mensajes anteriores')}</button>}
    </>}
    </div>
  </div>;
}
