'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import type { LucideIcon } from 'lucide-react';
import type { DatabaseLayout } from '@amate/editor';
import { useT } from '@/i18n/client';
import { blockTypes, blockContent, portableBlock } from './block-commands';
import { databaseCommands, LayoutThumbnail } from './databases/layouts';
import { changeBlock } from './block-history';
import './databases/database.css';

function slashAt(editor: Editor) {
  if (editor.isDestroyed || !editor.isEditable || !editor.isFocused) return null;
  const { $from, empty } = editor.state.selection;
  if (!empty || $from.depth !== 1 || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== $from.parent.content.size) return null;
  const text = $from.parent.textContent;
  if (!/^\/[^/\n]{0,64}$/.test(text) || $from.parent.childCount !== 1 || $from.parent.firstChild?.marks.length) return null;
  return { from: $from.before(1), to: $from.after(1), query: text.slice(1) };
}
type BlockOption = { type: string; label: string; icon: LucideIcon; preview?: DatabaseLayout; description?: string; keywords?: string };
const catalog: BlockOption[] = [...databaseCommands, ...blockTypes];
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export function SlashMenu({ editor, portable, openImage }: { editor: Editor; portable: boolean; openImage: (position: number) => void }) {
  const t = useT(), id = useId();
  const [anchor, setAnchor] = useState<(NonNullable<ReturnType<typeof slashAt>> & { left: number; top: number; height: number }) | null>(null);
  const [active, setActive] = useState(0);
  const dismissed = useRef<number | null>(null);
  useEffect(() => {
    const detect = () => {
      const range = slashAt(editor);
      if (!range) { dismissed.current = null; setAnchor(null); return; }
      if (dismissed.current === range.from) return;
      const rect = editor.view.coordsAtPos(editor.state.selection.from);
      const below = window.innerHeight - rect.bottom - 12, above = rect.top - 12;
      const height = Math.min(350, Math.max(below, above));
      const top = below >= height ? rect.bottom + 5 : rect.top - height - 5;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - (window.innerWidth >= 580 ? 425 : 255)));
      setAnchor({ ...range, top: Math.max(4, top), left, height });
    };
    const close = () => setAnchor(null);
    editor.on('transaction', detect); editor.on('blur', close);
    window.addEventListener('resize', detect); window.addEventListener('scroll', detect, true);
    return () => {
      editor.off('transaction', detect); editor.off('blur', close);
      window.removeEventListener('resize', detect); window.removeEventListener('scroll', detect, true);
    };
  }, [editor]);
  const query = fold(anchor?.query ?? '');
  const options = catalog.filter(item => {
    if (portable && !portableBlock(item.type)) return false;
    const keywords = item.keywords ? 'base de datos bases de datos database ' + item.keywords : '';
    return query.split(/\s+/).every(word => fold([item.label, t(item.label), item.type, keywords].join(' ')).includes(word));
  });
  const selected = Math.max(0, Math.min(active, options.length - 1));
  const current = options[selected];
  function choose(type: string) {
    const range = slashAt(editor);
    if (!range || range.from !== anchor?.from || range.query !== anchor.query) return;
    setAnchor(null);
    if (type === 'image') {
      editor.commands.deleteRange({ from: range.from + 1, to: range.to - 1 });
      openImage(range.from);
    } else {
      changeBlock(editor, () => editor.chain().focus().insertContentAt({ from: range.from, to: range.to }, blockContent(type, t)).run());
    }
  }
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (!anchor) return;
    const dom = editor.view.dom;
    dom.setAttribute('aria-controls', id);
    if (current) dom.setAttribute('aria-activedescendant', id + '-' + current.type);
    const keyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key === 'Escape') { dismissed.current = anchor.from; setAnchor(null); }
      else if (current && event.key === 'Enter') choose(current.type);
      else if (current && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        const index = (selected + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        setActive(index);
        document.getElementById(id + '-' + options[index].type)?.scrollIntoView({ block: 'nearest' });
      } else return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    dom.addEventListener('keydown', keyDown, true);
    return () => { dom.removeAttribute('aria-controls'); dom.removeAttribute('aria-activedescendant'); dom.removeEventListener('keydown', keyDown, true); };
  });
  if (!anchor) return null;
  return createPortal(<div className="slash-popover" style={{ left: anchor.left, top: anchor.top }} onMouseDown={event => event.preventDefault()}>
    <div id={id} className="slash-list block-menu" role="listbox" aria-label={t('Insertar bloque')} style={{ maxHeight: anchor.height }}>
      {options.map((item, index) => <div role="presentation" key={item.type}>
        {(index === 0 || Boolean(options[index - 1].preview) !== Boolean(item.preview)) && <div className="block-menu-label">{t(item.preview ? 'Bases de datos' : 'Bloques')}</div>}
        <button type="button" tabIndex={-1} id={id + '-' + item.type} role="option" aria-selected={index === selected} className="block-menu-item"
          onPointerMove={() => setActive(index)} onClick={() => choose(item.type)}><item.icon size={16} />{t(item.label)}{item.preview && <LayoutThumbnail layout={item.preview} />}</button>
      </div>)}
      {!options.length && <div className="block-menu-label">{t('Sin bloques coincidentes')}</div>}
    </div>
    {current?.preview && current.description && <div className="slash-preview"><LayoutThumbnail layout={current.preview} /><span>{t(current.description)}</span></div>}
  </div>, document.body);
}
