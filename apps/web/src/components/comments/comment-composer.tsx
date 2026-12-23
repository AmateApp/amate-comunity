'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Send } from 'lucide-react';
import { CommentAvatar } from './comment-avatar';
import { useT } from '@/i18n/client';
import type { CommentEntry, CommentTarget, MentionInput } from '@/lib/comment-types';
import { Button } from '@/components/ui/button';
import { request } from '@/components/workspace/types';

type DraftMention = MentionInput & { name: string };
/** Keep a mention only while its exact text survives an edit; shift later offsets. */
function moveMentions(before: string, after: string, mentions: DraftMention[]) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let suffix = 0;
  while (suffix < before.length - start && suffix < after.length - start && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const end = before.length - suffix;
  const delta = after.length - before.length;
  return mentions.flatMap(mention => mention.end <= start ? [mention] : mention.start >= end ? [{ ...mention, start: mention.start + delta, end: mention.end + delta }] : []);
}

export function CommentComposer({ documentId, parentId, initial, onDone, onCancel }: {
  documentId: string; parentId?: string; initial?: CommentEntry;
  onDone: (comment: CommentEntry) => void; onCancel?: () => void;
}) {
  const t = useT();
  const controlId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const submissionId = useRef<string | null>(null);
  const submitting = useRef(false);
  const [body, setBody] = useState(initial?.body ?? '');
  const [mentions, setMentions] = useState<DraftMention[]>(initial?.mentions ?? []);
  const [activeMention, setActiveMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [targets, setTargets] = useState<CommentTarget[]>([]);
  const [selected, setSelected] = useState(0);
  const [searching, setSearching] = useState(false);
  const [mentionError, setMentionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!activeMention) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true); setMentionError('');
      void request<{ items: CommentTarget[] }>(`/api/documents/${documentId}/comments/mentions?q=${encodeURIComponent(activeMention.query)}`, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) { setTargets(result.items); setSelected(0); } })
        .catch(cause => { if (!controller.signal.aborted) setMentionError(cause.message); })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [activeMention, documentId]);

  function locateMention(text: string, caret: number, currentMentions: DraftMention[]) {
    const match = /(?:^|\s)@([^@\n]{0,50})$/.exec(text.slice(0, caret));
    const start = match ? caret - match[1].length - 1 : -1;
    if (!match || currentMentions.some(mention => start < mention.end && caret >= mention.start)) { setActiveMention(null); setTargets([]); return; }
    setTargets([]); setSelected(0); setMentionError('');
    setActiveMention({ start, end: caret, query: match[1] });
  }
  function change(text: string, caret: number) {
    const shifted = moveMentions(body, text, mentions);
    submissionId.current = null;
    setBody(text); setMentions(shifted); locateMention(text, caret, shifted);
  }
  function choose(target: CommentTarget) {
    if (!activeMention) return;
    const { start, end } = activeMention;
    const text = `@${target.name}`;
    const replacement = `${text} `;
    const delta = replacement.length - (end - start);
    setBody(body.slice(0, start) + replacement + body.slice(end));
    setMentions([...mentions.filter(mention => mention.end <= start || mention.start >= end).map(mention => mention.start >= end ? { ...mention, start: mention.start + delta, end: mention.end + delta } : mention), { key: target.key, name: target.name, start, end: start + text.length }].sort((a, b) => a.start - b.start));
    submissionId.current = null; setActiveMention(null); setTargets([]);
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(start + replacement.length, start + replacement.length); });
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (activeMention && targets.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setSelected(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + targets.length) % targets.length); }
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); choose(targets[selected]); }
    }
    if (event.key === 'Escape') { setActiveMention(null); setTargets([]); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !body.trim()) return;
    submitting.current = true; setBusy(true); setError(''); setActiveMention(null);
    submissionId.current ??= crypto.randomUUID();
    const data = { body, mentions: mentions.map(({ key, start, end }) => ({ key, start, end })) };
    try {
      const comment = await request<CommentEntry>(`/api/documents/${documentId}/comments${initial ? `/${initial.id}` : ''}`, {
        method: initial ? 'PATCH' : 'POST', body: JSON.stringify(initial ? { ...data, expectedRevision: initial.revision } : { ...data, id: submissionId.current, ...(parentId ? { parentId } : {}) }),
      });
      setBody(''); setMentions([]); submissionId.current = null; onDone(comment);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('No se pudo publicar el comentario.')); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <form className="comment-composer" onSubmit={event => void submit(event)}>
    <label className="sr-only" htmlFor={controlId}>{t(initial ? 'Editar comentario' : parentId ? 'Tu respuesta' : 'Tu comentario')}</label>
    <textarea id={controlId} ref={textarea} value={body} disabled={busy} maxLength={5000} rows={3}
      placeholder={t(parentId ? 'Escribe una respuesta…' : 'Comparte una idea o pregunta…')}
      onChange={event => change(event.target.value, event.target.selectionStart)} onKeyDown={keyDown}
      role="combobox" aria-autocomplete="list" aria-expanded={!!activeMention} aria-controls={activeMention ? `${controlId}-mentions` : undefined}
      aria-activedescendant={activeMention && targets[selected] ? `${controlId}-option-${selected}` : undefined} aria-describedby={`${controlId}-hint`} />
    {activeMention && <div className="comment-mention-menu" id={`${controlId}-mentions`} role="listbox" aria-label={t('Personas y agentes')}>
      {targets.map((target, index) => <button type="button" role="option" id={`${controlId}-option-${index}`} aria-selected={selected === index} key={target.key} onMouseDown={event => event.preventDefault()} onClick={() => choose(target)}>
        <CommentAvatar author={target} /><span><strong>{target.name}</strong><small>{target.kind === 'agent' ? `${t('Agente IA')} · ${target.ownerName}` : t('Persona')}</small></span>
      </button>)}
      {!targets.length && <p role="status">{searching ? t('Buscando…') : mentionError || t('No hay coincidencias. Sigue escribiendo para buscar.')}</p>}
    </div>}
    <div className="comment-composer-actions"><small id={`${controlId}-hint`}>{t('Escribe @ para mencionar a una persona o agente.')}</small><span>{body.length}/5000</span></div>
    {error && <p className="comment-error" role="alert">{error}</p>}
    <div className="comment-submit">{onCancel && <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{t('Cancelar')}</Button>}<Button type="submit" disabled={busy || !body.trim()}><Send size={14} aria-hidden="true" />{busy ? t('Guardando…') : t(initial ? 'Guardar comentario' : parentId ? 'Publicar respuesta' : 'Comentar')}</Button></div>
  </form>;
}
