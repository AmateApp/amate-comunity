'use client';

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { ChevronDown, Columns3, Expand, Filter, Link2, ListFilter, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { calculateDatabase, civilDay, recordFromTemplate, recordPath, type DatabaseProjection, DocumentDatabase, databaseHash, databaseProperties, decodeDatabase, type DatabaseRow, type DatabaseValue, type PageDatabase } from '@amate/editor';
import { useT } from '@/i18n/client';
import { useTranslation } from 'react-i18next';
import { TaskContext } from '@/components/tasks/task-context';
import { DatabaseDialog, optionLabel, type DatabasePanel } from './database-forms';
import { ImportTable } from './import-table';
import { DatabaseRows } from './database-views';
import { useDatabaseWrite } from './database-mutation';
import { layoutIcons } from './layouts';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { projectionUrl, useDatabaseWorkspace, useProjection } from './database-context';
import { periodLabels } from './database-fields';
import { NavigationBadge } from '@/components/workspace/navigation-badge';
import { taskLink } from '@/lib/task-types';
import { request } from '@/components/workspace/types';
import { Dialog } from '@/components/ui/dialog';
import './database.css';

function DatabaseNode({ editor, node, extension }: NodeViewProps) {
  const documentId: string = extension.options.documentId;
  const db = useMemo(() => decodeDatabase(node.attrs.spec), [node.attrs.spec]);
  return <NodeViewWrapper data-block-id={node.attrs.blockId} contentEditable={false}>
    <DatabaseContent db={db} spec={node.attrs.spec} documentId={documentId} blockId={node.attrs.blockId} editable={editor.isEditable && !!documentId} />
  </NodeViewWrapper>;
}

function subscribeUrl(notify: () => void) {
  window.addEventListener('popstate', notify); window.addEventListener('amate-view', notify);
  return () => { window.removeEventListener('popstate', notify); window.removeEventListener('amate-view', notify); };
}
const currentQuery = () => window.location.search;
const emptyQuery = () => '';
export function DatabaseContent({ db: host, spec = '', documentId: hostDocument = '', blockId: hostBlock = '', editable: hostEditable = false }: {
  db: PageDatabase; spec?: string; documentId?: string; blockId?: string; editable?: boolean;
}) {
  const t = useT(), taskContext = useContext(TaskContext);
  const { workspace, documents, formats: configuredFormats } = useDatabaseWorkspace();
  const { i18n } = useTranslation();
  const formats = useMemo(() => workspace ? configuredFormats : { ...configuredFormats, locale: i18n.language }, [configuredFormats, workspace, i18n.language]);
  const external = !!host.link || host.properties.some(p => p.relation || p.type === 'task');
  const remote = useProjection(hostDocument && external ? projectionUrl({ documentId: hostDocument, blockId: hostBlock }) + '?display=1' : '', true, spec);
  const local = useMemo(() => {
    const source = { database: host, documentId: hostDocument, blockId: hostBlock, canEdit: hostEditable, hash: databaseHash(spec) };
    const derived = calculateDatabase(source, new Map([[hostDocument + '/' + hostBlock, source]]), formats);
    return { ...source, ...derived, workspaceId: workspace, formats };
  }, [host, hostDocument, hostBlock, hostEditable, spec, workspace, formats]);
  const projection: DatabaseProjection = remote?.data ?? local;
  const { database: db, documentId, blockId, hash } = projection;
  const editable = host.link ? !!remote?.data?.canEdit : hostEditable;
  const tasks = db.source === 'tasks';
  const [selected, setSelected] = useState('');
  const search = useSyncExternalStore(subscribeUrl, currentQuery, emptyQuery);
  const query = new URLSearchParams(search);
  const anchored = !!hostBlock && query.get('db') === hostBlock && query.get('document') === hostDocument;
  const view = db.views.find(v => v.id === (anchored ? query.get('dbView') ?? selected : selected)) ?? db.views.find(v => v.id === projection.viewId) ?? db.views[0]!;
  const recordId = anchored ? query.get('record') : null;
  const fullRecord = !!recordId && query.get('recordMode') === 'page';
  const propertyId = anchored ? query.get('property') : null, templateId = anchored ? query.get('template') : null;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!view.filters?.some(c => c.operator === 'period') && view.layout !== 'calendar') return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const time = new Date(); setNow(current => civilDay(current, formats.timeZone) === civilDay(time, formats.timeZone) ? current : time);
      // Civil day transitions occur at a minute boundary in current IANA zones.
      clearTimeout(timer); timer = setTimeout(refresh, 60_000 - time.getTime() % 60_000);
    };
    refresh(); window.addEventListener('focus', refresh);
    return () => { clearTimeout(timer); window.removeEventListener('focus', refresh); };
  }, [view, formats.timeZone]);
  const setAddress = useCallback((viewId: string, rowId?: string, push = false) => {
    if (!hostDocument || !hostBlock) return;
    const url = new URL(location.href);
    url.searchParams.delete('property'); url.searchParams.delete('template');
    url.searchParams.set('db', hostBlock); url.searchParams.set('dbView', viewId);
    if (rowId) url.searchParams.set('record', rowId); else { url.searchParams.delete('record'); url.searchParams.delete('recordMode'); }
    window.history[push ? 'pushState' : 'replaceState'](null, '', url); window.dispatchEvent(new Event('amate-view'));
  }, [hostDocument, hostBlock]);
  const [dialog, setDialog] = useState<{ panel: DatabasePanel; original: PageDatabase; hash: string } | null>(null);
  const [importing, setImporting] = useState<{ db: PageDatabase; view: typeof view; hash: string; text: string }>();
  const [expanded, setExpanded] = useState(false);
  const [term, setTerm] = useState<string | null>(null);
  const [notice, setNotice] = useState(''), [embed, setEmbed] = useState(false);
  const section = useRef<HTMLElement>(null), opener = useRef<HTMLElement | null>(null);
  const scrolled = useRef(false), pushedRow = useRef('');
  const write = useDatabaseWrite(documentId, blockId);
  const rawRows = useMemo(() => new Map(db.rows.map(row => [row.id, row])), [db.rows]);
  useEffect(() => {
    if (anchored && !scrolled.current) { section.current?.scrollIntoView({ block: 'nearest' }); scrolled.current = true; }
    if (!anchored) scrolled.current = false;
  }, [anchored]);
  useEffect(() => {
    const property = propertyId && db.properties.find(p => p.id === propertyId), template = templateId && db.templates?.find(p => p.id === templateId);
    if (property && editable) setDialog(current => current?.panel.kind === 'property' ? current : { panel: { kind: 'property', property }, original: db, hash });
    else if (template && editable) setDialog(current => current?.panel.kind === 'template' ? current : { panel: { kind: 'template', template }, original: db, hash });
    else if (recordId && rawRows.has(recordId)) {
      setDialog(current => current?.panel.kind === 'row' && current.panel.row?.id === recordId ? current : { panel: { kind: 'row', row: rawRows.get(recordId) }, original: db, hash });
    } else setDialog(current => current?.panel.kind === 'row' && current.panel.row ? null : current);
  }, [recordId, propertyId, templateId, editable, rawRows, db, hash]);
  function editCells(row: DatabaseRow) {
    if (tasks) {
      if (host.link) {
        const revision = projection.cells[row.id]?.status?.taskStatusRevision;
        if (revision === undefined) return;
        return async (field: string, value?: DatabaseValue) => {
          if (field !== 'status' || !['todo', 'in_progress', 'done'].includes(String(value))) return;
          await request('/api/documents/' + documentId + '/tasks/' + row.id, { method: 'PATCH', body: JSON.stringify({ status: value, expectedRevision: revision }) });
          window.dispatchEvent(new Event('amate-database'));
        };
      }
      const task = taskContext?.tasks.find(task => task.id === row.id);
      if (!taskContext || !task?.canChangeStatus) return;
      return async (field: string, value?: DatabaseValue) => {
        if (field === 'status' && (value === 'todo' || value === 'in_progress' || value === 'done')) await taskContext.changeStatus(task, value);
      };
    }
    if (!editable) return;
    return async (field: string, value?: DatabaseValue) => {
      const original = rawRows.get(row.id);
      if (!original) return;
      if (field === 'title' && typeof value === 'string') {
        await write(hash, { op: 'put_row', row: { ...original, title: value } });
        return;
      }
      const values = { ...original.values };
      if (value === undefined) delete values[field]; else values[field] = value;
      await write(hash, { op: 'put_row', row: { ...original, values } });
    };
  }
  const rows = useMemo(() => {
    if (!tasks || host.link) return projection.rows;
    if (!documentId || !taskContext) return [];
    return taskContext.tasks.filter(task => task.blockId === blockId).map((task): DatabaseRow => ({
      id: task.id, title: task.title, values: { status: task.status, assignees: task.assignees, ...(task.dueAt && { due: civilDay(new Date(task.dueAt), formats.timeZone) }) },
    })).reverse();
  }, [tasks, host.link, projection.rows, documentId, taskContext, blockId, formats.timeZone]);
  function panel(panel: DatabasePanel) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog({ panel, original: db, hash });
  }
  function openRow(row: DatabaseRow, field?: string) {
    if (tasks) {
      if (host.link) location.assign(taskLink(workspace, documentId, row.id)); else taskContext?.open(row.id);
    } else {
      panel({ kind: 'row', row: rawRows.get(row.id) ?? row, field });
      pushedRow.current = row.id; setAddress(view.id, row.id, true);
    }
  }
  function seedRow(templateId = db.defaultTemplate, day?: string) {
    const template = db.templates?.find(tp => tp.id === templateId);
    const dateId = view.dateBy ?? db.properties.find(p => p.type === 'date')?.id;
    const seed = recordFromTemplate(template, day ? dateId : undefined, day ?? civilDay(now, formats.timeZone));
    for (const clause of [...(view.filters ?? []), ...(view.filter ? [{ ...view.filter, operator: 'is' }] : [])]) {
      const field = db.properties.find(p => p.id === clause.property);
      if (clause.operator !== 'is' || !field || !clause.value || seed.values[field.id] !== undefined) continue;
      if (field.options?.includes(clause.value)) seed.values[field.id] = field.type === 'multi_select' ? { choices: [clause.value] } : clause.value;
      else if (field.type === 'checkbox' && ['true','false'].includes(clause.value)) seed.values[field.id] = clause.value === 'true';
    }
    return seed;
  }
  function newRow(templateId = db.defaultTemplate, day?: string) {
    panel({ kind: 'row', seed: seedRow(templateId, day) });
  }
  function close() {
    if (recordId && pushedRow.current === recordId) { pushedRow.current = ''; window.history.back(); }
    else if (recordId || propertyId || templateId) setAddress(view.id);
    setDialog(null);
  }
  function toggleRecordMode() {
    const url = new URL(location.href);
    if (fullRecord) url.searchParams.delete('recordMode'); else url.searchParams.set('recordMode', 'page');
    history.replaceState(null, '', url); window.dispatchEvent(new Event('amate-view'));
  }
  function choose(id: string) { setSelected(id); setAddress(id); }
  async function copyView() {
    try { await navigator.clipboard.writeText(new URL(recordPath(workspace, { documentId, blockId }, view.id), location.origin).href); setNotice(t('Enlace copiado')); }
    catch { setNotice(t('No se pudo copiar el enlace.')); }
  }
  async function changeView(next: typeof view) {
    try { setNotice(''); await write(hash, { op: 'put_view', view: next }); }
    catch (error) { setNotice((error as Error).message); }
  }
  if (host.awaitingSource) return <section className="page-database" role="region" aria-label={t('Vista enlazada')}>
    <div className="db-name"><Link2 size={17}/><strong>{t('Vista enlazada')}</strong></div>
    {editable ? <button className="db-new" type="button" onClick={() => panel({ kind: 'link' })}>{t('Elegir la vista de origen')}</button> : <small>{t('Pendiente de elegir origen')}</small>}
    {dialog && <DatabaseDialog db={host} hash={dialog.hash} panel={dialog.panel} editable={editable} blockId={blockId} documentId={documentId} close={close} saved={close} restoreFocus={opener.current} />}
  </section>;
  if (host.link && !remote?.data) return <section className="page-database db-empty" role="status">{t(remote?.error || !hostDocument ? 'Origen no disponible' : 'Cargando vista enlazada…')}</section>;
  const name = host.link ? host.name : db.name;
  const canCreate = editable && (!tasks || !host.link);
  const addView = editable && <button className="db-settings" type="button" aria-label={t('Añadir vista')} title={t('Añadir vista')} onClick={() => panel({ kind: 'view' })}><Plus size={16} /></button>;
  const content = <section ref={section} className="page-database" role="region" aria-label={name} contentEditable={false}>
    <div className="db-heading">
      <div className="db-name">
        {host.link ? <a href={recordPath(workspace, { documentId, blockId }, view.id)}><Link2 size={17} />{name}<NavigationBadge label={projection.navigationLabel} /></a>
          : editable ? <DatabaseName name={name} placeholder={!db.rows.length && name === t('Nueva base de datos')}
            rename={async next => { await write(hash, { op: 'rename', name: next }); }} />
            : <strong>{name}</strong>}
      </div>
      <div className="db-heading-tools" data-reading-control="">
        {db.views.length === 1 && addView}
        {editable && !tasks && view.layout !== 'table' && <button className="db-settings" type="button" aria-label={t('Añadir propiedad')} title={t('Añadir propiedad')} onClick={() => panel({ kind: 'property' })}><Columns3 size={16} /></button>}
        {(!!rows.length || term !== null) && <button type="button" className="db-settings" aria-label={t('Buscar registros')} aria-pressed={term !== null} title={t('Buscar registros')} onClick={() => setTerm(term === null ? '' : null)}><Search size={16} /></button>}
        {!expanded && <button className="db-settings" type="button" aria-label={t('Ampliar base de datos')} title={t('Ampliar base de datos')} onClick={() => setExpanded(true)}><Expand size={16} /></button>}
        {editable && <button className="db-settings" type="button" aria-label={t('Configurar vista')} title={t('Configurar vista')} onClick={() => panel({ kind: 'view', view })}><SlidersHorizontal size={16} /></button>}
        {canCreate && <button type="button" className="db-new" aria-label={t(tasks ? 'Nueva tarea' : 'Nuevo registro')} onClick={() => tasks
          ? taskContext?.create({ title: '', blockId }) : newRow()}>{t(tasks ? 'Nueva tarea' : 'Nuevo')}</button>}
        {hostDocument && <Menu.Root><Menu.Trigger aria-label={t('Opciones de la base')} className={canCreate ? 'db-more' : 'db-settings'}><ChevronDown size={15}/></Menu.Trigger>
        <Menu.Portal><Menu.Content className="dropdown-content" align="end">
          {editable && !tasks && <><Menu.Item className="dropdown-item" onSelect={() => newRow('')}>{t('Registro vacío')}</Menu.Item>
            {db.templates?.map(tp => <Menu.Item className="dropdown-item" key={tp.id} onSelect={() => newRow(tp.id)}>{tp.name}{db.defaultTemplate === tp.id && ' ✓'}</Menu.Item>)}
            {view.layout === 'table' && <Menu.Item className="dropdown-item" onSelect={() => setImporting({ db, view, hash, text: '' })}>{t('Importar datos')}</Menu.Item>}
            <Menu.Item className="dropdown-item" onSelect={() => panel({ kind: 'template' })}>{t('Nueva plantilla')}</Menu.Item>
            {db.templates?.map(tp => <Menu.Item className="dropdown-item" key={'edit-' + tp.id} onSelect={() => panel({ kind: 'template', template: tp })}>{t('Editar {{name}}', { name: tp.name })}</Menu.Item>)}</>}
          <Menu.Item className="dropdown-item" onSelect={() => void copyView()}>{t('Copiar enlace a esta vista')}</Menu.Item>
          {documents.some(d => d.kind === 'page' && (d.role === 'editor' || d.role === 'admin')) && <Menu.Item className="dropdown-item" onSelect={() => setEmbed(true)}>{t('Insertar esta vista en otra página')}</Menu.Item>}
          {!host.link && editable && !tasks && !db.rows.length && <Menu.Item className="dropdown-item" onSelect={() => panel({ kind: 'link' })}>{t('Enlazar una vista existente')}</Menu.Item>}
        </Menu.Content></Menu.Portal></Menu.Root>}</div></div>
    {notice && <small role="status">{notice}</small>}
    {remote?.error && <p className="form-error" role="alert">{t('Origen no disponible')}</p>}
    {term !== null && <div className="db-search" data-reading-control=""><Search size={15} />
      <input type="search" autoFocus value={term} aria-label={t('Buscar registros')} placeholder={t('Buscar registros')} onChange={e => setTerm(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setTerm(null); } }} />
      <button type="button" aria-label={t('Cerrar búsqueda')} onClick={() => setTerm(null)}><X size={16} /></button>
    </div>}
    {db.views.length > 1 && <div className="db-viewbar" data-reading-control=""><div className="db-tabs" role="group" aria-label={t('Vistas de la base de datos')}>
      {db.views.map(v => { const Icon = layoutIcons[v.layout]; return <button key={v.id} type="button" aria-pressed={v.id === view.id} onClick={() => choose(v.id)}><Icon size={14} />{v.name}</button>; })}
      {addView}</div></div>}
    {(view.filter || view.filters?.length || view.sort) && <div className="db-view-summary">{view.filter && <span><Filter size={12} />{optionText(view.filter.property, db, t)} · {optionLabel(db.source, view.filter.property, view.filter.value, t)}</span>}
      {view.filters?.map((c, i) => <span key={i}><Filter size={12}/>{optionText(c.property, db, t)} · {c.operator === 'period' ? t(periodLabels[c.value as keyof typeof periodLabels]) : (c.operator === 'is_not' ? '≠ ' : '') + (c.value || t(c.operator === 'empty' ? 'Está vacío' : 'Tiene valor'))}</span>)}
      {view.sort && <span><ListFilter size={12} />{optionText(view.sort.property, db, t)} {view.sort.direction === 'asc' ? '↑' : '↓'}</span>}</div>}
    {tasks && !host.link && (!documentId || !taskContext) ? <p className="db-empty">{t('Abre la página para consultar las tareas de este sprint.')}</p>
      : <DatabaseRows now={now} query={term ?? ''} changeView={editable ? changeView : undefined}
        createInGroup={editable && !tasks ? (field, value) => {
          const seed = seedRow();
          if (field && value) seed.values[field.id] = field.type === 'multi_select' ? { choices: [value] } : value;
          else if (field) delete seed.values[field.id];
          panel({ kind: 'row', seed });
        } : undefined}
        addGroup={editable && !tasks ? field => panel({ kind: 'group', property: field }) : undefined}
        pasteRows={editable && !tasks ? text => setImporting({ db, view, hash, text }) : undefined}
        createRow={editable && !tasks ? () => {
          const seed = seedRow();
          return { initial: seed.title, save: async (title: string) => { await write(hash, { op: 'put_row', row: { ...seed, title } }); } };
        } : undefined} formats={formats} cells={projection.cells} createOnDate={editable && !tasks ? day => newRow(db.defaultTemplate, day) : undefined} view={view} properties={databaseProperties(db)} source={db.source} rows={rows} openRow={openRow} editCells={editCells}
        editProperty={editable && !tasks ? property => panel({ kind: 'property', property }) : undefined}
        addProperty={editable && !tasks ? () => panel({ kind: 'property' }) : undefined} />}
    {recordId && !rawRows.has(recordId) && !tasks && (!external || remote?.data) && <small role="status">{t('El registro ya no está disponible.')}</small>}
    {importing && <ImportTable draft={importing} documentId={documentId} blockId={blockId} close={() => setImporting(undefined)} />}
    {embed && <EmbedView documentId={documentId} blockId={blockId} viewId={view.id} name={view.name} close={() => setEmbed(false)} />}
    {dialog && <DatabaseDialog fullRecord={fullRecord} toggleRecordMode={recordId ? toggleRecordMode : undefined} projection={projection} restoreFocus={opener.current} recordUrl={dialog.panel.kind === 'row' && dialog.panel.row && workspace ? recordPath(workspace, { documentId, blockId }, view.id, dialog.panel.row.id) + (fullRecord ? '&recordMode=page' : '') : undefined} db={dialog.original} hash={dialog.hash} panel={dialog.panel} editable={editable} blockId={blockId} documentId={documentId} close={close}
      saved={change => { if (change.op === 'put_view') choose(change.view.id); close(); }} />}
  </section>;
  return expanded ? <Dialog open title={name} className="db-expanded" onOpenChange={setExpanded}>{content}</Dialog> : content;
}

function DatabaseName({ name, placeholder, rename }: { name: string; placeholder: boolean; rename: (value: string) => Promise<void> }) {
  const t = useT();
  const [draft, setDraft] = useState<{ original: string; save: typeof rename }>();
  const [error, setError] = useState(''), pending = useRef(false);
  const label = t('Nombre de la base de datos');
  if (!draft) return <button type="button" data-placeholder={placeholder} title={label}
    onClick={() => setDraft({ original: name, save: rename })}>{name}</button>;
  function close() { setDraft(undefined); setError(''); }
  async function save(value: string) {
    if (pending.current || !draft) return;
    if (!value.trim() || value.trim() === draft.original) { close(); return; }
    pending.current = true;
    try { await draft.save(value.trim()); close(); }
    catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; }
  }
  return <div className="db-rename">
    <input aria-label={label} maxLength={160} defaultValue={draft.original} autoFocus onFocus={event => event.target.select()}
      onBlur={event => void save(event.target.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      }} />
    {error && <small role="alert" className="form-error">{error}</small>}
  </div>;
}

function EmbedView({ documentId, blockId, viewId, name, close }: { documentId: string; blockId: string; viewId: string; name: string; close: () => void }) {
  const t = useT(), { documents } = useDatabaseWorkspace();
  const [page, setPage] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const attempt = useRef<{ page: string; expectedRevision: string; operationId: string } | null>(null);
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }} title={t('Insertar esta vista en otra página')}><form className="db-form" onSubmit={async e => {
    e.preventDefault(); if (busy) return; setBusy(true); setError('');
    try {
      if (attempt.current?.page !== page) {
        const { revision } = await request<{revision: string}>('/api/documents/' + page + '/databases');
        attempt.current = { page, expectedRevision: revision, operationId: crypto.randomUUID() };
      }
      const { operationId, expectedRevision } = attempt.current;
      await request('/api/documents/' + page + '/databases', { method: 'POST', body: JSON.stringify({ name, operationId, expectedRevision, link: { documentId, blockId, viewId } }) }); close();
    } catch (cause) { setError((cause as Error).message); if (/cambi|changed/i.test((cause as Error).message)) attempt.current = null; } finally { setBusy(false); }
  }}><label className="db-field">{t('Página de destino')}<select className="input" required value={page} onChange={e => setPage(e.target.value)}><option value="">—</option>{documents.filter(d => d.kind === 'page' && (d.role === 'editor' || d.role === 'admin')).map(d => <option key={d.id} value={d.id}>{d.title}</option>)}</select></label>
    <button className="button" type="submit" disabled={busy}>{t('Insertar vista')}</button>{error && <p role="alert">{error}</p>}</form></Dialog>;
}

function optionText(id: string, db: PageDatabase, t: (s: string) => string) {
  const name = databaseProperties(db).find(p => p.id === id)?.name;
  return name ? db.source === 'tasks' ? t(name) : name : t('Nombre');
}
export const ClientDatabase = DocumentDatabase.extend<{ documentId: string }>({
  addOptions: () => ({ documentId: '' }),
  addNodeView() { return ReactNodeViewRenderer(DatabaseNode); },
});
