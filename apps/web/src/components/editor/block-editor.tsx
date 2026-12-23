"use client";


import { useT } from "@/i18n/client";
import { Kbd } from "@/components/ui/kbd";
import { useIsMac } from "@/components/workspace/shortcut-kbd";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type DragEvent } from 'react';
import { EditorContent, type Editor } from '@tiptap/react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { DOMSerializer, Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import { adjacentBlockPosition, moveBlock } from '@amate/editor';
import { TemporalForm, type TemporalDraft } from '../temporal/confirm';
import { CalendarCheck2, Plus, GripVertical, ListChecks, ArrowUp, ArrowDown, Trash2 } from 'lucide-react';
import { useImageUpload } from './image-upload';
import { changeBlock } from './block-history';
import { BlockEditors } from './block-editors';
import { TaskContext } from '../tasks/task-context';
import { dateLabel } from '../workspace/types';
import { taskStatusLabels } from '@/lib/task-types';
import { blockTaskAnchor, setTaskMarkers } from './task-markers';
import { InlineTaskMenu } from './inline-task-menu';
import { blockContent, blockTypes, packageImage, portableBlock } from './block-commands';
import { isSingleBlockFile, isSkillProperties, skillBodyStart } from './skill-guard';
import { databaseCommands } from './databases/layouts';
import { SlashMenu } from './slash-menu';
import { useBlockSwipe } from './block-swipe';

type ActiveBlock = { pos: number; top: number };
type DraggedBlock = { pos: number; node: ProseMirrorNode; invalid: boolean };
function canConfirmParagraph(node: ProseMirrorNode | null) {
  return node?.type.name === 'paragraph' && !!node.textContent.trim() &&
    node.content.content.every(child => child.isText || child.type.name === 'hardBreak');
}
export function BlockEditor({ editor, documentId, portable, canEdit, canInspect, toolbar }: {
  editor: Editor; documentId: string; portable: boolean; canEdit: boolean; canInspect: boolean; toolbar: (openImage: () => void) => ReactNode;
}) {
  const t = useT();
  const taskContext = useContext(TaskContext);
  useEffect(() => {
    if (!taskContext) return;
    setTaskMarkers(editor, taskContext.tasks.flatMap(task => task.blockId ? [{
      id: task.id, revision: task.revision, blockId: task.blockId,
      label: [t(taskStatusLabels[task.status]), task.title, ...task.assignees.map(person => '@' + person.name),
        task.remindAt && task.status !== 'done' && t('Aviso el {{date}}', { date: dateLabel(task.remindAt) })].filter(Boolean).join(' · '),
      open: () => taskContext.open(task.id),
    }] : []));
  }, [taskContext, editor, t]);
  const mac = useIsMac();
  const surface = useRef<HTMLDivElement>(null);
  const activePosition = useRef<number | null>(null);
  const dragged = useRef<DraggedBlock | null>(null);
  const nextFocus = useRef<'editor' | 'dialog'>('editor');
  const [active, setActive] = useState<ActiveBlock | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const menuOpen = addOpen || optionsOpen;
  const [dropLine, setDropLine] = useState<number | null>(null);
  const [temporal, setTemporal] = useState<TemporalDraft>();
  const [notice, setNotice] = useState('');
  const [confirmed, setConfirmed] = useState<string>();
  useEffect(() => {
    if (!confirmed) return;
    const timeout = window.setTimeout(() => setConfirmed(undefined), 3500);
    return () => window.clearTimeout(timeout);
  }, [confirmed]);
  const images = useImageUpload(editor, documentId);
  const openUpload = images.openImage;
  // Uploads live at an Amate address. A portable file refers to images in its own folder.
  const openImage = useCallback((position?: number) => {
    if (!portable) { openUpload(position); return; }
    const { $from } = editor.state.selection;
    const at = position ?? ($from.depth ? $from.after(1) : editor.state.doc.content.size);
    const existing = editor.state.doc.nodeAt(at);
    const to = existing?.type.name === 'paragraph' && !existing.content.size ? at + existing.nodeSize : at;
    changeBlock(editor, () => editor.commands.insertContentAt({ from: at, to }, packageImage()));
  }, [portable, openUpload, editor]);
  const toolbarContent = useMemo(() => toolbar(() => openImage()), [toolbar, openImage]);
  const content = useMemo(() => <EditorContent editor={editor} />, [editor]);

  const measure = useCallback((pos: number | null) => {
    activePosition.current = pos;
    const element = pos !== null && !editor.isDestroyed ? editor.view.nodeDOM(pos) : null;
    if (!(element instanceof HTMLElement) || !surface.current) { setActive(null); return; }
    const top = element.getBoundingClientRect().top - surface.current.getBoundingClientRect().top;
    setActive(previous => previous?.pos === pos && previous.top === top ? previous : { pos: pos!, top });
  }, [editor]);

  const removeBlock = useCallback((pos: number, focus = false) => {
    if (!canEdit || editor.isDestroyed || !editor.isEditable) return false;
    const node = editor.state.doc.nodeAt(pos);
    if (!node || isSkillProperties(node) || isSingleBlockFile(editor.state.doc)) return false;
    const command = editor.chain();
    if (focus) command.focus();
    const removed = changeBlock(editor, () => command.deleteRange({ from: pos, to: pos + node.nodeSize }).run());
    measure(null);
    if (removed) setNotice(t('Bloque eliminado.'));
    return removed;
  }, [canEdit, editor, measure, t]);
  const { panelRef, preview } = useBlockSwipe(editor, surface, canEdit && !menuOpen, removeBlock);

  useEffect(() => {
    let frame = 0;
    const update = ({ transaction }: { transaction: Transaction }) => {
      if (activePosition.current !== null) activePosition.current = transaction.mapping.map(activePosition.current, 1);
      if (dragged.current && transaction.docChanged) {
        const mapped = transaction.mapping.mapResult(dragged.current.pos, 1);
        const node = transaction.doc.nodeAt(mapped.pos);
        dragged.current.invalid ||= mapped.deleted || !node?.eq(dragged.current.node);
        dragged.current.pos = mapped.pos;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => measure(activePosition.current));
    };
    const resize = () => measure(activePosition.current);
    editor.on('transaction', update);
    const observer = new ResizeObserver(resize);
    if (surface.current) observer.observe(surface.current);
    return () => { editor.off('transaction', update); observer.disconnect(); cancelAnimationFrame(frame); };
  }, [editor, measure]);

  function currentPosition() {
    const { $from } = editor.state.selection;
    return $from.depth ? $from.before(1) : Math.min($from.pos, editor.state.doc.content.size - (editor.state.doc.lastChild?.nodeSize ?? 0));
  }
  function hoverAt(x: number, y: number) {
    if (!canEdit || menuOpen || dragged.current) return;
    const bounds = editor.view.dom.getBoundingClientRect();
    const found = editor.view.posAtCoords({ left: Math.max(bounds.left + 2, x), top: y });
    if (!found) return;
    const resolved = editor.state.doc.resolve(found.pos);
    measure(resolved.depth ? resolved.before(1) : found.pos);
  }
  function insert(type: string) {
    const pos = activePosition.current ?? currentPosition();
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    const destination = pos + node.nodeSize;
    if (type === 'image') { if (!portable) nextFocus.current = 'dialog'; openImage(destination); return; }
    changeBlock(editor, () => editor.chain().insertContentAt(destination, blockContent(type, t)).command(({ tr }) => {
      tr.setSelection(TextSelection.near(tr.doc.resolve(destination + 1)));
      return true;
    }).run());
    measure(destination);
  }
  function focusAfterMenu(event: Event) {
    event.preventDefault();
    if (nextFocus.current === 'editor') editor.view.focus();
    nextFocus.current = 'editor';
  }
  function move(direction: -1 | 1) {
    const from = activePosition.current ?? currentPosition();
    const destination = adjacentBlockPosition(editor.state.doc, from, direction);
    if (destination !== null && from >= skillBodyStart(editor.state.doc) && destination >= skillBodyStart(editor.state.doc) && changeBlock(editor, () => moveBlock(from, destination)(editor.state, editor.view.dispatch))) {
      editor.view.focus(); measure(editor.state.selection.from);
      setNotice(direction === -1 ? t("Bloque movido hacia arriba.") : t("Bloque movido hacia abajo."));
    }
  }
  function startDrag(event: DragEvent<HTMLButtonElement>) {
    const pos = activePosition.current;
    const node = pos !== null ? editor.state.doc.nodeAt(pos) : null;
    if (pos === null || !node || !editor.isEditable) { event.preventDefault(); return; }
    editor.commands.setNodeSelection(pos);
    setOptionsOpen(false);
    const slice = new Slice(Fragment.from(node), 0, 0);
    editor.view.dragging = { slice, move: true };
    dragged.current = { pos, node, invalid: false };
    event.dataTransfer.clearData();
    event.dataTransfer.setData('application/x-amate-block', 'move');
    event.dataTransfer.setData('text/plain', node.textContent);
    const container = document.createElement('div');
    container.append(DOMSerializer.fromSchema(editor.schema).serializeFragment(slice.content));
    event.dataTransfer.setData('text/html', container.innerHTML);
    event.dataTransfer.effectAllowed = 'move';
    const element = editor.view.nodeDOM(pos);
    if (element instanceof HTMLElement) event.dataTransfer.setDragImage(element, 0, 0);
  }
  function dropTarget(clientY: number) {
    let target = editor.state.doc.content.size;
    let line = 0;
    let found = false;
    const bodyStart = skillBodyStart(editor.state.doc);
    editor.state.doc.forEach((node, pos) => {
      if (found || pos < bodyStart) return;
      const element = editor.view.nodeDOM(pos);
      if (!(element instanceof HTMLElement)) return;
      const bounds = element.getBoundingClientRect();
      if (clientY < bounds.top + bounds.height / 2) { target = pos; line = bounds.top - 3; found = true; }
      else { target = pos + node.nodeSize; line = bounds.bottom + 3; }
    });
    return { pos: target, top: line - (surface.current?.getBoundingClientRect().top ?? 0) };
  }
  function finishDrag() { dragged.current = null; editor.view.dragging = null; setDropLine(null); }
  function drop(event: DragEvent<HTMLDivElement>) {
    if (!canEdit) return;
    const source = dragged.current;
    const files = Array.from(event.dataTransfer.files);
    if (!source && !files.some(file => file.type.startsWith('image/'))) return;
    event.preventDefault(); event.stopPropagation();
    if (!source && portable) { setDropLine(null); setNotice(t('Añade la imagen como archivo de la carpeta y enlázala por su ruta.')); return; }
    const target = dropTarget(event.clientY);
    if (source) {
      if (source.invalid) setNotice(t("El bloque cambió durante el arrastre. Vuelve a intentarlo."));
      else if (changeBlock(editor, () => moveBlock(source.pos, target.pos)(editor.state, editor.view.dispatch))) {
        setNotice(t("Bloque movido.")); measure(editor.state.selection.from);
      }
      finishDrag();
    } else if (files[0]) { setDropLine(null); void images.upload(files[0], target.pos); }
  }

  return <>
    {canEdit && toolbarContent}
    {canEdit && images.ui}
    <div ref={surface} className={`editor-surface ${dragged.current ? 'is-dragging-block' : ''}`}
      onPointerUp={event => {
        if (event.pointerType === 'touch' && editor.view.dom.contains(event.target as Node)) {
          const { clientX, clientY } = event;
          requestAnimationFrame(() => { if (!editor.isDestroyed) hoverAt(clientX, clientY); });
        }
      }}
      onMouseMove={event => { if (!(event.target as HTMLElement).closest('.block-controls')) hoverAt(event.clientX, event.clientY); }}
      onMouseLeave={() => { if (!menuOpen && !dragged.current) measure(null); }}
      onFocus={event => { if (event.target === editor.view.dom) requestAnimationFrame(() => { if (!editor.isDestroyed) measure(currentPosition()); }); }}
      onKeyUp={() => { if (canEdit && !menuOpen) measure(currentPosition()); }}
      onKeyDownCapture={event => { if (canEdit && event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey && (event.target as HTMLElement).closest('.block-drag-handle, .block-menu') && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); move(event.key === 'ArrowUp' ? -1 : 1); setOptionsOpen(false); } }}
      onPasteCapture={event => { if (canEdit) { const file = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/')); if (file) { event.preventDefault(); event.stopPropagation(); if (portable) setNotice(t('Añade la imagen como archivo de la carpeta y enlázala por su ruta.')); else void images.upload(file); } } }}
      onDragOverCapture={event => { if (canEdit && (dragged.current || event.dataTransfer.types.includes('Files'))) { event.preventDefault(); event.dataTransfer.dropEffect = dragged.current ? 'move' : 'copy'; setDropLine(dropTarget(event.clientY).top); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropLine(null); }}
      onDropCapture={drop} onDragEnd={finishDrag}>
      {canEdit && active && !isSingleBlockFile(editor.state.doc) && <div className="block-controls" style={{ top: active.top }}>
        <Menu.Root open={addOpen} onOpenChange={setAddOpen}><Menu.Trigger asChild><button type="button" className="block-control" aria-label={t("Añadir bloque")} title={t("Añadir bloque debajo")}><Plus size={16} /></button></Menu.Trigger><Menu.Portal><Menu.Content className="block-menu" side="bottom" align="start" sideOffset={6} onCloseAutoFocus={focusAfterMenu}><Menu.Label className="block-menu-label">{t("AÑADIR BLOQUE")}</Menu.Label>{blockTypes.filter(({ type }) => !portable || portableBlock(type)).map(({ type, label, icon: Icon }) => <Menu.Item key={type} className="block-menu-item" onSelect={() => insert(type)}><Icon size={16} /><span>{t(label)}</span></Menu.Item>)}{!portable && <><Menu.Separator className="block-menu-separator" /><Menu.Label className="block-menu-label">{t('Bases de datos')}</Menu.Label>{databaseCommands.map(({ type, label, icon: Icon }) => <Menu.Item key={type} className="block-menu-item" onSelect={() => insert(type)}><Icon size={16} /><span>{t(label)}</span></Menu.Item>)}</>}</Menu.Content></Menu.Portal></Menu.Root>
        {active.pos >= skillBodyStart(editor.state.doc) && <Menu.Root open={optionsOpen} onOpenChange={setOptionsOpen} modal={false}><Menu.Trigger className="block-options-anchor" tabIndex={-1} aria-hidden="true" /><button type="button" className="block-control block-drag-handle" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" draggable onDragStart={startDrag} onClick={() => setOptionsOpen(true)} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOptionsOpen(true); } }} aria-haspopup="menu" aria-expanded={optionsOpen} aria-label={t("Mover o editar bloque")} title={t("Arrastra para mover · clic para más opciones")}><GripVertical size={17} /></button><Menu.Portal><Menu.Content className="block-menu" side="bottom" align="start" sideOffset={6} onCloseAutoFocus={focusAfterMenu}><Menu.Label className="block-menu-label">{t("OPCIONES DEL BLOQUE")}</Menu.Label><Menu.Item className="block-menu-item" disabled={active.pos <= skillBodyStart(editor.state.doc)} onSelect={() => move(-1)}><ArrowUp size={16} />{t("Mover arriba")} <Kbd aria-hidden="true">{mac ? "⌥↑" : "Alt+↑"}</Kbd></Menu.Item><Menu.Item className="block-menu-item" disabled={adjacentBlockPosition(editor.state.doc, active.pos, 1) === null} onSelect={() => move(1)}><ArrowDown size={16} />{t("Mover abajo")} <Kbd aria-hidden="true">{mac ? "⌥↓" : "Alt+↓"}</Kbd></Menu.Item>{taskContext && <Menu.Item className="block-menu-item" onSelect={() => {
          const anchor = blockTaskAnchor(editor, activePosition.current ?? currentPosition());
          if (anchor) { nextFocus.current = 'dialog'; taskContext.create(anchor); }
        }}><ListChecks size={16} />{t('Asignar tarea')}</Menu.Item>}
        {taskContext && !portable && canConfirmParagraph(editor.state.doc.nodeAt(active.pos)) &&
          <Menu.Item className="block-menu-item" onSelect={() => {
            const pos = activePosition.current ?? currentPosition();
            const node = editor.state.doc.nodeAt(pos);
            const anchor = blockTaskAnchor(editor, pos);
            if (!anchor?.blockId || !node || !canConfirmParagraph(node)) return;
            nextFocus.current = 'dialog';
            setTemporal({ kind: 'set', anchor: { blockId: anchor.blockId, text: node.textBetween(0, node.content.size, '', '\n') } });
          }}><CalendarCheck2 size={16}/>{t('Registrar vigencia')}</Menu.Item>}
        <Menu.Separator className="block-menu-separator" /><Menu.Item className="block-menu-item block-menu-danger" onSelect={() => { const pos = activePosition.current; if (pos !== null) removeBlock(pos, true); }}><Trash2 size={16} />{t("Eliminar bloque")}</Menu.Item></Menu.Content></Menu.Portal></Menu.Root>}
      </div>}
      {dropLine !== null && <div className="block-drop-line" style={{ top: dropLine }} />}
      {content}
      {canEdit && <div ref={panelRef} className="block-swipe-delete" hidden={!preview} aria-hidden="true">
        <span><Trash2 size={18} />{t(preview === 'armed' ? 'Suelta para eliminar' : 'Eliminar')}</span>
      </div>}
    </div>
    {canEdit && <SlashMenu editor={editor} portable={portable} openImage={openImage} />}
    {canEdit && taskContext && <InlineTaskMenu editor={editor} documentId={documentId} />}
    {canEdit && temporal && <TemporalForm documentId={documentId} draft={temporal}
      close={() => { setTemporal(undefined); editor.commands.focus(); }}
      saved={id => { setTemporal(undefined); setConfirmed(id); editor.commands.focus(); }}/>}
    {confirmed && <div role="status" className="toast"><CalendarCheck2 size={16}/>{t('Vigencia registrada.')}</div>}
    {canInspect && <BlockEditors editor={editor} documentId={documentId} />}
    {canEdit && <p className="block-editor-hint">{t("Usa / o + para añadir un bloque. Arrastra")} <GripVertical size={12} aria-label="el asa" /> {t("para moverlo.")}</p>}
    <span className="sr-only" role="status" aria-live="polite">{notice}</span>
  </>;
}
