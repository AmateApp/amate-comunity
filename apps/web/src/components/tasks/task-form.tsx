'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, FileText, Plus } from 'lucide-react';
import { useT } from '@/i18n/client';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DateTimePicker, dateValue, localDate } from '@/components/ui/date-time-picker';
import { Dialog } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { request } from '@/components/workspace/types';
import { findTaskReminder, reminderDate, rescheduledTitle } from '@/lib/reminder-expression';
import { TASK_TITLE_LIMIT, optionColor, taskOptions, taskStatusLabels, type DocumentTask, type TaskAssignee, type TaskLabels } from '@/lib/task-types';
import type { NewTask, ReminderDraft } from './task-context';
import { pagePath, taskSettingsPath } from '@/lib/workspace-links';
import { TaskTagPicker } from './task-tags';
import { PeoplePicker, useTaskTitleMention } from './mention-targets';

const reminders = {
  none: 'Sin recordatorio', due: 'Al vencer', early: '15 minutos antes', day: 'Un día antes', custom: 'En una fecha específica',
};
type Reminder = keyof typeof reminders;
const offsets = { due: 0, early: 15 * 60_000, day: 24 * 60 * 60_000 };
function initialReminder(task?: DocumentTask, reminder?: boolean): Reminder {
  if (!task?.remindAt) return reminder ? 'custom' : 'none';
  if (task.dueAt) {
    const offset = Date.parse(task.dueAt) - Date.parse(task.remindAt);
    for (const key of ['due', 'early', 'day'] as const) if (offset === offsets[key]) return key;
  }
  return 'custom';
}
export function TaskForm({ documentId, workspaceId, labels, canOpenSettings, inDetailDocument, draft, task: initialTask, reminder, close, updated, saved }: {
  documentId: string; workspaceId: string; labels?: TaskLabels; canOpenSettings?: boolean; inDetailDocument?: boolean; draft?: NewTask; task?: DocumentTask; reminder?: ReminderDraft;
  close: () => void; updated: (task: DocumentTask) => void; saved: (task: DocumentTask) => void;
}) {
  const t = useT(), id = useId();
  const router = useRouter();
  const [task, setTask] = useState(initialTask);
  const [title, setTitle] = useState(task?.title ?? draft?.title ?? '');
  const [people, setPeople] = useState<TaskAssignee[]>(task?.assignees ?? (draft?.person ? [draft.person] : []));
  const [due, setDue] = useState(localDate(task?.dueAt));
  const [at, setAt] = useState(() => {
    const match = draft && findTaskReminder(draft.title);
    return localDate(reminder?.remindAt ?? task?.remindAt ?? draft?.remindAt ?? (match ? reminderDate(match.expression)?.toISOString() : null));
  });
  const [mode, setMode] = useState<Reminder>(reminder || (draft && at) ? 'custom' : initialReminder(task, draft?.reminder));
  const [manualTime, setManualTime] = useState(Boolean(reminder || draft?.remindAt));
  const [tagIds, setTagIds] = useState(task?.tagIds ?? []);
  const [status, setStatus] = useState<string>(task?.statusOption ?? task?.status ?? 'todo');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false), attempt = useRef<{ payload: string; id: string } | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const manage = task?.canManage ?? true;
  const canSave = manage || task?.canChangeStatus;
  const url = '/api/documents/' + documentId + '/tasks';
  const mention = useTaskTitleMention({ documentId, inputRef: titleInput, people, changePeople: setPeople, changeTitle, disabled: !manage || busy });

  async function updateDetail(action: 'complete' | 'reopen' | 'attach') {
    if (!task || pending.current) return;
    pending.current = true; setBusy(true); setError('');
    const attaching = action === 'attach';
    try {
      const result = await request<DocumentTask>(url + '/' + task.id + (attaching ? '/detail-document' : ''), {
        method: attaching ? 'POST' : 'PATCH',
        body: JSON.stringify({ expectedRevision: task.revision, ...(!attaching && { status: action === 'complete' ? 'done' : 'todo' }) }),
      });
      setTask(result);
      if (!attaching) setStatus(result.statusOption ?? result.status);
      updated(result);
      if (attaching && result.detailDocumentId) {
        router.push(pagePath(workspaceId, result.detailDocumentId));
      }
    } catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }
  function changeTitle(value: string) {
    setTitle(value);
    const previous = findTaskReminder(title), next = findTaskReminder(value);
    if (previous?.text === next?.text) return;
    const scheduled = next && reminderDate(next.expression);
    if (scheduled) {
      setAt(localDate(scheduled.toISOString()));
      setMode('custom');
      setManualTime(false);
    } else if (previous && !manualTime && !draft?.reminder) {
      setAt('');
      setMode('none');
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !canSave) return;
    pending.current = true; setBusy(true); setError('');
    mention.dismiss();
    try {
      const invalidTime = t('Elige una fecha y hora válidas para tu zona horaria.');
      if (manage && mode === 'custom' && !at) throw new Error(invalidTime);
      const dueAt = dateValue(due, task?.dueAt, invalidTime);
      const remindAt = mode === 'custom' ? dateValue(at, task?.remindAt, invalidTime) : mode === 'none' || !dueAt ? null : new Date(Date.parse(dueAt) - offsets[mode]).toISOString();
      const nextTitle = manualTime && remindAt && remindAt !== task?.remindAt
        ? rescheduledTitle(title.trim(), localDate(remindAt)) : title.trim();
      const keys = people.map(person => person.key).sort();
      let result: DocumentTask;
      if (task) {
        const delta: Record<string, unknown> = {};
        if (status !== (task.statusOption ?? task.status)) delta.status = status;
        if (manage) {
          if (JSON.stringify([...tagIds].sort()) !== JSON.stringify([...task.tagIds].sort())) delta.tagIds = tagIds;
          if (nextTitle !== task.title) delta.title = nextTitle;
          if (dueAt !== task.dueAt) delta.dueAt = dueAt;
          if (remindAt !== task.remindAt) delta.remindAt = remindAt;
          if (JSON.stringify(keys) !== JSON.stringify(task.assignees.map(person => person.key).sort())) delta.assigneeKeys = keys;
        }
        if (!Object.keys(delta).length) { close(); return; }
        result = await request<DocumentTask>(url + '/' + task.id, { method: 'PATCH', body: JSON.stringify({ ...delta, expectedRevision: task.revision }) });
      } else {
        const data = { title: nextTitle, dueAt, remindAt, tagIds, assigneeKeys: keys, blockId: draft?.blockId ?? null };
        const payload = JSON.stringify(data);
        if (attempt.current?.payload !== payload) attempt.current = { payload, id: crypto.randomUUID() };
        result = await request<DocumentTask>(url, { method: 'POST', body: JSON.stringify({ ...data, id: attempt.current.id }) });
      }
      saved(result);
    } catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }
  const dueLabel = t('Vencimiento'), reminderLabel = t('Avisar el');
  return <Dialog open onOpenChange={open => { if (!open && !pending.current) close(); }}
    className="task-detail-dialog" title={t(task ? 'Detalle de la tarea' : draft?.reminder ? 'Nuevo recordatorio' : 'Nueva tarea')}>
    <form onSubmit={event => void submit(event)} className="task-form">
      <div className="task-form-scroll">
        <fieldset className="task-form-fields" disabled={busy}>
          <div>
            <Label htmlFor={id + '-title'}>{t('Tarea')}</Label>
            <Input {...mention.inputProps} ref={titleInput} className="task-title-input" id={id + '-title'} required maxLength={TASK_TITLE_LIMIT} readOnly={!manage} value={title}
              placeholder={t('¿Qué hay que hacer?')} />
            {mention.options}
            {task && <div className="task-completion">
              <Checkbox id={id + '-complete'} checked={task.status === 'done'} disabled={!task.canChangeStatus || busy}
                onCheckedChange={checked => void updateDetail(checked ? 'complete' : 'reopen')} />
              <Label htmlFor={id + '-complete'}>{t('Tarea completada')}</Label>
            </div>}
          </div>
          <PeoplePicker assignSelf documentId={documentId} people={people} change={setPeople} disabled={!manage || busy} />
          <div className="task-form-grid">
            <div>
              <Label htmlFor={id + '-reminder'}>{t('Cuándo avisar')}</Label>
              <Select value={mode} disabled={!manage || busy} onValueChange={value => { setMode(value as Reminder); setManualTime(true); }}>
                <SelectTrigger id={id + '-reminder'}><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(reminders).map(([key, label]) => <SelectItem key={key} value={key}
                  disabled={(!due && key in offsets) || (key === 'none' && draft?.reminder)}>{t(label)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {mode === 'custom' && <div>
              <Label htmlFor={id + '-at'}>{reminderLabel}</Label>
              <DateTimePicker id={id + '-at'} label={reminderLabel} value={at} disabled={!manage || busy}
                onChange={value => { setAt(value); setManualTime(true); }} />
            </div>}
          </div>
          {task && !inDetailDocument && (task.detailDocumentId || manage) && <div className="task-document-action">
            {task.detailDocumentId
              ? <Link className="button button-outline button-sm" href={pagePath(workspaceId, task.detailDocumentId)}>
                  <FileText size={16} aria-hidden="true" />{t('Abrir documento de la tarea')}
                </Link>
              : <Button variant="outline" size="sm" onClick={() => void updateDetail('attach')}>
                  <Plus size={16} aria-hidden="true" />{t('Crear documento de la tarea')}
                </Button>}
          </div>}
          <Collapsible className="task-advanced">
            <CollapsibleTrigger type="button" className="task-advanced-trigger">
              <span>{t('Configuración avanzada')}</span><ChevronDown size={15} aria-hidden="true" />
            </CollapsibleTrigger>
            <CollapsibleContent className="task-advanced-content">
              <div className="task-form-grid">
                {task && <div>
                  <Label htmlFor={id + '-status'}>{t('Estado')}</Label>
                  <Select value={status} disabled={!task.canChangeStatus || busy} onValueChange={value => setStatus(value)}>
                    <SelectTrigger id={id + '-status'}><SelectValue /></SelectTrigger>
                    <SelectContent>{taskOptions(taskStatusLabels, labels?.statuses).map(({ key, label, fallback }) => <SelectItem key={key} value={key}>
                      <span aria-hidden="true" className="task-option-dot" style={{ backgroundColor: `var(--amate-${optionColor(labels, key)})` }} />{label || t(fallback)}
                    </SelectItem>)}</SelectContent>
                  </Select>
                </div>}
                <div>
                  <span className="field-label">{t('Etiquetas')}</span>
                  <TaskTagPicker ids={tagIds} labels={labels} change={setTagIds} disabled={!manage || busy} />
                </div>
                <div>
                  <Label htmlFor={id + '-due'}>{dueLabel}</Label>
                  <DateTimePicker id={id + '-due'} label={dueLabel} value={due} disabled={!manage || busy} clearable onChange={value => {
                    setDue(value);
                    if (mode in offsets) setManualTime(true);
                    if (!value && mode in offsets) setMode(draft?.reminder ? 'custom' : 'none');
                  }} />
                </div>
              </div>
              {canOpenSettings && <Link className="task-detail-link" href={taskSettingsPath(workspaceId)}>{t('Configuración de tareas del espacio')}</Link>}
            </CollapsibleContent>
          </Collapsible>
        </fieldset>
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions">
        {canSave && <Button type="submit" disabled={busy || !title.trim()}>
          {t(task ? 'Guardar cambios' : draft?.reminder ? 'Crear recordatorio' : 'Crear tarea')}
        </Button>}
      </div>
    </form>
  </Dialog>;
}

export function DeleteTaskDialog({ task, close, deleted }: { task: DocumentTask; close: () => void; deleted: () => void }) {
  const t = useT();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function remove() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await request('/api/documents/' + task.documentId + '/tasks/' + task.id, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: task.revision }),
      });
      deleted();
    } catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending.current) close(); }}
    title={t('Eliminar tarea')} description={task.title}>
    <p>{t('¿Eliminar esta tarea y sus recordatorios?')}</p>
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="dialog-actions">
      <Button variant="outline" disabled={busy} onClick={close}>{t('Cancelar')}</Button>
      <Button variant="danger" disabled={busy} onClick={() => void remove()}>{t('Eliminar')}</Button>
    </div>
  </Dialog>;
}
