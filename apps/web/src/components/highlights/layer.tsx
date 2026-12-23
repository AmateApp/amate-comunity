'use client';

import { Dialog } from '../ui/dialog';
import type { Editor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type * as Y from 'yjs';
import { useT } from '@/i18n/client';
import { inkKey, marksAt, resolveInk } from './ink';
import type { HighlightItem } from './filter';
import { useHighlights } from './provider';

export function InkLayer({ editor, doc }: { editor: Editor; doc: Y.Doc }) {
  const context = useHighlights();
  const items = context?.visible;
  const t = useT();
  const [inspection, setInspection] = useState<HighlightItem[]>();
  const [card, setCard] = useState<{ x: number; y: number; above: boolean; marks: HighlightItem[] }>();
  const dismiss = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (editor.isDestroyed) return;
    const dom = editor.view.dom;
    editor.view.dispatch(editor.state.tr.setMeta(inkKey, resolveInk(doc, items ?? [])).setMeta('addToHistory', false));
    const clear = () => { window.clearTimeout(dismiss.current); setCard(undefined); };
    const leaveText = () => {
      // Give the pointer time to travel from the line to the inspection button.
      window.clearTimeout(dismiss.current);
      dismiss.current = window.setTimeout(clear, 220);
    };
    setInspection(undefined);
    clear();
    if (!items?.length) return;
    const show = (marks: HighlightItem[], x: number, y: number) => {
      if (!marks.length) return clear();
      window.clearTimeout(dismiss.current);
      const above = y + (marks.length > 3 ? 156 : 24 + marks.length * 27) > window.innerHeight;
      setCard({ x: Math.max(8, Math.min(window.innerWidth - 260, x)), y: above ? y - 32 : y + 8, above, marks });
    };
    const inspect = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ink]') : null;
      if (!target) return event.type === 'pointerover' ? leaveText() : clear();
      const ids = target.dataset.ink?.split(' ');
      const pointer = event as PointerEvent;
      show(items.filter(item => ids?.includes(item.highlightId)), pointer.clientX, pointer.clientY + 10);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
      else if (event.key === 'F2' && marksAt(editor.state).length > 3) setInspection(marksAt(editor.state));
      else if (event.key.startsWith('Arrow') || event.key === 'F2') {
        const { left, bottom } = editor.view.coordsAtPos(editor.state.selection.head);
        show(marksAt(editor.state), left, bottom);
      }
    };
    const leave = (event: FocusEvent | MouseEvent) => {
      if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.ink-info')) return;
      if (event.type === 'mouseleave') leaveText(); else clear();
    };
    dom.addEventListener('pointerover', inspect);
    dom.addEventListener('click', inspect);
    dom.addEventListener('keyup', keys);
    dom.addEventListener('mouseleave', leave);
    dom.addEventListener('blur', leave);
    editor.on('update', clear);
    window.addEventListener('scroll', clear, true);
    return () => {
      window.clearTimeout(dismiss.current);
      dom.removeEventListener('pointerover', inspect);
      dom.removeEventListener('click', inspect);
      dom.removeEventListener('keyup', keys);
      dom.removeEventListener('mouseleave', leave);
      dom.removeEventListener('blur', leave);
      editor.off('update', clear);
      window.removeEventListener('scroll', clear, true);
    };
  }, [doc, editor, items]);
  if (inspection) return <Dialog open title={t('Autores del subrayado')} onOpenChange={() => { setInspection(undefined); setCard(undefined); }}>
    <div className="ink-inspection">{inspection.map(({ author, color, highlightId, segments }) =>
      <div key={highlightId}><strong><i style={{ backgroundColor: color }}/>{author.name}{author.kind === 'agent' && ' · ' + t('Agente')}</strong>
        <p>{segments.map(s => s.text).join(' ')}</p></div>)}</div>
  </Dialog>;
  return card && createPortal(<div className="ink-popover ink-info" role="status" style={{ top: card.y, left: card.x, transform: card.above ? 'translateY(-100%)' : undefined }}
    onPointerEnter={() => window.clearTimeout(dismiss.current)} onPointerLeave={() => setCard(undefined)}>
    {card.marks.length > 3 && <button type="button" onClick={() => setInspection(card.marks)}>
      {t('Revisar coincidencias')} · {card.marks.length}</button>}
    {card.marks.slice(0, 3).map(({ author, color, highlightId }) => <div key={highlightId}><i style={{ background: color }}/>{author.name}
      {author.kind === 'agent' && <small>{t('Agente')}</small>}</div>)}
  </div>, document.body);
}
