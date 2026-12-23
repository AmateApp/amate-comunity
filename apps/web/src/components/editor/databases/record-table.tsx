'use client';

import { useRef, useState, type FormEvent } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { ArrowDown, ArrowUp, Check, ExternalLink, FileText, Pencil, Plus, X } from 'lucide-react';
import { isComputed, type DatabaseProperty, type DatabaseRow, type DatabaseValue, type DatabaseView, type PageDatabase } from '@amate/editor';
import { useT } from '@/i18n/client';
import { MultiChoice, optionLabel, propertyIcons } from './database-forms';
import type { Display, EditCells, OpenRow, RowGroup } from './database-views';

export type TableActions = {
  pasteRows?: (text: string) => void;
  createRow?: () => { initial: string; save: (title: string) => Promise<void> };
  changeView?: (view: DatabaseView) => Promise<void>;
  addProperty?: () => void;
  editProperty?: (p: DatabaseProperty) => void;
};
export type TableEntry = { row: DatabaseRow; group?: RowGroup };
type CellDraft = { row: string; group?: string; field: DatabaseProperty; initial?: DatabaseValue; save: NonNullable<ReturnType<EditCells>> };
function ColumnHeader({ property, columns, label, view, changeView, editProperty }: TableActions & {
  property?: DatabaseProperty; columns?: DatabaseProperty[]; label: string; view: DatabaseView;
}) {
  const t = useT();
  const drag = useRef<{ start: number; width: number } | null>(null);
  const id = property?.id ?? 'title', Icon = property && propertyIcons[property.type];
  const position = columns?.findIndex(p => p.id === id) ?? -1;
  function move(offset: number) {
    if (!columns || position < 0) return;
    const order = columns.map(p => p.id);
    order.splice(position, 1);
    order.splice(position + offset, 0, id);
    void changeView?.({ ...view, columnOrder: [...order, ...(view.hidden ?? [])] });
  }
  const direction = view.sort?.property === id ? view.sort.direction : undefined;
  const name = <>{Icon ? <Icon size={15} /> : <span aria-hidden="true" className="db-aa" data-reading-control="">Aa</span>}{label}
    {direction === 'asc' ? <ArrowUp size={13} /> : direction && <ArrowDown size={13} />}</>;
  const resize = (width: number) => changeView?.({ ...view, widths: { ...view.widths, [id]: Math.max(100, Math.min(800, Math.round(width))) } });
  return <th scope="col" aria-sort={direction && (direction === 'asc' ? 'ascending' : 'descending')}
    style={{ width: view.widths?.[id] }} className={property ? 'db-property-column' : 'db-title-column'}>
    {!changeView ? <span>{name}</span> : <>
      <Menu.Root>
        <Menu.Trigger>{name}</Menu.Trigger>
        <Menu.Portal><Menu.Content align="start" className="dropdown-content" collisionPadding={8}>
          {property && editProperty && <Menu.Item className="dropdown-item" onSelect={() => editProperty(property)}>{t('Editar propiedad')}</Menu.Item>}
          {(['asc', 'desc'] as const).map(order => <Menu.Item key={order} className="dropdown-item" onSelect={() => void changeView({ ...view, sort: { property: id, direction: order } })}>
            {t(order === 'asc' ? 'Orden ascendente' : 'Orden descendente')}</Menu.Item>)}
          {direction && <Menu.Item className="dropdown-item" onSelect={() => void changeView({ ...view, sort: undefined })}>{t('Quitar orden')}</Menu.Item>}
          {position > 0 && <Menu.Item className="dropdown-item" onSelect={() => move(-1)}>{t('Mover a la izquierda')}</Menu.Item>}
          {position >= 0 && position + 1 < columns!.length && <Menu.Item className="dropdown-item" onSelect={() => move(1)}>{t('Mover a la derecha')}</Menu.Item>}
          {property && <Menu.Item className="dropdown-item" onSelect={() => void changeView({ ...view, hidden: [...(view.hidden ?? []), id] })}>{t('Ocultar en esta vista')}</Menu.Item>}
          {view.widths?.[id] && <Menu.Item className="dropdown-item" onSelect={() => {
            const widths = { ...view.widths }; delete widths[id]; void changeView({ ...view, widths });
          }}>{t('Restablecer ancho')}</Menu.Item>}
        </Menu.Content></Menu.Portal>
      </Menu.Root>
      <div className="db-resize" role="separator" tabIndex={0} aria-label={t('Ajustar ancho de {{name}}', { name: label })}
        aria-orientation="vertical" aria-valuemin={100} aria-valuemax={800} aria-valuenow={view.widths?.[id] ?? (property ? 180 : 280)}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault(); e.stopPropagation();
          void resize(e.currentTarget.parentElement!.offsetWidth + (e.key === 'ArrowLeft' ? -20 : 20));
        }}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { start: e.clientX, width: e.currentTarget.parentElement!.offsetWidth };
        }}
        onPointerMove={e => {
          if (!drag.current) return;
          const { start, width } = drag.current;
          const size = Math.max(100, Math.min(800, width + e.clientX - start));
          e.currentTarget.style.transform = 'translateX(' + (size - width) + 'px)';
        }}
        onLostPointerCapture={e => { drag.current = null; e.currentTarget.style.transform = ''; }}
        onPointerUp={e => { if (drag.current) void resize(drag.current.width + e.clientX - drag.current.start); }} />
    </>}
  </th>;
}

function QuickRow({ create, pasteRows }: { pasteRows: TableActions['pasteRows']; create: NonNullable<TableActions['createRow']> }) {
  const t = useT(), [draft, setDraft] = useState<ReturnType<typeof create>>();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  if (!draft) return <button type="button" className="db-add-row" onClick={() => setDraft(create())}><Plus size={16} />{t('Nueva página')}</button>;
  function close() { if (!busy) { setDraft(undefined); setError(''); } }
  return <form className="db-cell-editor" onSubmit={async event => {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get('title') ?? '').trim();
    if (busy || !title) return;
    setBusy(true); setError('');
    try { await draft.save(title); setDraft(undefined); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <input autoFocus onPaste={event => {
      const text = event.clipboardData.getData('text/plain');
      if (!pasteRows || !/[\t\n]/.test(text.trimEnd())) return;
      event.preventDefault(); event.stopPropagation(); close(); pasteRows(text);
    }} name="title"  aria-label={t('Nombre del registro')} defaultValue={draft.initial} placeholder={t('Nombre')} required maxLength={160} disabled={busy} />
    <button type="submit" aria-label={t('Guardar celda')} disabled={busy}><Check size={14} /></button>
    <button type="button" aria-label={t('Cancelar')} onClick={close} disabled={busy}><X size={14} /></button>
    {error && <small className="form-error" role="alert">{error}</small>}
  </form>;
}

function contact(field: DatabaseProperty, value?: DatabaseValue) {
  if (typeof value !== 'string') return;
  if (field.type === 'url' && /^https?:\/\//i.test(value)) return value;
  if (field.type === 'email') return 'mailto:' + value;
  if (field.type === 'phone') return 'tel:' + value;
}

export function RecordTable({ entries, properties, source, display, propName, openRow, editCells, addProperty, editProperty, view, changeView, createRow, pasteRows }: TableActions & {
  entries: TableEntry[]; properties: DatabaseProperty[]; source: PageDatabase['source']; display: Display; propName: (p: DatabaseProperty) => string;
  openRow: OpenRow; editCells: EditCells; view: DatabaseView;
}) {
  const t = useT(), [draft, setDraft] = useState<CellDraft | null>(null);
  const [error, setError] = useState('');
  const sections = new Map<RowGroup | undefined, DatabaseRow[]>();
  for (const { group, row } of entries) {
    const section = sections.get(group);
    if (section) section.push(row);
    else sections.set(group, [row]);
  }
  function openCell(row: DatabaseRow, field: DatabaseProperty, group?: string) {
    const save = editCells(row);
    if (!save || isComputed(field) || ['people','task','relation'].includes(field.type) || (source === 'tasks' && field.id !== 'status')) {
      openRow(row, field.id); return;
    }
    setError('');
    if (field.type === 'checkbox') {
      void save(field.id, !row.values[field.id]).catch(cause => setError(cause.message));
      return;
    }
    setDraft({ row: row.id, group, field, initial: field.id === 'title' ? row.title : row.values[field.id], save });
  }
  const title = { id: 'title', name: view.titleLabel ?? t('Nombre'), type: 'text' } as const;
  const span = 1 + properties.length + Number(!!addProperty);
  function cell(row: DatabaseRow, field: DatabaseProperty, group?: string) {
    const name = propName(field);
    if (draft?.row === row.id && draft.group === group && draft.field.id === field.id) {
      return <CellEditor draft={draft} source={source} label={name} close={() => setDraft(null)} />;
    }
    if (field.id === 'title') return <div className="db-cell-actions">
      <button type="button" onClick={() => openRow(row, 'title')}><FileText size={14} />{row.title}</button>
      {createRow && <button type="button" className="db-edit-title" aria-label={t('Renombrar {{name}}', { name: row.title })} onClick={() => openCell(row, field, group)}><Pencil size={13} /></button>}
    </div>;
    const value = row.values[field.id], text = display(value, field, row);
    const link = contact(field, value);
    const items = value && typeof value === 'object' && 'choices' in value ? value.choices : [text];
    return <div className="db-cell-actions">
      <button type="button" onClick={() => openCell(row, field, group)} aria-label={name + ' · ' + row.title + ' · ' + text}>
        {field.type === 'checkbox' ? <span className="db-checkbox" data-checked={!!value}>{!!value && <Check size={13} />}<span className="db-check-text">{t(value ? 'Sí' : 'No')}</span></span>
          : items.map(item => item && <span key={item} className={'db-cell cell-' + field.type}>{item}</span>)}
      </button>
      {link && <a data-reading-control="" href={link} target="_blank" rel="noreferrer" aria-label={t('Abrir {{name}}', { name: text })}><ExternalLink size={14} /></a>}
    </div>;
  }
  return <>{error && <small role="alert" className="form-error">{error}</small>}
    <div className="db-table-scroll"><table className="db-table"><thead><tr>
      <ColumnHeader label={title.name} view={view} changeView={changeView} />
      {properties.map(p => <ColumnHeader key={p.id} property={p} columns={properties} label={propName(p)} view={view} changeView={changeView} editProperty={editProperty} />)}
      {addProperty && <th data-reading-control="" className="db-add-column"><button type="button" onClick={addProperty} aria-label={t('Añadir propiedad')} title={t('Añadir propiedad')}><Plus size={16} />{!properties.length && t('Añadir propiedad')}</button></th>}
    </tr></thead>
    {Array.from(sections, ([group, rows]) => <tbody key={group?.key ?? 'ungrouped'}>
      {group && <tr><th scope="rowgroup" colSpan={span}><span>{group.label}</span></th></tr>}
      {rows.map(row => <tr key={row.id}>
        <td>{cell(row, title, group?.key)}</td>
        {properties.map(p => <td key={p.id}>{cell(row, p, group?.key)}</td>)}
        {addProperty && <td />}
      </tr>)}
    </tbody>)}
    {createRow && <tfoot data-reading-control=""><tr><td><QuickRow create={createRow} pasteRows={pasteRows} /></td>
      {properties.map(p => <td key={p.id} />)}<td /></tr>
      {!entries.length && [0, 1].map(i => <tr className="db-guide" aria-hidden="true" key={i}><td />{properties.map(p => <td key={p.id} />)}<td /></tr>)}
    </tfoot>}
    </table></div></>;
}

function CellEditor({ draft, source, label, close }: { draft: CellDraft; source: PageDatabase['source']; label: string; close: () => void }) {
  const t = useT(), [text, setText] = useState(String(draft.initial ?? '')), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [multiple, setMultiple] = useState(draft.initial);
  const { field } = draft;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    const value = field.type === 'multi_select' ? multiple : field.id === 'title' ? text.trim()
      : text === '' ? undefined : field.type === 'number' ? Number(text) : text;
    if (field.id === 'title' && !value) return;
    if (value === draft.initial) { close(); return; }
    pending.current = true; setBusy(true); setError('');
    try { await draft.save(field.id, value); close(); }
    catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }
  return <form className="db-cell-editor" onSubmit={save} onKeyDown={event => {
    if (event.key === 'Escape' && !busy) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    {field.type === 'multi_select' ? <MultiChoice field={field} value={multiple} change={setMultiple} /> : field.options
      ? <select autoFocus aria-label={label} value={text} disabled={busy} onChange={e => setText(e.target.value)}>
        {source === 'records' && <option value="">—</option>}{field.options.map(v => <option key={v} value={v}>{optionLabel(source, field.id, v, t)}</option>)}</select>
      : <input type={field.type === 'phone' ? 'tel' : field.type} required={field.id === 'title'} step={field.type === 'number' ? 'any' : undefined} maxLength={field.id === 'title' ? 160 : 8000} autoFocus aria-label={label} value={text} disabled={busy} onChange={e => setText(e.target.value)} />}
    <button type="submit" aria-label={t('Guardar celda')} disabled={busy}><Check size={14} /></button>
    <button type="button" aria-label={t('Cancelar')} onClick={close} disabled={busy}><X size={14} /></button>
    {error && <small role="alert" className="form-error">{error}</small>}
  </form>;
}
