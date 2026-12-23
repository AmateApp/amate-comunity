'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bell, CalendarDays, Check, CheckCircle2, ChevronDown, Circle, CircleDot, Ellipsis, ListTodo, Pencil, Trash2 } from 'lucide-react';
import { useT } from '@/i18n/client';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { DateTimePicker, dateValue, localDate } from '@/components/ui/date-time-picker';
import { ReadingSection } from '@/components/editor/reading-section';
import { dateLabel, request } from '@/components/workspace/types';
import { useVisibleRefresh } from '@/components/comments/use-visible-refresh';
import { optionColor, taskOptions, tagOptions, taskStatusLabels, type TaskLabels, type DocumentTask, type PersonalTask, type TaskPage, type TaskStatus } from '@/lib/task-types';
import { findTaskReminder, rescheduledTitle } from '@/lib/reminder-expression';
import { TaskContext, type NewTask, type ReminderDraft } from './task-context';
import { DeleteTaskDialog, TaskForm } from './task-form';
import { pagePath } from '@/lib/workspace-links';
import { useTaskSettings } from './task-settings';
import { TagBadges, TaskTag, TaskTagPicker } from './task-tags';
import { SelectField, SelectItem } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { TaskQuickAdd } from './task-quick-add';
import './tasks.css';

type Detail = { task: DocumentTask; reminder?: ReminderDraft; draft?: never } | { draft: NewTask; task?: never } | { remove: DocumentTask };
type StatusTask = Pick<DocumentTask, 'id' | 'documentId' | 'title' | 'status' | 'statusOption' | 'revision'>;

function updateTaskStatus(task: StatusTask, status: string) {
  return request<DocumentTask>(`/api/documents/${task.documentId}/tasks/${task.id}`, {
    method: 'PATCH', body: JSON.stringify({ expectedRevision: task.revision, status }),
  });
}



function StatusIcon({ status, color }: { status: TaskStatus; color?: string }) {
  const Icon = { todo: Circle, in_progress: CircleDot, done: CheckCircle2 }[status];
  return <Icon style={color ? { color: `var(--amate-${color})` } : undefined} size={16} aria-hidden="true" />;
}
function TaskStatusControl<T extends StatusTask>({ task, editable, change, rowMenu, labels, badge }: {
  task: T; editable: boolean; change: (task: T, status: string) => Promise<void>;
  labels?: TaskLabels;
  badge?: boolean;
  rowMenu?: { edit?: () => void; remove?: () => void };
}) {
  const t = useT();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const done = task.status === 'done';
  const menuLabel = rowMenu ? t('Opciones de {{value0}}', { value0: task.title }) : t('Cambiar estado de {{title}}', { title: task.title });

  async function select(status: string) {
    if (pending.current || status === (task.statusOption ?? task.status)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { await change(task, status); }
    catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }

  const statusText = labels?.statuses[task.statusOption ?? task.status] || t(taskStatusLabels[task.status]);
  if (badge && !editable) return <span className="task-pill"><StatusIcon color={optionColor(labels, task.statusOption ?? task.status)} status={task.status} />{statusText}</span>;
  if (!editable) return <span className="task-status-static"><StatusIcon color={optionColor(labels, task.statusOption ?? task.status)} status={task.status} /></span>;
  return <>
    <div className={badge ? "task-status-control task-pill" : "task-status-control"}>
      <button type="button" className="task-status-check" role="checkbox" aria-checked={done} aria-disabled={busy}
        aria-label={t('Tarea completada: {{title}}', { title: task.title })} title={t(done ? 'Reabrir tarea' : 'Completar tarea')}
        onClick={() => void select(done ? 'todo' : 'done')}>
        <StatusIcon color={optionColor(labels, task.statusOption ?? task.status)} status={task.status} />
      </button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger type="button" className={rowMenu ? 'task-row-menu icon-button' : 'task-status-menu'} aria-label={menuLabel} title={menuLabel}>
          {rowMenu ? <Ellipsis size={17} aria-hidden="true" /> : <>{badge && statusText}<ChevronDown size={13} aria-hidden="true" /></>}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="dropdown-content task-status-options" aria-label={menuLabel} align={rowMenu ? 'end' : 'start'} sideOffset={5}>
            {rowMenu?.edit && <DropdownMenu.Item className="dropdown-item" onSelect={rowMenu.edit}>
              <Pencil size={14} aria-hidden="true" />{t('Editar')}</DropdownMenu.Item>}
            {rowMenu?.edit && <DropdownMenu.Separator className="dropdown-separator" />}
            {rowMenu && <DropdownMenu.Label className="task-menu-label">{t('Estado')}</DropdownMenu.Label>}
            <DropdownMenu.RadioGroup value={task.statusOption ?? task.status} onValueChange={status => void select(status)}>
              {taskOptions(taskStatusLabels, labels?.statuses).map(({ key: status, base, label, fallback }) => <DropdownMenu.RadioItem key={status} value={status} className="dropdown-item" disabled={busy}>
                <StatusIcon color={optionColor(labels, status)} status={base as TaskStatus} />{label || t(fallback)}
                <DropdownMenu.ItemIndicator className="ml-auto"><Check size={14} aria-hidden="true" /></DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>)}
            </DropdownMenu.RadioGroup>
            {rowMenu?.remove && <><DropdownMenu.Separator className="dropdown-separator" />
              <DropdownMenu.Item className="dropdown-item task-delete" onSelect={rowMenu.remove}>
                <Trash2 size={14} aria-hidden="true" />{t('Eliminar')}</DropdownMenu.Item></>}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
    {error && <p className="form-error task-status-error" role="alert">{error}</p>}
  </>;
}
function TaskDates({ task, showReminder = true }: { task: Pick<DocumentTask, 'dueAt' | 'remindAt' | 'status'>; showReminder?: boolean }) {
  const t = useT();
  return <>{task.dueAt && <span className={task.status !== 'done' && Date.parse(task.dueAt) < Date.now() ? 'task-overdue' : ''}>
    <CalendarDays size={12} aria-hidden="true" /><time dateTime={task.dueAt}>{t('Vence el {{date}}', { date: dateLabel(task.dueAt) })}</time></span>}
    {showReminder && task.remindAt && task.status !== 'done' && <span><Bell size={12} aria-hidden="true" /><time dateTime={task.remindAt}>{t('Aviso el {{date}}', { date: dateLabel(task.remindAt) })}</time></span>}</>;
}

function TaskRowContent({ task, complete, reschedule }: { task: DocumentTask; complete: (task: DocumentTask) => Promise<void>; reschedule: (task: DocumentTask, value: string) => Promise<void> }) {
  const t = useT();
  const opened = useRef(task);
  const completionId = useId();
  const [completing, setCompleting] = useState(false), [error, setError] = useState('');
  async function finish() {
    if (completing) return;
    setCompleting(true); setError('');
    try { await complete(task); }
    catch (cause) { setError((cause as Error).message); }
    finally { setCompleting(false); }
  }
  const scheduled = task.status !== 'done' && task.remindAt;
  const match = scheduled ? findTaskReminder(task.title) : null;
  const label = scheduled ? t('Aviso el {{date}}', { date: dateLabel(scheduled) }) : '';
  const reminder = scheduled && <DateTimePicker label={label} value={localDate(scheduled)} readOnlyInstant={task.canManage ? undefined : scheduled}
    clearable onChange={value => reschedule(opened.current, value)}
    trigger={<button type="button" className="task-reminder-link" title={label} onClick={() => { opened.current = task; setError(''); }}>
      {match ? match.text : <><Bell size={12} aria-hidden="true" /> <time dateTime={scheduled}>{label}</time></>}
    </button>}>
    {task.canChangeStatus && <div className="task-completion task-reminder-completion">
      <Checkbox id={completionId} checked={false} disabled={completing} onCheckedChange={() => void finish()} />
      <Label htmlFor={completionId}>{t('Tarea completada')}</Label>
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </DateTimePicker>;
  return <div className="task-row-content">
    <strong>{match ? <>{task.title.slice(0, match.start)}{reminder}{task.title.slice(match.end)}</> : task.title}</strong>
    <span className="task-meta">
      {task.assignees.map(person => <span key={person.key}>@{person.name}{person.ownerName && ' · ' + person.ownerName}</span>)}
      <TaskDates task={task} showReminder={false} />
      {!match && reminder}
    </span>
  </div>;
}

export function DocumentTasks({ workspaceId, documentId, canEdit, focusTask, children }: {
  workspaceId: string; documentId: string; canEdit: boolean; focusTask: string | null; children: (belowMetadata: ReactNode) => ReactNode;
}) {
  const t = useT();
  const { value: preferences } = useTaskSettings(workspaceId);
  const labels = preferences?.labels;
  const [items, setItems] = useState<DocumentTask[]>([]), [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [linkedTask, setLinkedTask] = useState<DocumentTask | null>(null);
  const [linkError, setLinkError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const url = '/api/documents/' + documentId + '/tasks';
  const refresh = useCallback(async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      const loaded: DocumentTask[] = [];
      let cursor: string | null = null;
      do {
        const page: TaskPage<DocumentTask> & { linkedTask?: DocumentTask | null } = await request(url + '?limit=100' + (cursor ? '&cursor=' + cursor : '&includeLinkedTask=true'), { signal: controller.signal });
        if (!controller.signal.aborted && page.linkedTask !== undefined) setLinkedTask(page.linkedTask);
        loaded.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor && !controller.signal.aborted);
      if (!controller.signal.aborted) { setItems(loaded); setLoaded(true); setError(''); }
    } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
  }, [url]);
  useEffect(() => { void refresh(); return () => active.current?.abort(); }, [refresh]);
  useVisibleRefresh(container, refresh);
  const detailsRequest = useRef<AbortController | null>(null);
  const openId = useCallback((id: string, reminder?: ReminderDraft, action?: 'delete') => {
    detailsRequest.current?.abort();
    const controller = new AbortController();
    detailsRequest.current = controller;
    setLinkError('');
    void request<DocumentTask>(url + '/' + encodeURIComponent(id), { signal: controller.signal })
      .then(task => {
        if (controller.signal.aborted) return;
        if (action === 'delete' && !task.canManage) {
          void refresh();
          throw new Error(t('No tienes permiso para realizar esta operación.'));
        }
        setDetail(action === 'delete' ? { remove: task } : { task, reminder });
      })
      .catch(cause => { if (!controller.signal.aborted) setLinkError(cause.message); });
  }, [refresh, t, url]);
  useEffect(() => {
    if (focusTask) openId(focusTask);
    return () => detailsRequest.current?.abort();
  }, [focusTask, openId]);
  const create = useCallback((draft: NewTask) => {
    if (canEdit) { detailsRequest.current?.abort(); setDetail({ draft }); }
  }, [canEdit]);
  const changeStatus = useCallback(async (task: DocumentTask, status: string) => {
    try {
      const updated = await updateTaskStatus(task, status);
      active.current?.abort();
      setItems(previous => previous.map(item => item.id === updated.id ? updated : item));
    } finally { void refresh(); }
  }, [refresh]);
  const context = useMemo(() => ({ tasks: items, create, open: openId, changeStatus }), [items, create, openId, changeStatus]);
  function close() {
    setDetail(null);
    if (focusTask) {
      const location = new URL(window.location.href);
      location.searchParams.delete('task');
      window.history.replaceState(null, '', location);
    }
  }
  function saved(task: DocumentTask) {
    active.current?.abort();
    setItems(previous => previous.some(item => item.id === task.id)
      ? previous.map(item => item.id === task.id ? task : item) : [task, ...previous]);
    void refresh();
  }
  async function reschedule(task: DocumentTask, value: string) {
    const remindAt = dateValue(value, task.remindAt, t('Elige una fecha y hora válidas para tu zona horaria.'));
    if (remindAt === task.remindAt) return;
    const title = value ? rescheduledTitle(task.title, value) : task.title;
    try {
      saved(await request<DocumentTask>(url + '/' + task.id, { method: 'PATCH',
        body: JSON.stringify({ expectedRevision: task.revision, remindAt, ...(title !== task.title && { title }) }),
      }));
    } catch (cause) { void refresh(); throw cause; }
  }
  return <TaskContext.Provider value={context}><div ref={container}>
    {children(linkedTask && <LinkedTaskHeader task={linkedTask} workspaceId={workspaceId} labels={labels}
      canOpenSettings={preferences?.canOpenSettings} updated={task => { active.current?.abort(); setLinkedTask(task); void refresh(); }} refresh={refresh} />)}
    <ReadingSection id="document-tasks" title={t('Tareas')} icon={<ListTodo size={19} aria-hidden="true" />} revealKey={linkError}
      onOpen={() => composer.current?.focus({ preventScroll: true })}>
      <section aria-label={t('Tareas de la página')}>
        {canEdit && <TaskQuickAdd documentId={documentId} inputRef={composer} onCreate={saved} />}
        {items.length > 0 && <ul className="task-list document-task-list">{items.map(task =>
          <li key={task.id} className="task-row" data-status={task.status} aria-label={labels?.statuses[task.statusOption ?? task.status] || t(taskStatusLabels[task.status])}>
            <TaskStatusControl task={task} editable={task.canChangeStatus} change={changeStatus} labels={labels}
              rowMenu={task.canManage ? { edit: () => openId(task.id), remove: () => openId(task.id, undefined, 'delete') } : {}} />
            <TaskRowContent task={task} reschedule={reschedule} complete={task => changeStatus(task, 'done')} />
          </li>)}</ul>}
        {error && <p role="alert" className="form-error">{error} <button type="button" onClick={() => void refresh()}>{t('Reintentar')}</button></p>}
        {!items.length && !error && (!loaded || !canEdit) && <p className="muted task-empty" role="status">{t(loaded ? 'Aún no hay tareas.' : 'Cargando…')}</p>}
        {linkError && <p role="alert" className="form-error">{linkError}</p>}
      </section>
    </ReadingSection>
    {detail && ('remove' in detail ? <DeleteTaskDialog task={detail.remove} close={close} deleted={() => {
      active.current?.abort();
      setItems(previous => previous.filter(item => item.id !== detail.remove.id));
      close();
      void refresh();
      composer.current?.focus({ preventScroll: true });
    }} /> : <TaskForm key={detail.task?.id ?? 'new'} documentId={documentId} workspaceId={workspaceId} labels={labels} canOpenSettings={preferences?.canOpenSettings} {...detail} close={close} updated={saved} saved={task => { saved(task); close(); }} />)}
  </div></TaskContext.Provider>;
}

function LinkedTaskHeader({ task, workspaceId, labels, canOpenSettings, updated, refresh }: {
  task: DocumentTask; workspaceId: string; labels?: TaskLabels; canOpenSettings?: boolean;
  updated: (task: DocumentTask) => void; refresh: () => Promise<void>;
}) {
  const t = useT();
  const [detail, setDetail] = useState<DocumentTask | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function changeTags(tagIds: string[]) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      updated(await request<DocumentTask>(`/api/documents/${task.documentId}/tasks/${task.id}`, {
        method: 'PATCH', body: JSON.stringify({ expectedRevision: task.revision, tagIds }),
      }));
    } catch (cause) { setError((cause as Error).message); void refresh(); }
    finally { setBusy(false); }
  }
  return <div className="linked-task-header">
    <TaskStatusControl badge task={task} labels={labels} editable={task.canChangeStatus}
      change={async (item, status) => {
        try { updated(await updateTaskStatus(item, status)); }
        catch (cause) { void refresh(); throw cause; }
      }} />
    {task.canManage ? <TaskTagPicker labels={labels} ids={task.tagIds} disabled={busy} change={ids => void changeTags(ids)} />
      : <TagBadges ids={task.tagIds} labels={labels} />}
    <button type="button" aria-haspopup="dialog" className="task-detail-trigger" onClick={() => setDetail(task)}>
      <ListTodo size={14} />{t('Detalle de la tarea')}
    </button>
    {error && <p className="form-error" role="alert">{error}</p>}
    {detail && <TaskForm workspaceId={workspaceId} documentId={task.documentId} task={detail} inDetailDocument
      labels={labels} canOpenSettings={canOpenSettings} close={() => setDetail(null)} updated={updated}
      saved={result => { updated(result); setDetail(null); }} />}
  </div>;
}

export function MyTasks({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const { value } = useTaskSettings(workspaceId);
  const [tag, setTag] = useState('all'), [text, setText] = useState(''), [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const statusOptions = taskOptions(taskStatusLabels, value?.labels.statuses);
  return <article className="document-paper my-tasks-page">
    <h1 className="document-title">{t('Mis tareas')}</h1>
    <div className="my-task-filters">
      <Input type="search" maxLength={250} value={text} aria-label={t('Buscar tareas')} placeholder={t('Buscar por significado, estado o etiqueta')}
        onChange={event => setText(event.target.value)} />
      <SelectField aria-label={t('Filtrar por etiqueta')} value={tag} onValueChange={setTag}>
        <SelectItem value="all">{t('Todas las etiquetas')}</SelectItem><SelectItem value="untagged">{t('Sin etiqueta')}</SelectItem>
        {tagOptions(value?.labels).map(({key, label}) => <SelectItem key={key} value={key} textValue={label}><TaskTag id={key} labels={value?.labels} /></SelectItem>)}
      </SelectField>
    </div>
    <Tabs defaultValue="all">
      <TabsList className="my-task-tabs" aria-label={t('Estados')}>
        <TabsTrigger value="all">{t('Todas')}</TabsTrigger>
        {statusOptions.map(({key: status, label, fallback}) => <TabsTrigger key={status} value={status}>
          {label || t(fallback)}
        </TabsTrigger>)}
      </TabsList>
      <TabsContent value="all">
        <PersonalList query={query} tag={tag} workspaceId={workspaceId} status="all" labels={value?.labels} canOpenSettings={value?.canOpenSettings} />
      </TabsContent>
      {statusOptions.map(({key: status}) => <TabsContent key={status} value={status}>
        <PersonalList query={query} tag={tag} workspaceId={workspaceId} status={status} labels={value?.labels} canOpenSettings={value?.canOpenSettings} />
      </TabsContent>)}
    </Tabs>
  </article>;
}
function PersonalList({ workspaceId, status, labels, canOpenSettings, tag, query }: { tag: string; query: string; workspaceId: string; status: string; labels?: TaskLabels; canOpenSettings?: boolean }) {
  const t = useT();
  const router = useRouter();
  const [detail, setDetail] = useState<DocumentTask | null>(null);
  const opening = useRef<AbortController | null>(null);
  useEffect(() => () => opening.current?.abort(), []);
  const [items, setItems] = useState<PersonalTask[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async (after?: string | null) => {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller; setLoading(true);
    try {
      const params = new URLSearchParams({ status });
      if (query) params.set('q', query);
      if (tag !== 'all') params.set('tag', tag);
      if (after) params.set('cursor', after);
      const page = await request<TaskPage<PersonalTask>>('/api/workspaces/' + workspaceId + '/my-tasks?' + params, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setItems(previous => after ? [...previous, ...page.items] : page.items);
        setCursor(page.nextCursor); setError('');
      }
    } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [status, workspaceId, query, tag]);
  useEffect(() => { void load(); return () => active.current?.abort(); }, [load]);
  async function openDetail(item: PersonalTask) {
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    setError('');
    try {
      const task = await request<DocumentTask>(`/api/documents/${item.documentId}/tasks/${item.id}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (task.detailDocumentId) router.push(pagePath(workspaceId, task.detailDocumentId));
      else setDetail(task);
    } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
  }
  async function changeStatus(task: PersonalTask, nextStatus: string) {
    try {
      const updated = await updateTaskStatus(task, nextStatus);
      if (query) { await load(); return; }
      setItems(previous => previous.flatMap(item => {
        if (item.id !== updated.id) return [item];
        return status === 'all' || (updated.statusOption ?? updated.status) === status ? [{ ...item, ...updated }] : [];
      }));
    } catch (cause) {
      void load();
      throw cause;
    }
  }
  return <><ul className="task-list">{items.map(task => {
    const status = labels?.statuses[task.statusOption ?? task.status] || t(taskStatusLabels[task.status]);
    return <li key={task.id} className="task-row my-task-row" data-status={task.status}>
      <TaskStatusControl task={task} editable change={changeStatus} labels={labels} />
      <div className="my-task-content">
        {task.detailDocumentId ? <Link className="my-task-title" href={pagePath(workspaceId, task.detailDocumentId)}>
          <strong>{task.title}</strong></Link> : <button type="button" className="my-task-title" aria-haspopup="dialog" onClick={() => void openDetail(task)}>
          <strong>{task.title}</strong></button>}
        <span className="task-meta">
          <span>{task.documentTitle}</span>
          <span className="task-pill"><StatusIcon color={optionColor(labels, task.statusOption ?? task.status)} status={task.status} />{status}</span>
          <TagBadges labels={labels} ids={task.tagIds} />
          <TaskDates task={task} />
        </span>
      </div>

    </li>;
  })}</ul>
    {detail && <TaskForm workspaceId={workspaceId} documentId={detail.documentId} task={detail} labels={labels}
      canOpenSettings={canOpenSettings} close={() => setDetail(null)} updated={() => void load()}
      saved={() => { setDetail(null); void load(); }} />}
    {!loading && !error && !items.length && <p className="muted">{t(query || tag !== 'all' ? 'No se encontraron tareas.' : status === 'all' ? 'No tienes tareas asignadas.' : 'No hay tareas en este estado.')}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {loading ? <p role="status">{t('Cargando…')}</p> : (cursor || error) && <Button variant="outline" onClick={() => void load(cursor)}>{t(error ? 'Reintentar' : 'Cargar más')}</Button>}
  </>;
}
