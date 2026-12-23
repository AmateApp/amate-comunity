'use client';

import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Ellipsis, Pencil, Reply, SmilePlus, Trash2 } from 'lucide-react';
import { useT } from '@/i18n/client';
import type { CommentEntry, CommentsPage, CommentReaction } from '@/lib/comment-types';
import { request, dateLabel } from '@/components/workspace/types';
import { Button } from '@/components/ui/button';
import * as Popover from '@radix-ui/react-popover';
import { CommentAvatar } from './comment-avatar';
import { CommentComposer } from './comment-composer';
import { useVisibleRefresh } from './use-visible-refresh';

const EmojiPicker = lazy(() => import('../workspace/navigation-emoji-picker'));

function mergeItems(previous: CommentEntry[], next: CommentEntry[]) {
  const byId = new Map(previous.map(item => [item.id, item]));
  for (const item of next) byId.set(item.id, item);
  return [...byId.values()];
}
type Placement = 'start' | 'end' | 'replace';
function place(items: CommentEntry[], entry: CommentEntry, placement: Placement) {
  if (placement === 'replace') return items.map(item => item.id === entry.id ? entry : item);
  const rest = items.filter(item => item.id !== entry.id);
  return placement === 'start' ? [entry, ...rest] : [...rest, entry];
}
function useCommentsPage(documentId: string, rootId: string | undefined, active: boolean) {
  const [items, setItems] = useState<CommentEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const next = useRef<string | null | undefined>(undefined);
  const pending = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const clock = useRef(0);
  const changes = useRef(new Map<string, { entry: CommentEntry; placement: Placement; version: number }>());
  const known = useRef(new Set<string>());
  const gap = useRef<{ boundary: Set<string>; resume: string | null } | null>(null);
  const tailStart = useRef<string | undefined>(undefined);
  const upsert = useCallback((entry: CommentEntry, placement: Placement = 'replace') => {
    const previous = changes.current.get(entry.id);
    changes.current.set(entry.id, { entry, placement: previous?.placement ?? placement, version: ++clock.current });
    if (placement !== 'replace' && !known.current.has(entry.id)) setTotal(total => total + 1);
    known.current.add(entry.id);
    setItems(items => place(items, entry, placement));
  }, []);
  const load = useCallback(async (reset = false, preserve = false) => {
    if ((preserve && pending.current) || (!reset && (pending.current || next.current === null))) return;
    controller.current?.abort();
    const requestController = new AbortController(); controller.current = requestController;
    const current = ++generation.current;
    const startedAt = clock.current;
    const previousCursor = next.current;
    const previousKnown = new Set(known.current);
    const currentGap = gap.current;
    pending.current = true; setLoading(true); setError('');
    const query = new URLSearchParams();
    if (rootId) query.set('rootId', rootId);
    const queryCursor = rootId && preserve ? tailStart.current : !reset ? next.current ?? undefined : undefined;
    if (queryCursor) query.set('cursor', queryCursor);
    try {
      const result = await request<CommentsPage>(`/api/documents/${documentId}/comments?${query}`, { signal: requestController.signal });
      if (current !== generation.current || requestController.signal.aborted) return;
      // A slow response must not erase a comment or reaction posted while it
      // was in flight. Only changes newer than this request override its data.
      const newer = [...changes.current.values()].filter(change => change.version > startedAt);
      if (rootId && !preserve) tailStart.current = queryCursor;
      changes.current.clear();
      if (reset && !preserve) { known.current = new Set(); gap.current = null; }
      for (const entry of [...result.items, ...newer.map(change => change.entry)]) known.current.add(entry.id);
      setItems(previous => {
        const incoming = new Set(result.items.map(item => item.id));
        let merged: CommentEntry[];
        if (preserve) merged = rootId ? mergeItems(previous, result.items) : [...result.items, ...previous.filter(item => !incoming.has(item.id))];
        else if (currentGap && !reset) {
          const rest = previous.filter(item => !incoming.has(item.id));
          const index = rest.findIndex(item => currentGap.boundary.has(item.id));
          merged = index < 0 ? [...rest, ...result.items] : [...rest.slice(0, index), ...result.items, ...rest.slice(index)];
        } else merged = reset ? result.items : mergeItems(previous, result.items);
        return newer.reduce((items, change) => place(items, change.entry, change.placement), merged);
      });
      if (preserve && previousKnown.size) {
        if (!rootId && result.nextCursor && !result.items.some(item => previousKnown.has(item.id))) {
          gap.current = { boundary: previousKnown, resume: previousCursor ?? null };
          next.current = result.nextCursor;
        } else next.current = rootId && previousCursor === null ? result.nextCursor : previousCursor ?? null;
      } else if (currentGap && !reset && (result.items.some(item => currentGap.boundary.has(item.id)) || !result.nextCursor)) {
        next.current = currentGap.resume; gap.current = null;
      } else next.current = result.nextCursor;
      setCursor(next.current); setTotal(total => Math.max(total, result.total));
    } catch (cause) { if (!requestController.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (current === generation.current && !requestController.signal.aborted) { pending.current = false; setLoading(false); } }
  }, [documentId, rootId]);
  useEffect(() => {
    if (active) void load(true);
    return () => { ++generation.current; controller.current?.abort(); pending.current = false; };
  }, [active, load]);
  const refresh = useCallback(() => gap.current ? load() : load(true, true), [load]);
  return { items, upsert, total, loading, error, cursor, load, refresh };
}

function LoadMore({ loading, error, more, onLoad }: { loading: boolean; error: string; more: boolean; onLoad: () => void }) {
  const t = useT();
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more || loading || error || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) onLoad(); }, { rootMargin: '250px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [more, loading, error, onLoad]);
  return <div className="comments-load-more" ref={sentinel}>
    {loading && <p role="status">{t('Cargando comentarios…')}</p>}
    {error && <p className="comment-error" role="alert">{error}</p>}
    {(more || error) && <Button variant="outline" disabled={loading} onClick={onLoad}>{t(error ? 'Reintentar' : 'Cargar más comentarios')}</Button>}
  </div>;
}
function CommentBody({ entry }: { entry: CommentEntry }) {
  const content = [];
  let position = 0;
  for (const mention of entry.mentions) {
    content.push(entry.body.slice(position, mention.start));
    content.push(<span key={`${mention.start}:${mention.key}`} className="comment-mention">{entry.body.slice(mention.start, mention.end)}</span>);
    position = mention.end;
  }
  content.push(entry.body.slice(position));
  return <p className="comment-body">{content}</p>;
}
function CommentCard({ documentId, entry, onChange, onReply, highlighted = false }: { documentId: string; entry: CommentEntry; onChange: (entry: CommentEntry) => void; onReply: () => void; highlighted?: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState<CommentEntry | null>(null);
  const [picking, setPicking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const card = useRef<HTMLElement>(null);
  const currentEntry = useRef(entry); currentEntry.current = entry;
  useVisibleRefresh(card, async () => {
    if (busyRef.current || card.current?.querySelector('textarea')) return;
    const observed = currentEntry.current;
    const updated = await request<CommentEntry>(`/api/documents/${documentId}/comments/${entry.id}`);
    if (currentEntry.current === observed && !busyRef.current && !card.current?.querySelector('textarea')) onChange(updated);
  });
  useEffect(() => {
    if (!highlighted) return;
    // During a cold open the native loading dialog makes the page inert.
    // Wait for its exit before moving focus, even when the comment loads first.
    const controller = new AbortController();
    let frame: number;
    function reveal() {
      frame = requestAnimationFrame(() => {
        const modal = document.querySelector('dialog:modal');
        if (modal) {
          modal.addEventListener('close', reveal, { once: true, signal: controller.signal });
          return;
        }
        card.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
        card.current?.focus({ preventScroll: true });
      });
    }
    reveal();
    return () => { controller.abort(); cancelAnimationFrame(frame); };
  }, [highlighted]);
  async function mutate(emoji?: CommentReaction) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const updated = await request<CommentEntry>(`/api/documents/${documentId}/comments/${entry.id}${emoji ? '/reactions' : ''}`, {
        method: emoji ? 'POST' : 'DELETE', body: JSON.stringify(emoji ? { emoji, active: !entry.reactions.find(reaction => reaction.emoji === emoji)?.mine } : {}),
      });
      onChange(updated); setDeleting(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <article ref={card} tabIndex={-1} id={`comment-${entry.id}`} className={`comment-card${highlighted ? ' comment-highlighted' : ''}`} data-comment-id={entry.id}>
    <CommentAvatar author={entry.author} />
    {!entry.deleted && !editing && <button type="button" className="comment-touch-actions icon-button" aria-label={t('Acciones del comentario')}
      onClick={() => card.current?.focus({ preventScroll: true })}><Ellipsis size={16} /></button>}
    <div className="comment-content"><header className="comment-meta"><strong>{entry.author.name === 'Cuenta eliminada' ? t('Cuenta eliminada') : entry.author.name}</strong>{entry.author.kind === 'agent' && <span className="comment-agent-badge">{entry.author.ownerName ? t('Agente de IA de {{name}}', { name: entry.author.ownerName }) : t('Agente IA')}</span>}<time dateTime={entry.createdAt}>{dateLabel(entry.createdAt)}</time>{entry.editedAt && !entry.deleted && <small>{t('Editado')}</small>}</header>
      {entry.replyTo && <p className={entry.depth > 3 ? 'comment-reply-to' : 'sr-only'}>{t('En respuesta a {{name}}', { name: entry.replyTo })}</p>}
      {entry.deleted ? <p className="comment-deleted">{t('Comentario eliminado')}</p> : editing ? <CommentComposer documentId={documentId} initial={editing} onDone={updated => { onChange(updated); setEditing(null); }} onCancel={() => setEditing(null)} /> : <CommentBody entry={entry} />}
      {!entry.deleted && !editing && <div className="comment-actions" data-picking={picking || undefined}>
        {entry.reactions.map(reaction => <button type="button" key={reaction.emoji} disabled={busy}
          className={reaction.count ? 'comment-reaction counted' : 'comment-reaction'}
          aria-label={t('Reaccionar con {{emoji}}', { emoji: reaction.emoji })} aria-pressed={reaction.mine}
          onClick={() => void mutate(reaction.emoji)}>
          <span aria-hidden="true">{reaction.emoji}</span>{reaction.count > 0 && <span>{reaction.count}</span>}
        </button>)}
        <Popover.Root open={picking} onOpenChange={setPicking}>
          <Popover.Trigger disabled={busy} aria-label={t('Agregar reacción')} title={t('Agregar reacción')}><SmilePlus size={17} /></Popover.Trigger>
          <Popover.Portal><Popover.Content align="center" sideOffset={6} collisionPadding={10} className="reaction-picker" aria-label={t('Agregar reacción')}>
            <Suspense fallback={<p role="status">{t('Cargando emojis…')}</p>}>
              <EmojiPicker onSelect={emoji => { setPicking(false); void mutate(emoji); }} />
            </Suspense>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <button type="button" onClick={onReply}><Reply size={14} aria-hidden="true" />{t('Responder')}</button>
        {entry.canEdit && <button type="button" aria-label={t('Editar comentario')} onClick={() => setEditing(entry)}><Pencil size={14} aria-hidden="true" /></button>}
        {entry.canDelete && <button type="button" aria-label={t('Eliminar comentario')} onClick={() => setDeleting(true)}><Trash2 size={14} aria-hidden="true" /></button>}
      </div>}
      {deleting && <div className="comment-delete-confirm"><p>{t('Se eliminará el comentario y se conservarán sus respuestas.')}</p><Button variant="outline" disabled={busy} onClick={() => setDeleting(false)}>{t('Cancelar')}</Button><Button disabled={busy} onClick={() => void mutate()}>{t('Confirmar eliminación')}</Button></div>}
      {error && <p className="comment-error" role="alert">{error}</p>}
    </div>
  </article>;
}
function CommentThread({ documentId, root, onChange, focused, onFocusedChange }: { documentId: string; root: CommentEntry; onChange: (entry: CommentEntry) => void; focused?: CommentEntry; onFocusedChange: (entry: CommentEntry) => void }) {
  const t = useT();
  const [expanded, setExpanded] = useState(!!focused?.rootId);
  useEffect(() => { if (focused?.rootId) setExpanded(true); }, [focused?.id, focused?.rootId]);
  const [replyTo, setReplyTo] = useState<CommentEntry | null>(null);
  const replies = useCommentsPage(documentId, root.id, expanded);
  const thread = useRef<HTMLDivElement>(null);
  const currentRoot = useRef(root); currentRoot.current = root;
  useVisibleRefresh(thread, async () => {
    const observed = currentRoot.current;
    const updated = await request<CommentEntry>(`/api/documents/${documentId}/comments/${root.id}`);
    if (currentRoot.current === observed) onChange(updated);
    await replies.refresh();
  }, expanded);
  function focusReply() {
    const input = thread.current?.querySelector<HTMLTextAreaElement>('.comment-reply-composer textarea');
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
  function reply(entry: CommentEntry) {
    setExpanded(true);
    setReplyTo(entry);
    requestAnimationFrame(focusReply);
  }
  useEffect(() => {
    if (replyTo && !replies.loading && thread.current?.querySelector('.comment-reply-composer textarea:focus')) focusReply();
  }, [replyTo, replies.loading]);
  // A linked reply may be outside the first page. Wait for the initial
  // page before mounting it so earlier replies cannot push focus offscreen.
  const pinReply = focused?.rootId && (replies.cursor !== undefined || replies.error)
    && !replies.items.some(entry => entry.id === focused.id);
  const entries = pinReply ? [...replies.items, focused] : replies.items;
  // A deep link or a newly posted reply can arrive before its parent page.
  const loaded = new Set(entries.map(entry => entry.id));
  const children = new Map<string, CommentEntry[]>();
  for (const entry of entries) {
    const parent = entry.parentId && loaded.has(entry.parentId) ? entry.parentId : root.id;
    const group = children.get(parent) ?? [];
    group.push(entry);
    children.set(parent, group);
  }
  function renderReplies(parent: string, level = 1): ReactNode {
    const cards: ReactNode[] = [];
    for (const entry of children.get(parent) ?? []) {
      cards.push(<CommentCard documentId={documentId} entry={entry} key={entry.id}
        onChange={updated => { replies.upsert(updated); onFocusedChange(updated); }}
        onReply={() => reply(entry)} highlighted={focused?.id === entry.id} />);
      if (children.has(entry.id)) {
        cards.push(<div key={entry.id + '-children'} className={level < 3 ? 'comment-branch' : undefined}>
          {renderReplies(entry.id, level + 1)}
        </div>);
      }
    }
    return cards;
  }
  return <div className="comment-thread" ref={thread}>
    <CommentCard documentId={documentId} entry={root} onChange={onChange} onReply={() => reply(root)} highlighted={focused?.id === root.id} />
    {expanded && <div className="comment-replies">{renderReplies(root.id)}<LoadMore loading={replies.loading} error={replies.error} more={!!replies.cursor} onLoad={() => void replies.load()} /></div>}
    {(root.replyCount > 0 || expanded) && <div className="comment-thread-controls"><button type="button" aria-expanded={expanded} onClick={() => { setExpanded(value => !value); setReplyTo(null); }}><ChevronDown size={15} aria-hidden="true" />{t(expanded ? 'Ocultar respuestas' : 'Ver respuestas ({{count}})', { count: root.replyCount })}</button></div>}
    {replyTo && <div className="comment-reply-composer"><p>{t('En respuesta a {{name}}', { name: replyTo.author.name })}</p><CommentComposer key={replyTo.id} documentId={documentId} parentId={replyTo.id} onCancel={() => setReplyTo(null)} onDone={entry => { replies.upsert(entry, 'end'); onChange({ ...root, replyCount: root.replyCount + 1 }); setReplyTo(null); }} /></div>}
  </div>;
}

export function DocumentComments({ documentId, focusCommentId }: { documentId: string; focusCommentId?: string | null }) {
  const t = useT();
  const section = useRef<HTMLElement>(null);
  const [active, setActive] = useState(false);
  const feed = useCommentsPage(documentId, undefined, active || !!focusCommentId);
  useVisibleRefresh(section, feed.refresh, active || !!focusCommentId);
  const [focus, setFocus] = useState<{ root: CommentEntry; entry: CommentEntry } | null>(null);
  const [focusError, setFocusError] = useState('');
  const updateFocused = useCallback((entry: CommentEntry) => setFocus(current => current ? {
    root: current.root.id === entry.id ? entry : current.root,
    entry: current.entry.id === entry.id ? entry : current.entry,
  } : null), []);
  useEffect(() => {
    setFocus(null); setFocusError('');
    if (!focusCommentId || !/^[a-f0-9-]{36}$/i.test(focusCommentId)) return;
    const abort = new AbortController();
    void (async () => {
      try {
        const entry = await request<CommentEntry>(`/api/documents/${documentId}/comments/${focusCommentId}`, { signal: abort.signal });
        const root = entry.rootId ? await request<CommentEntry>(`/api/documents/${documentId}/comments/${entry.rootId}`, { signal: abort.signal }) : entry;
        if (!abort.signal.aborted) setFocus({ root, entry });
      } catch (cause) { if (!abort.signal.aborted) setFocusError((cause as Error).message); }
    })();
    return () => abort.abort();
  }, [documentId, focusCommentId]);
  useEffect(() => {
    if (!section.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setActive(true); observer.disconnect(); } }, { rootMargin: '400px' });
    observer.observe(section.current);
    return () => observer.disconnect();
  }, []);
  return <section className="document-comments" aria-label={t('Comentarios del documento')} ref={section}>
    <p className="comments-intro">{t('Una conversación para personas y agentes.')}</p>
    <CommentComposer documentId={documentId} onDone={entry => feed.upsert(entry, 'start')} />
    {active && !feed.loading && !feed.error && feed.items.length === 0 && <p className="comments-empty">{t('Abre la conversación con el primer comentario.')}</p>}
    {focusError && <p role="alert" className="comment-error">{focusError}</p>}
    <div className="comments-feed">{(focus && !feed.items.some(entry => entry.id === focus.root.id) ? [focus.root, ...feed.items] : feed.items).map(entry => <CommentThread documentId={documentId} key={entry.id} root={entry} onChange={updated => { feed.upsert(updated); updateFocused(updated); }} onFocusedChange={updateFocused} focused={focus?.root.id === entry.id ? focus.entry : undefined} />)}</div>
    <LoadMore loading={feed.loading} error={feed.error} more={!!feed.cursor} onLoad={() => void feed.load()} />
  </section>;
}
