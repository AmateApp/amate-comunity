'use client';

import { useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Bell, CornerDownLeft, Plus } from 'lucide-react';
import { useT } from '@/i18n/client';
import { DateTimePicker, dateValue, localDate } from '@/components/ui/date-time-picker';
import { dateLabel, request } from '@/components/workspace/types';
import { findTaskReminder, reminderDate, rescheduledTitle } from '@/lib/reminder-expression';
import { TASK_TITLE_LIMIT, type DocumentTask, type TaskAssignee } from '@/lib/task-types';
import { AssigneeChips, useTaskTitleMention } from './mention-targets';

type Draft = { title: string; remindAt: string | null; match: ReturnType<typeof findTaskReminder> };
const emptyDraft: Draft = { title: '', remindAt: null, match: null };

export function TaskQuickAdd({ documentId, inputRef, onCreate }: {
  documentId: string; inputRef: RefObject<HTMLInputElement | null>; onCreate: (task: DocumentTask) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(emptyDraft), [error, setError] = useState('');
  const [people, setPeople] = useState<TaskAssignee[]>([]);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false), attempt = useRef<{ payload: string; id: string } | null>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const { title, match, remindAt } = draft;
  const mention = useTaskTitleMention({ documentId, inputRef, people, changePeople: setPeople, changeTitle, disabled: busy });
  const reminderLabel = remindAt ? t('Aviso el {{date}}', { date: dateLabel(remindAt) }) : '';
  useLayoutEffect(() => {
    if (mirror.current && inputRef.current) mirror.current.scrollLeft = inputRef.current.scrollLeft;
  }, [inputRef, title]);

  function changeTitle(title: string) {
    const match = findTaskReminder(title);
    const remindAt = match?.text === draft.match?.text
      ? draft.remindAt : match && reminderDate(match.expression)?.toISOString();
    setDraft({ title, match, remindAt: remindAt ?? null });
    setError('');
  }

  function changeTime(value: string) {
    const instant = dateValue(value, remindAt, t('Elige una fecha y hora válidas para tu zona horaria.'));
    const newTitle = instant && instant !== remindAt ? rescheduledTitle(title, value) : title;
    setDraft({ title: newTitle, match: findTaskReminder(newTitle), remindAt: instant });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const form = event.currentTarget;
    const trimmed = title.trim();
    if (!trimmed || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    mention.dismiss();
    try {
      const data = { title: trimmed, remindAt, ...(people.length > 0 && { assigneeKeys: people.map(person => person.key).sort() }) };
      const payload = JSON.stringify(data);
      // A retry of the same title, reminder and assignment keeps the original ID.
      if (attempt.current?.payload !== payload) attempt.current = { payload, id: crypto.randomUUID() };
      const task = await request<DocumentTask>('/api/documents/' + documentId + '/tasks', {
        method: 'POST', body: JSON.stringify({ ...data, id: attempt.current.id }),
      });
      attempt.current = null;
      setDraft(emptyDraft);
      setPeople([]);
      onCreate(task);
      if (form.contains(document.activeElement)) inputRef.current?.focus({ preventScroll: true });
    } catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }

  return <form className="task-quick-add" onSubmit={submit}>
    <div className="task-entry">
      <Plus size={16} aria-hidden="true" />
      <div className="task-entry-field">
        <input {...mention.inputProps} ref={inputRef} aria-label={t('Nueva tarea')} placeholder={t('Escribe una tarea… @ para asignar')} value={title}
          readOnly={busy} maxLength={TASK_TITLE_LIMIT} enterKeyHint="done" autoComplete="off"
          onScroll={event => { if (mirror.current) mirror.current.scrollLeft = event.currentTarget.scrollLeft; }} />
        <div className="task-entry-mirror" ref={mirror}>
          {match && remindAt && <>
            <span aria-hidden="true">{title.slice(0, match.start)}</span>
            <DateTimePicker label={reminderLabel} value={localDate(remindAt)} clearable onChange={changeTime}
              onCloseAutoFocus={event => { event.preventDefault(); inputRef.current?.focus({ preventScroll: true }); }}
              trigger={<button type="button" disabled={busy} title={reminderLabel}>{match.text}</button>} />
            <span aria-hidden="true">{title.slice(match.end)}</span>
          </>}
        </div>
      </div>
      <button className="task-entry-submit" type="submit" disabled={busy || !title.trim()} aria-label={t('Crear tarea')}
        title={t('Crear tarea (Enter)')} onMouseDown={event => event.preventDefault()}>
        <CornerDownLeft size={15} aria-hidden="true" />
      </button>
    </div>
    {mention.options}
    <AssigneeChips people={people} change={setPeople} disabled={busy} />
    {remindAt && <p className="task-entry-preview" role="status"><Bell size={13} aria-hidden="true" />
      <time dateTime={remindAt}>{reminderLabel}</time></p>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </form>;
}
