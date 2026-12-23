'use client';

import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { Bell, ListTodo } from 'lucide-react';
import { dateLabel } from '@/components/workspace/types';
import { reminderDate } from '@/lib/reminder-expression';
import { useT } from '@/i18n/client';
import { TaskContext } from '../tasks/task-context';
import { Participant, useMentionTargets } from '../tasks/mention-targets';
import { TASK_TITLE_LIMIT, type DocumentTask, type TaskAssignee } from '@/lib/task-types';
import { blockTaskAnchor } from './task-markers';

function triggerAt(editor: Editor) {
  if (editor.isDestroyed || !editor.isEditable || !editor.isFocused) return null;
  const { $from, empty } = editor.state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code || $from.marks().some(mark => mark.type.name === 'code' || mark.type.name === 'link')) return null;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 82), $from.parentOffset, '\n', '\n');
  const match = /(?:^|\s)@((?:(?:recordar|recordatorio|remind|reminder)\s+[^@\n]{0,60})|[^@\s]{0,80})$/iu.exec(before);
  if (!match) return null;
  return { from: $from.pos - match[1].length - 1, to: $from.pos, query: match[1] };
}
type Trigger = NonNullable<ReturnType<typeof triggerAt>> & { left: number; top: number; blockId: string | null };
type Choice = { type: 'task' } | { type: 'reminder'; remindAt?: string; task?: DocumentTask } | { type: 'person'; person: TaskAssignee };

export function InlineTaskMenu({ editor, documentId }: { editor: Editor; documentId: string }) {
  const context = useContext(TaskContext);
  const t = useT(), id = useId();
  const [trigger, setTrigger] = useState<Trigger | null>(null), [index, setIndex] = useState(0);
  const dismissed = useRef<number | null>(null);
  const detect = useCallback(() => {
    const range = triggerAt(editor);
    if (!range || !context) { dismissed.current = null; setTrigger(null); return; }
    if (range.from === dismissed.current) return;
    const rect = editor.view.coordsAtPos(range.to);
    const height = Math.min(230, window.innerHeight * .35);
    const below = rect.bottom + 4;
    const top = Math.max(5, Math.min(below + height <= window.innerHeight ? below : rect.top - height, window.innerHeight - height - 5));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 308));
    const blockId = blockTaskAnchor(editor, editor.state.selection.$from.before(1))?.blockId ?? null;
    setTrigger(current => current?.from === range.from && current.to === range.to && current.query === range.query && current.top === top && current.left === left && current.blockId === blockId
      ? current : { ...range, top, left, blockId });
  }, [context, editor]);
  useEffect(() => {
    const blur = () => setTrigger(null);
    editor.on('transaction', detect); editor.on('blur', blur);
    window.addEventListener('resize', detect); window.addEventListener('scroll', detect, true);
    return () => { editor.off('transaction', detect); editor.off('blur', blur); window.removeEventListener('resize', detect); window.removeEventListener('scroll', detect, true); };
  }, [editor, detect]);
  const expression = /^(?:recordar|recordatorio|remind|reminder)\s+(.*)$/iu.exec(trigger?.query ?? '');
  const date = expression && reminderDate(expression[1]);
  const search = useMentionTargets(documentId, expression ? null : trigger?.query ?? null);
  const query = trigger?.query.toLowerCase() ?? '';
  const choices: Choice[] = [];
  if (['tarea', 'task'].some(word => word.startsWith(query))) choices.push({ type: 'task' });
  if (expression || ['recordar', 'recordatorio', 'remind', 'reminder'].some(word => word.startsWith(query))) {
    const remindAt = date?.toISOString();
    if (query && trigger?.blockId && context) {
      for (const task of context.tasks) {
        if (task.blockId === trigger.blockId && task.canManage && task.status !== 'done') choices.push({ type: 'reminder', task, remindAt });
      }
    }
    choices.push({ type: 'reminder', remindAt });
  }
  choices.push(...search.items.map(person => ({ type: 'person' as const, person })));
  const selected = Math.min(index, choices.length - 1);
  function choose(choice: Choice) {
    const range = triggerAt(editor);
    if (!context || !range || !trigger || range.from !== trigger.from || range.to !== trigger.to || range.query !== trigger.query) return;
    const pos = editor.state.selection.$from.before(1);
    const anchor = blockTaskAnchor(editor, pos);
    if (!anchor || (choice.type === 'reminder' && choice.task && choice.task.blockId !== anchor.blockId)) return;
    const line = editor.state.selection.$from.parent;
    const offset = editor.state.selection.$from.parentOffset;
    const title = (line.textBetween(0, offset - (range.to - range.from)) + line.textBetween(offset, line.content.size)).trim();
    // The typed mention stays readable in the shared Markdown. Scheduling is confirmed in the dialog.
    const text = choice.type === 'person' ? '@' + choice.person.name + ' ' : '';
    const span = { from: range.from, to: range.to };
    if (text) editor.commands.insertContentAt(span, { type: 'text', text });
    else editor.commands.deleteRange(span);
    dismissed.current = range.from; setTrigger(null);
    if (choice.type === 'reminder' && choice.task) {
      context.open(choice.task.id, { remindAt: choice.remindAt });
      return;
    }
    context.create({ ...anchor, title: title.slice(0, TASK_TITLE_LIMIT), reminder: choice.type === 'reminder', remindAt: choice.type === 'reminder' ? choice.remindAt : undefined, person: choice.type === 'person' ? choice.person : undefined });
  }
  useEffect(() => {
    if (!trigger) return;
    const dom = editor.view.dom;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') { dismissed.current = trigger.from; setTrigger(null); }
      else if (choices.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) setIndex((selected + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length);
      else if (choices.length && event.key === 'Enter' && !event.shiftKey) choose(choices[selected]);
      else return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    dom.addEventListener('keydown', keydown, true);
    return () => dom.removeEventListener('keydown', keydown, true);
  });
  useEffect(() => { setIndex(0); }, [query]);
  const activeOption = trigger && selected >= 0 ? id + '-option-' + selected : null;
  useEffect(() => {
    if (!activeOption) return;
    const dom = editor.view.dom;
    dom.setAttribute('aria-controls', id); dom.setAttribute('aria-activedescendant', activeOption);
    return () => { dom.removeAttribute('aria-controls'); dom.removeAttribute('aria-activedescendant'); };
  }, [activeOption, editor, id]);
  if (!trigger || !choices.length) return null;
  return createPortal(<div id={id} role="listbox" aria-label={t('Asignar tarea o crear recordatorio')} className="comment-mention-menu task-inline-menu"
    style={{ top: trigger.top, left: trigger.left }}>
    {choices.map((choice, i) => <button type="button" id={id + '-option-' + i} role="option" tabIndex={-1} aria-selected={selected === i}
      key={choice.type === 'person' ? choice.person.key : choice.type === 'reminder' && choice.task ? choice.task.id : choice.type}
      onMouseDown={event => event.preventDefault()} onClick={() => choose(choice)}>
      {choice.type === 'person' ? <Participant person={choice.person} />
        : choice.type === 'task' ? <><ListTodo size={15} />{t('Nueva tarea')}</> : <><Bell size={15} /><span>
          {choice.task ? t('Recordar «{{title}}»', { title: choice.task.title }) : t('Nuevo recordatorio')}
          {choice.remindAt && <small>{t('Aviso el {{date}}', { date: dateLabel(choice.remindAt) })}</small>}</span></>}
    </button>)}</div>, document.body);
}
