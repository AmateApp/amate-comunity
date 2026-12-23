'use client';

import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CalendarDays, CheckSquare, CircleChevronDown, CircleDashed, Hash, Link2, ListChecks, Mail, Phone, Plus, Sigma, Tags, Text, Trash2, Users, Workflow } from 'lucide-react';
import { cellText, formatNumber, isComputed, recordPath, type DatabaseProjection, type DatabaseTarget, type DatabaseTemplate, type LinkedView, type RecordBlock, databaseProperties, layouts, layoutLabels, propertyTypes, type DatabaseChange, type DatabaseLayout, type DatabaseProperty, type DatabaseRow, type DatabaseValue, type DatabaseView, type PageDatabase } from '@amate/editor';
import { useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { PeoplePicker } from '@/components/tasks/mention-targets';
import { useDatabaseWrite } from './database-mutation';
import { taskStatusLabels } from '@/lib/task-types';
import { FilterClauses, MeasureFields, PropertyDefinition } from './database-fields';
import { projectionUrl, SourcePicker, useDatabaseWorkspace, useProjection } from './database-context';
import { request } from '@/components/workspace/types';
import { taskLink, type TaskPage, type DocumentTask } from '@/lib/task-types';
import { useEffect } from 'react';
import { RecordBlocks } from './record-blocks';
import { layoutIcons } from './layouts';

export type DatabasePanel =
  | { kind: 'row'; row?: DatabaseRow; seed?: DatabaseRow; field?: string }
  | { kind: 'template'; template?: DatabaseTemplate }
  | { kind: 'link' }
  | { kind: 'property'; property?: DatabaseProperty }
  | { kind: 'view'; view?: DatabaseView }
  | { kind: 'group'; property?: DatabaseProperty };

export const propertyIcons = {
  text: Text, number: Hash, select: CircleChevronDown, multi_select: Tags, status: CircleDashed,
  date: CalendarDays, people: Users, checkbox: CheckSquare, relation: Workflow, rollup: Sigma,
  formula: Plus, task: ListChecks, url: Link2, phone: Phone, email: Mail,
};
const propertyLabels = { text: 'Texto', number: 'Número', select: 'Selección', multi_select: 'Selección múltiple', status: 'Estado', url: 'URL', phone: 'Teléfono', email: 'Correo electrónico', date: 'Fecha', people: 'Personas', checkbox: 'Casilla', relation: 'Relación', rollup: 'Acumulado', formula: 'Fórmula', task: 'Tarea de la página' };
const taskStatus = (s: string) => Object.hasOwn(taskStatusLabels, s) ? taskStatusLabels[s as keyof typeof taskStatusLabels] : s;
export function optionLabel(source: PageDatabase['source'], property: string, option: string, t: (s: string) => string) {
  return source === 'tasks' && property === 'status' ? t(taskStatus(option)) : option;
}
type FormProps = { save: (change: DatabaseChange) => Promise<void>; busy: boolean; editable: boolean; close: () => void };

function Actions({ busy, close, remove, editable, label }: Pick<FormProps, 'busy' | 'close' | 'editable'> & { remove?: () => void; label?: string }) {
  const t = useT(), [confirm, setConfirm] = useState(false);
  return <div className="dialog-actions db-form-actions">
    {editable && remove && <Button variant="ghost" className="db-remove" disabled={busy} onClick={() => confirm ? remove() : setConfirm(true)}>
      <Trash2 size={14} />{t(confirm ? 'Confirmar eliminación' : 'Eliminar')}</Button>}
    <Button variant="ghost" onClick={close} disabled={busy}>{t(editable ? 'Cancelar' : 'Cerrar')}</Button>
    {editable && <Button type="submit" disabled={busy}>{t(busy ? 'Guardando…' : label ?? 'Guardar')}</Button>}
  </div>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="db-field"><span className="field-label">{label}</span>{children}</label>;
}

function RelationInput({ target, value, label, change }: { target: DatabaseTarget; value?: DatabaseValue; label: string; change: (v: DatabaseValue) => void }) {
  const t = useT(), result = useProjection(projectionUrl(target)), [query, setQuery] = useState('');
  const ids = value && typeof value === 'object' && 'records' in value ? value.records : [];
  return <fieldset className="db-relations"><legend>{label}</legend><input aria-label={t('Buscar registros')} className="input" placeholder={t('Buscar registros')} value={query} onChange={e => setQuery(e.target.value)} />
    {result?.error && <small>{t('Origen no disponible')}</small>}<div>{result?.data?.rows.filter(r => r.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(r => <label className="db-check" key={r.id}><input type="checkbox" checked={ids.includes(r.id)} onChange={e => change({ records: e.target.checked ? [...ids, r.id] : ids.filter(i => i !== r.id) })} />{r.title}</label>)}</div></fieldset>;
}
function TaskInput({ documentId, value, label, change }: { documentId: string; value?: DatabaseValue; label: string; change: (id: string) => void }) {
  const [items, setItems] = useState<DocumentTask[]>([]), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const items: DocumentTask[] = [];
      let cursor: string | null = null;
      do {
        const page: TaskPage<DocumentTask> = await request('/api/documents/' + documentId + '/tasks?limit=100' + (cursor ? '&cursor=' + cursor : ''), { signal: controller.signal });
        items.push(...page.items); cursor = page.nextCursor;
      } while (cursor);
      if (!controller.signal.aborted) setItems(items);
    }
    void load().catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [documentId]);
  return <Field label={label}><select className="input" value={String(value ?? '')} onChange={e => change(e.target.value)}><option value="">—</option>{items.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select>{error && <small>{error}</small>}</Field>;
}
export function MultiChoice({ field, value, change }: { field: DatabaseProperty; value?: DatabaseValue; change: (value?: DatabaseValue) => void }) {
  const choices = value && typeof value === 'object' && 'choices' in value ? value.choices : [];
  return <fieldset className="db-choices"><legend>{field.name}</legend>
    {field.options?.map(option => <label className="db-check" key={option}>
      <input type="checkbox" checked={choices.includes(option)} onChange={event => {
        const next = event.target.checked ? [...choices, option] : choices.filter(o => o !== option);
        change(next.length ? { choices: next } : undefined);
      }} />{option}</label>)}
  </fieldset>;
}

function RowForm({ db, row, seed, template, templateMode, field, documentId, projection, ...props }: FormProps & { db: PageDatabase; row?: DatabaseRow; seed?: DatabaseRow; template?: DatabaseTemplate; templateMode?: boolean; field?: string; documentId: string; projection?: DatabaseProjection }) {
  const t = useT(), { workspace, formats } = useDatabaseWorkspace();
  const [draft, setDraft] = useState<DatabaseRow>(() => row ?? seed ?? { id: template?.id ?? crypto.randomUUID(), title: template?.title ?? '', values: template?.values ?? {}, notes: template?.notes, blocks: template?.blocks });
  const [templateName, setTemplateName] = useState(template?.name ?? ''), [makeDefault, setDefault] = useState(template ? template.id === db.defaultTemplate : !db.templates?.length);
  const [dateProp, setDateProp] = useState(template?.dateProperty ?? '');
  function change(id: string, value?: DatabaseValue) {
    setDraft(current => {
      const values = { ...current.values };
      if (value === undefined || value === '') delete values[id]; else values[id] = value;
      return { ...current, values };
    });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (templateMode) {
      void props.save({ op: 'put_template', template: { id: draft.id, name: templateName.trim(), title: draft.title, values: draft.values, notes: draft.notes, blocks: draft.blocks, dateProperty: dateProp || undefined }, makeDefault });
      return;
    }
    if (props.editable) void props.save({ op: 'put_row', row: { ...draft, title: draft.title.trim() } });
  }
  return <form onSubmit={submit} className="db-form"><fieldset disabled={!props.editable || props.busy}>
    {templateMode && <><Field label={t('Nombre de la plantilla')}><input className="input" required maxLength={160} value={templateName} onChange={e => setTemplateName(e.target.value)} /></Field>
      <Field label={t('Asignar fecha al crear')}><select className="input" value={dateProp} onChange={e => setDateProp(e.target.value)}><option value="">—</option>{db.properties.filter(p => p.type === 'date').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <label className="db-check"><input type="checkbox" checked={makeDefault} onChange={e => setDefault(e.target.checked)} />{t('Plantilla predeterminada')}</label></>}
    <Field label={t(templateMode ? 'Título inicial' : 'Nombre del registro')}><input className="input" value={draft.title} required={!templateMode} maxLength={160} autoFocus={!field || field === 'title'}
      onChange={event => setDraft({ ...draft, title: event.target.value })} /></Field>
    {db.properties.map(p => {
      const cell = draft.values[p.id];
      const detail = row && projection?.cells[row.id]?.[p.id];
      if (isComputed(p) || p.relation || p.type === 'task') {
        const resolved = row && projection?.rows.find(r => r.id === row.id)?.values[p.id];
        return <div key={p.id} className="db-derived">
          {isComputed(p) && !templateMode && <div><strong>{p.name}</strong> · {detail?.state ? t(detail.state === 'unavailable' ? 'Origen no disponible' : 'Revisar referencia') : typeof resolved === 'number' ? formatNumber(resolved, p, formats) : cellText(resolved) || '—'}
            {detail?.denominator !== undefined && <small> · {t('{{n}} de {{total}}', { n: detail.numerator, total: detail.denominator })}</small>}</div>}
          {detail?.links?.map(link => <a key={link.rowId} href={recordPath(workspace, link, undefined, link.rowId)}><Link2 size={12}/>{link.title}</a>)}
          {detail?.task && <a href={taskLink(workspace, documentId, detail.task.id)}>{detail.task.title} · {t(taskStatus(detail.task.status))}</a>}
          {p.relation && !isComputed(p) && (props.editable || !row) && <RelationInput label={p.name} target={p.relation} value={cell} change={v => change(p.id, v)} />}
          {p.type === 'task' && props.editable && <TaskInput documentId={documentId} value={cell} label={p.name} change={v => change(p.id, v)} />}
        </div>;
      }
      if (p.type === 'people') return <PeoplePicker key={p.id} label={p.name} documentId={documentId} people={Array.isArray(cell) ? cell : []} disabled={!props.editable || props.busy}
        change={people => change(p.id, people.map(({ key, kind, name }) => ({ key, kind, name })))} />;
      if (p.type === 'multi_select') return <MultiChoice key={p.id} field={p} value={cell} change={value => change(p.id, value)} />;
      return <Field label={p.name} key={p.id}>{p.type === 'checkbox'
        ? <input type="checkbox" checked={cell === true} autoFocus={field === p.id} onChange={event => change(p.id, event.target.checked)} />
        : p.options
          ? <select className="input" value={String(cell ?? '')} autoFocus={field === p.id} onChange={event => change(p.id, event.target.value)}>
            <option value="">—</option>{p.options?.map(option => <option key={option}>{option}</option>)}</select>
          : <input className="input" type={p.type === 'phone' ? 'tel' : p.type} step={p.type === 'number' ? 'any' : undefined} maxLength={8000}
            autoFocus={field === p.id} value={String(cell ?? '')} onChange={event => change(p.id,
              p.type === 'number' && event.target.value ? event.target.valueAsNumber : event.target.value)} />}</Field>;
    })}
    <RecordBlocks blocks={draft.blocks ?? []} template={!!templateMode} editable={props.editable} change={(blocks: RecordBlock[]) => setDraft({ ...draft, blocks })} />
    <Field label={t('Notas')}><textarea className="input" rows={4} maxLength={16000} value={draft.notes ?? ''}
      onChange={event => setDraft({ ...draft, notes: event.target.value })} /></Field>
  </fieldset><Actions {...props} remove={template ? () => void props.save({ op: 'remove_template', id: template.id }) : row && (() => void props.save({ op: 'remove_row', id: row.id }))} /></form>;
}

function PropertyForm({ property, db, target, ...props }: FormProps & { property?: DatabaseProperty; db: PageDatabase; target: DatabaseTarget }) {
  const t = useT();
  const [draft, setDraft] = useState<DatabaseProperty>(() => property ?? { id: crypto.randomUUID(), name: '', type: 'text' });
  const [options, setOptions] = useState(property?.options?.join('\n') ?? '');
  function submit(e: FormEvent) {
    e.preventDefault();
    const field: DatabaseProperty = { ...draft, name: draft.name.trim() };
    if (['select', 'multi_select', 'status'].includes(field.type)) field.options = options.split('\n').map(s => s.trim()).filter(Boolean);
    void props.save({ op: 'put_property', property: field });
  }
  return <form onSubmit={submit} className="db-form"><fieldset disabled={props.busy}>
    <Field label={t('Nombre de la propiedad')}><input className="input" value={draft.name} required maxLength={160} autoFocus onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field>
    <div className="db-layout-choices db-property-types" role="group" aria-label={t('Tipo de propiedad')}>
      {propertyTypes.map(type => {
        const Icon = propertyIcons[type];
        return <button key={type} type="button" aria-pressed={draft.type === type} onClick={() => {
          if (draft.type === type) return;
          const name = !draft.name || draft.name === t(propertyLabels[draft.type]) ? t(propertyLabels[type]) : draft.name;
          if (type === 'status' && !options) setOptions(['Pendiente', 'En curso', 'Completada'].map(label => t(label)).join('\n'));
          setDraft({ id: draft.id, name, type });
        }}><Icon size={15} />{t(propertyLabels[type])}</button>;
      })}
    </div>
    {['select', 'multi_select', 'status'].includes(draft.type) && <Field label={t('Opciones, una por línea')}><textarea className="input" rows={4} required value={options} onChange={e => setOptions(e.target.value)} /></Field>}
    <PropertyDefinition db={db} draft={draft} target={target} change={setDraft} />
  </fieldset><Actions {...props} remove={property && (() => void props.save({ op: 'remove_property', id: property.id }))} /></form>;
}

function ViewForm({ db, view, ...props }: FormProps & { db: PageDatabase; view?: DatabaseView }) {
  const t = useT(), nameId = useId();
  const [draft, setDraft] = useState<DatabaseView>(() => view ?? { id: crypto.randomUUID(), name: t('Tabla'), layout: 'table' });
  const [filterId, setFilterId] = useState(view?.filter?.property ?? ''), [filterValue, setFilterValue] = useState(view?.filter?.value ?? '');
  const properties = databaseProperties(db);
  const fields = [{ id: 'title', name: draft.titleLabel ?? t('Nombre') }, ...properties.map(p => ({ id: p.id, name: db.source === 'tasks' ? t(p.name) : p.name }))];
  const options = (only?: DatabaseProperty[]) => fields.filter(f => !only || only.some(p => p.id === f.id)).map(f => <option key={f.id} value={f.id}>{f.name}</option>);
  const filter = properties.find(p => p.id === filterId);
  function selectLayout(layout: DatabaseLayout) {
    setDraft({ ...draft, layout, name: draft.name === t(layoutLabels[draft.layout]) ? t(layoutLabels[layout]) : draft.name });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void props.save({ op: 'put_view', view: { ...draft, name: draft.name.trim(), filter: filterId && filterValue.trim() ? { property: filterId, value: filterValue.trim() } : undefined } });
  }
  return <form onSubmit={submit} className="db-form"><fieldset disabled={props.busy}>
    <label className="field-label" htmlFor={nameId}>{t('Nombre de la vista')}</label>
    <input className="input" id={nameId} required maxLength={160} value={draft.name} autoFocus onChange={e => setDraft({ ...draft, name: e.target.value })} />
    <div className="db-layout-choices" role="group" aria-label={t('Diseño de la vista')}>{layouts.map(layout => {
      const Icon = layoutIcons[layout];
      return <button type="button" key={layout} aria-pressed={draft.layout === layout} onClick={() => selectLayout(layout)}><Icon size={15} />{t(layoutLabels[layout])}</button>;
    })}</div>
    {['table', 'board', 'dashboard'].includes(draft.layout) && <Field label={t('Agrupar por')}><select className="input" value={draft.groupBy ?? ''} onChange={e => setDraft({ ...draft, groupBy: e.target.value || undefined })}>
      <option value="">{t(draft.layout === 'table' ? 'Sin agrupar' : 'Automático')}</option>{options(properties)}</select></Field>}
    {(draft.layout === 'calendar' || draft.layout === 'timeline') && <Field label={t('Propiedad de fecha')}><select className="input" value={draft.dateBy ?? ''} onChange={e => setDraft({ ...draft, dateBy: e.target.value || undefined })}>
      <option value="">{t(properties.some(p => p.type === 'date') ? 'Automático' : 'Crear propiedad de fecha')}</option>{options(properties.filter(p => p.type === 'date'))}</select></Field>}
    {draft.layout === 'timeline' && <Field label={t('Fecha de fin')}><select className="input" value={draft.endDateBy ?? ''} onChange={e => setDraft({ ...draft, endDateBy: e.target.value || undefined })}>
      <option value="">{t('Solo fecha de inicio')}</option>{options(properties.filter(p => p.type === 'date'))}</select></Field>}
    {draft.layout === 'table' && <Field label={t('Título de la primera columna')}>
      <input className="input" maxLength={160} value={draft.titleLabel ?? ''} placeholder={t('Nombre')} onChange={e => setDraft({ ...draft, titleLabel: e.target.value || undefined })} />
    </Field>}
    {draft.layout === 'table' && properties.length > 0 && <details className="db-visible">
      <summary>{t('Propiedades visibles')}</summary>
      {properties.map(p => <label className="db-check" key={p.id}>
        <input type="checkbox" checked={!draft.hidden?.includes(p.id)} onChange={event => {
          const hidden = event.target.checked ? draft.hidden?.filter(id => id !== p.id) : [...(draft.hidden ?? []), p.id];
          setDraft({ ...draft, hidden: hidden?.length ? hidden : undefined });
        }} />{db.source === 'tasks' ? t(p.name) : p.name}</label>)}
    </details>}
    <div className="db-pair"><Field label={t('Filtrar por')}><select className="input" value={filterId} onChange={e => { setFilterId(e.target.value); setFilterValue(''); }}>
      <option value="">{t('Sin filtro')}</option>{options()}</select></Field>
      {filterId && <Field label={t('Valor del filtro')}>{filter?.options || filter?.type === 'checkbox' ? <select className="input" required value={filterValue} onChange={e => setFilterValue(e.target.value)}>
        <option value="">—</option>{(filter.options ?? ['true', 'false']).map(opt => <option key={opt} value={opt}>{filter.type === 'checkbox' ? t(opt === 'true' ? 'Sí' : 'No') : optionLabel(db.source, filterId, opt, t)}</option>)}</select>
        : <input className="input" type={filter?.type === 'date' ? 'date' : 'text'} required maxLength={500} value={filterValue} onChange={e => setFilterValue(e.target.value)} />}</Field>}</div>
    <FilterClauses clauses={draft.filters ?? []} fields={properties} change={filters => setDraft({ ...draft, filters })} />
    {draft.layout === 'dashboard' && <fieldset><legend>{t('Medida de la gráfica')}</legend><MeasureFields measure={draft.measure ?? { operation: 'count' }} fields={properties} onChange={measure => setDraft({ ...draft, measure })} />
      <Field label={t('Unidad')}><input className="input" maxLength={24} value={draft.measure?.unit ?? ''} onChange={e => setDraft({ ...draft, measure: { operation: 'count', ...draft.measure, unit: e.target.value } })} /></Field>
      {([['hideZero','Ocultar grupos con valor cero'], ['hideUnclassified','Ocultar registros sin clasificar'], ['sortByValue','Ordenar por importe']] as const).map(([key, label]) => <label key={key} className="db-check"><input type="checkbox" checked={!!draft.measure?.[key]} onChange={e => setDraft({ ...draft, measure: { operation: 'count', ...draft.measure, [key]: e.target.checked } })} />{t(label)}</label>)}</fieldset>}
    <div className="db-pair"><Field label={t('Ordenar por')}><select className="input" value={draft.sort?.property ?? ''} onChange={e => setDraft({ ...draft, sort: e.target.value ? { property: e.target.value, direction: draft.sort?.direction ?? 'asc' } : undefined })}>
      <option value="">{t('Orden de creación')}</option>{options()}</select></Field>
      {draft.sort && <Field label={t('Dirección del orden')}><select className="input" value={draft.sort.direction} onChange={e => setDraft({ ...draft, sort: { property: draft.sort!.property, direction: e.target.value as 'asc' | 'desc' } })}>
        <option value="asc">{t('Ascendente')}</option><option value="desc">{t('Descendente')}</option></select></Field>}</div>
  </fieldset><Actions {...props} remove={view && db.views.length > 1 ? () => void props.save({ op: 'remove_view', id: view.id }) : undefined} /></form>;
}

export function DatabaseDialog({ db, hash, panel, documentId, blockId, editable, close, saved, projection, restoreFocus, recordUrl, fullRecord, toggleRecordMode }: {
  db: PageDatabase; hash: string; panel: DatabasePanel; documentId: string; blockId: string; editable: boolean;
  fullRecord?: boolean; toggleRecordMode?: () => void; projection?: DatabaseProjection; restoreFocus?: HTMLElement | null; recordUrl?: string;
  close: () => void; saved: (change: DatabaseChange) => void;
}) {
  const t = useT(), [busy, setBusy] = useState(false), [error, setError] = useState(''), [name, setName] = useState(db.name);
  const [link, setLink] = useState<LinkedView>(), [copied, setCopied] = useState(false);
  const pending = useRef(false), write = useDatabaseWrite(documentId, blockId);
  async function save(change: DatabaseChange) {
    if (!editable || pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const needsDate = change.op === 'put_view' && ['calendar', 'timeline'].includes(change.view.layout)
        && !databaseProperties(db).some(p => p.type === 'date');
      if (needsDate) {
        const id = newFieldId;
        await write(hash, [{ op: 'put_property', property: { id, type: 'date', name: t('Fecha') } }, change]);
      } else await write(hash, change);
      saved(change);
    } catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }
  const props = { save, busy, editable, close };
  const [newFieldId] = useState(() => crypto.randomUUID());
  const title = panel.kind === 'group' ? 'Añadir grupo' : panel.kind === 'template' ? 'Plantilla de registro' : panel.kind === 'link' ? 'Enlazar una vista existente' : panel.kind === 'row' ? panel.row ? 'Detalle del registro' : 'Nuevo registro'
    : panel.kind === 'view' ? panel.view ? 'Configurar vista' : 'Añadir vista'
    : panel.property ? 'Editar propiedad' : 'Añadir propiedad';
  return <Dialog open onOpenChange={open => { if (!open && !pending.current) close(); }} title={t(title)} className={'database-dialog' + (panel.kind === 'row' ? ' db-record-sheet' + (fullRecord ? ' db-full-record' : '') : '')} onCloseAutoFocus={event => { if (restoreFocus?.isConnected) { event.preventDefault(); restoreFocus.focus({ preventScroll: true }); } }}>
    {toggleRecordMode && <button className="db-copy-link" type="button" onClick={toggleRecordMode}>{t(fullRecord ? 'Volver a la ficha lateral' : 'Abrir a pantalla completa')}</button>}
    {recordUrl && <button type="button" className="db-copy-link" onClick={async () => { try { await navigator.clipboard.writeText(new URL(recordUrl, location.origin).href); setCopied(true); } catch { setError(t('No se pudo copiar el enlace.')); } }}><Link2 size={13}/>{t(copied ? 'Enlace copiado' : 'Copiar enlace al registro')}</button>}
    {panel.kind === 'template' && <RowForm {...props} db={db} documentId={documentId} template={panel.template} templateMode />}
    {panel.kind === 'link' && <form className="db-form" onSubmit={e => { e.preventDefault(); if (link) void save({ op: 'set_link', link, name: name || undefined }); }}>
      <SourcePicker views onSelect={(target, source) => { setLink(target); if (source && target) setName(source.database.views.find(v => v.id === target.viewId)?.name ?? source.database.name); }} />
      <div className="dialog-actions"><Button variant="ghost" disabled={busy} onClick={close}>{t('Cancelar')}</Button><Button type="submit" disabled={busy || !link}>{t('Insertar vista')}</Button></div>
    </form>}
    {panel.kind === 'row' && <RowForm {...props} db={db} documentId={documentId} row={panel.row} seed={panel.seed} field={panel.field} projection={projection} />}
    {panel.kind === 'group' && <form className="db-form" onSubmit={e => {
      e.preventDefault();
      const group = String(new FormData(e.currentTarget).get('group') ?? '').trim();
      if (!group) return;
      const field = panel.property ?? { id: newFieldId, type: 'select', name: t('Grupo') };
      if (field.options?.includes(group)) { setError(t('Ya existe un grupo con ese nombre.')); return; }
      void save({ op: 'put_property', property: { ...field, options: [...(field.options ?? []), group] } });
    }}>
      <Field label={t('Nombre del grupo')}><input className="input" name="group" required maxLength={160} autoFocus /></Field>
      <Actions {...props} />
    </form>}
    {panel.kind === 'property' && <PropertyForm {...props} property={panel.property} db={db} target={{ documentId, blockId }} />}
    {panel.kind === 'view' && <ViewForm {...props} db={db} view={panel.view} />}
    {error && <p role="alert" className="form-error">{error}</p>}
  </Dialog>;
}
