'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useEditorState, type Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import { Check, ChevronDown, Eraser, Pipette } from 'lucide-react';
import { highlightColor, readDocument, type HighlightMutation } from '@amate/editor';
import { useT } from '@/i18n/client';
import { request } from '../workspace/types';
import { FormatInkHighlighterIcon } from './format-ink-highlighter-icon';
import { inkStyle, inkKey, marksAt } from './ink';
import { useHighlights } from './provider';
import { highlightPalette as palette } from './palette';

const labels = ['Amarillo', 'Melocotón', 'Rosa', 'Lavanda', 'Azul', 'Verde'];

// Compare decorated positions, including legacy duplicates that differ
// only by a trailing space or sentence punctuation.
function authorMarks(editor: Editor, mine: string) {
  const state = editor.state;
  const { from, to, empty } = state.selection;
  const items = marksAt(state).filter(item => item.author.key === mine);
  if (!items.length) return [];
  const trimEnd = (a: number, b: number) => {
    const extra = state.doc.textBetween(a, b).match(/[\s.,;:!?…]+$/u)?.[0].length ?? 0;
    return b - extra > a ? b - extra : b;
  };
  const end = trimEnd(from, to);
  const spans = inkKey.getState(state)!.find().sort((a,b) => a.from - b.from);
  const groups = new Map<string, { item: typeof items[number]; duplicates: typeof items; active: boolean; size: number }>();
  for (const item of items) {
    const ranges: { from: number; to: number }[] = [];
    for (const span of spans) {
      if (!span.spec.marks.includes(item)) continue;
      const previous = ranges.at(-1);
      if (previous?.to === span.from) previous.to = span.to;
      else ranges.push({ from: span.from, to: span.to });
    }
    if (!ranges.length) continue;
    const first = ranges[0].from, last = ranges.at(-1)!;
    const size = last.to - first;
    const active = empty || (first <= from && last.to >= end && ranges.some(r => r.from <= from && r.to > from)
      && ranges.some(r => r.from < end && r.to >= end));
    const key = JSON.stringify([...ranges.slice(0, -1), { from: last.from, to: trimEnd(last.from, last.to) }]);
    const group = groups.get(key);
    if (!group) groups.set(key, { item, duplicates: [], active, size });
    else {
      group.active ||= active;
      if (group.size < size) {
        group.duplicates.push(group.item);
        group.item = item;
        group.size = size;
      } else group.duplicates.push(item);
    }
  }
  return [...groups.values()].sort((a, b) => a.size - b.size);
}

function selection(editor: Editor, doc: Y.Doc, mine: string) {
  const { from, to, empty } = editor.state.selection;
  return { from, to, empty, revision: readDocument(doc).revision, own: authorMarks(editor, mine) };
}

export function Marker({ editor, doc, userId }: { editor: Editor; doc: Y.Doc; userId: string }) {
  const context = useHighlights();
  const t = useT();
  const [recent, setRecent] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saved = useRef<ReturnType<typeof selection> | null>(null);
  const key = 'amate:ink:' + userId;
  const last = recent[0] ?? palette[0];
  const valid = highlightColor.safeParse(custom).success;
  useEffect(() => {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(list)) setRecent(list.filter(c => highlightColor.safeParse(c).success).slice(0, 7));
    } catch { /* Defaults work without storage. */ }
  }, [key]);
  const active = useEditorState({ editor, selector: ({ editor }) =>
    !!context && authorMarks(editor, context.mine).some(group => group.active) });
  if (!context) return null;
  const { documentId, mine, refresh } = context;
  function toggle(value: boolean) {
    if (value) {
      saved.current = selection(editor, doc, mine);
      setCustom(undefined); setError('');
    }
    setOpen(value);
  }
  async function apply(color?: string, removeId?: string, toggleMark = false) {
    if (busy) return;
    const current = open && saved.current || selection(editor, doc, mine);
    const { from, to, empty, revision, own } = current;
    const group = own.find(entry => removeId ? entry.item.highlightId === removeId : entry.active);
    const target = group?.item;
    const remove = !!removeId || (toggleMark && !!target);
    const duplicates = group?.duplicates.map(({ highlightId, annotationRevision }) => ({ highlightId, expectedAnnotationRevision: annotationRevision }));
    function warn(message: string) {
      if (!open) toggle(true);
      setError(message);
    }
    if (removeId && !target) return;
    if (!remove && !target && empty) return warn(t('Selecciona texto para subrayar'));
    if (revision !== readDocument(doc).revision) return warn(t('El texto cambió. Vuelve a seleccionarlo.'));
    const operationId = crypto.randomUUID();
    const input: HighlightMutation = target
      ? { action: remove ? 'delete' : 'update', highlightId: target.highlightId, expectedAnnotationRevision: target.annotationRevision, operationId,
          ...(duplicates?.length && { duplicates }), ...(!remove && { color }) }
      : { action: 'create', selector: { from, to }, color: color!, expectedContentRevision: revision, operationId };
    setBusy(true);
    try {
      const write = () => request('/api/documents/' + documentId + '/highlights', { method: 'POST', body: JSON.stringify(input) });
      await write().catch(error => { if (error.status && error.status < 500) throw error; return write(); });
      if (color && !remove) {
        const next = [...new Set([color, ...recent])].slice(0, 7);
        setRecent(next);
        try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Use this session's color. */ }
      }
      refresh();
      setOpen(false);
      if (!editor.isDestroyed && revision === readDocument(doc).revision) editor.chain().setTextSelection({ from, to }).focus(undefined, { scrollIntoView: false }).run();
    } catch (cause) { warn((cause as Error).message); }
    finally { setBusy(false); }
  }
  const swatch = (color: string, label: string) => <button type="button" key={color} title={label} aria-label={label} disabled={busy}
    style={{ backgroundColor: color }} aria-pressed={last === color} onClick={() => void apply(color)}>{last === color && <Check size={15}/>}</button>;
  return <Popover.Root open={open} onOpenChange={toggle}>
    <button type="button" className={'toolbar-button ink-marker' + (active ? ' is-active' : '')} aria-pressed={active} title={t(active ? 'Quitar mi subrayado' : 'Subrayar')} aria-label={t('Subrayar')} disabled={busy}
      style={{ '--ink-color': last } as CSSProperties} onMouseDown={e => e.preventDefault()} onClick={() => void apply(last, undefined, true)}><FormatInkHighlighterIcon size={16}/></button>
    <Popover.Trigger type="button" className="toolbar-button ink-arrow" aria-label={t('Colores de subrayado')} title={t('Colores de subrayado')}
      onMouseDown={e => e.preventDefault()}><ChevronDown size={13}/></Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="ink-popover ink-palette" align="start" sideOffset={10} collisionPadding={10} aria-label={t('Subrayar')}
        onCloseAutoFocus={e => e.preventDefault()}>
        <strong>{t('Subrayar')}</strong>
        <div className="ink-colors">{palette.map((c, i) => swatch(c, t(labels[i])))}</div>
        {recent.some(c => !palette.includes(c)) && <div className="ink-colors ink-recent" aria-label={t('Recientes')}>
          {recent.filter(c => !palette.includes(c)).slice(0, 6).map(c => swatch(c, c))}
        </div>}
        {custom !== undefined ? <>
          <div className="ink-custom">
            <input aria-label={t('Color personalizado')} type="color" value={valid ? custom : last} onChange={e => setCustom(e.target.value.toUpperCase())}/>
            <input aria-label="HEX" className="input" value={custom} aria-invalid={!valid} maxLength={7} onChange={e => setCustom(e.target.value.toUpperCase())}/>
            <button type="button" disabled={!valid || busy} aria-label={t('Aplicar color')} onClick={() => void apply(custom)}><Check size={17}/></button>
          </div>
          <span className="amate-ink" style={inkStyle([valid ? custom : last], 'preview') as CSSProperties}>{t('Vista previa de subrayado')}</span>
        </> : <button className="ink-row" type="button" onClick={() => setCustom(last)}><Pipette size={15}/>
          <i style={{ backgroundColor: last }}/>{t('Color personalizado…')}</button>}
        {saved.current?.own.map(({ item }) => <button key={item.highlightId} type="button" className="ink-row ink-remove" disabled={busy}
          onClick={() => void apply(undefined, item.highlightId)}><Eraser size={15}/><i style={{ backgroundColor: item.color }}/>{t('Quitar mi subrayado')}</button>)}
        {error && <p className="form-error" role="status">{error}</p>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
