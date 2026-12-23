'use client';

import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { measureLabels } from './database-fields';
import { taskStatusLabels } from '@/lib/task-types';
import { ChevronLeft, ChevronRight, FileText, Plus } from 'lucide-react';
import { aggregateValues, civilDay, defaultFormats, formatNumber, type DatabaseCells, type DatabaseMeasure, type WorkspaceFormats, cellText, rowsForView, tableColumns, type DatabaseProperty, type DatabaseRow, type DatabaseValue, type DatabaseView, type PageDatabase } from '@amate/editor';
import { useT } from '@/i18n/client';
import { optionLabel } from './database-forms';
import { RecordTable, type TableEntry, type TableActions } from './record-table';

export type OpenRow = (row: DatabaseRow, field?: string) => void;
export type Display = (value: DatabaseValue | undefined, property: DatabaseProperty, row?: DatabaseRow) => string;

function localDay(date: Date) {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
export const dateOfTask = (iso: string) => localDay(new Date(iso));
const dateFormat = (day: string, locale: string) => new Date(day + 'T12:00:00').toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
export type RowGroup = { key: string; label: string; rows: DatabaseRow[]; value?: string };
export type EditCells = (row: DatabaseRow) => ((field: string, value?: DatabaseValue) => Promise<void>) | undefined;
function groupRows(rows: DatabaseRow[], field: DatabaseProperty | undefined, display: Display, empty: string) {
  const groups = new Map<string, RowGroup>();
  function group(key: string, label: string, value?: string) {
    const current = groups.get(key) ?? { key, label, value, rows: [] };
    groups.set(key, current);
    return current;
  }
  for (const option of field?.options ?? []) group('v-' + option, display(option, field!), option);
  for (const row of rows) {
    const cell = field && row.values[field.id];
    if (Array.isArray(cell) && cell.length) {
      for (const person of cell) group('p-' + person.key, person.name).rows.push(row);
    } else if (cell && typeof cell === 'object' && 'choices' in cell && cell.choices.length) {
      for (const option of cell.choices) group('v-' + option, option, option).rows.push(row);
    } else if (field && cell !== undefined && cellText(cell)) {
      group('v-' + cellText(cell), display(cell, field), cellText(cell)).rows.push(row);
    } else group('empty', empty).rows.push(row);
  }
  if (!groups.size) group('empty', empty);
  return [...groups.values()];
}

function RowCard({ row, properties, display, open, notes, drag, endDrag }: { drag?: (event: DragEvent<HTMLButtonElement>) => void; endDrag?: () => void; row: DatabaseRow; properties: DatabaseProperty[]; display: Display; open: OpenRow; notes?: boolean }) {
  return <button className="db-card" type="button" draggable={!!drag} onDragStart={drag} onDragEnd={endDrag} onClick={() => open(row)}>
    <strong>{row.title}</strong>{notes && row.notes && <span className="db-notes">{row.notes}</span>}
    <span className="db-tags">{properties.filter(p => row.values[p.id] !== undefined).slice(0, 4).map(p =>
      <span className={'db-tag tag-' + p.type} title={p.name} key={p.id}>{display(row.values[p.id], p, row)}</span>)}</span>
  </button>;
}

function CalendarView({ dates, open, locale, weekStart, today, create }: { dates: Map<string, DatabaseRow[]>; open: OpenRow; locale: string; weekStart: number; today: string; create?: (date: string) => void }) {
  const t = useT();
  const [month, setMonth] = useState(() => {
    const now = new Date(today + 'T12:00:00');
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const first = new Date(month);
  first.setDate(1 - (month.getDay() - weekStart + 7) % 7);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const count = Math.ceil(((month.getDay() - weekStart + 7) % 7 + last.getDate()) / 7) * 7;
  const shift = (offset: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + offset, 1));

  return <><div className="db-calendar-bar"><strong>{month.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}</strong>
    <span data-reading-control=""><button type="button" onClick={() => shift(-1)} aria-label={t('Mes anterior')}><ChevronLeft size={15} /></button>
      <button type="button" onClick={() => setMonth(new Date(today.slice(0, 7) + '-01T12:00:00'))}>{t('Hoy')}</button>
      <button type="button" onClick={() => shift(1)} aria-label={t('Mes siguiente')}><ChevronRight size={15} /></button></span></div>
    <div className="db-calendar">{Array.from({ length: 7 }, (_, i) => <span className="db-weekday" key={'w' + i}>{new Date(2024, 0, weekStart + i).toLocaleDateString(locale, { weekday: 'short' })}</span>)}
      {Array.from({ length: count }, (_, i) => {
        const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i), day = localDay(date);
        return <div className="db-day" key={day} data-outside={date.getMonth() !== month.getMonth()}><time dateTime={day} data-today={day === today}>{date.getDate()}</time>
          {create && <button className="db-add-day" type="button" aria-label={t('Añadir registro el {{date}}', { date: day })} onClick={() => create(day)}><Plus size={12} /></button>}
          {dates.get(day)?.map(row => <button type="button" key={row.id} title={row.title} onClick={() => open(row)}>{row.title}</button>)}</div>;
      })}</div>
    {!!dates.get('')?.length && <div className="db-undated"><small>{t('Sin fecha')}</small>{dates.get('')!.map(r => <button type="button" key={r.id} onClick={() => open(r)}>{r.title}</button>)}</div>}
  </>;
}

type BoardActions = {
  createInGroup?: (field?: DatabaseProperty, value?: string) => void;
  addGroup?: (field?: DatabaseProperty) => void;
};

function Board({ groups, field, properties, display, open, editCells, createInGroup, addGroup }: BoardActions & {
  groups: RowGroup[]; field?: DatabaseProperty; properties: DatabaseProperty[]; display: Display; open: OpenRow; editCells: EditCells;
}) {
  const t = useT();
  const [over, setOver] = useState<string | null>(null), [error, setError] = useState('');
  const drag = useRef<{ group: string; move: NonNullable<ReturnType<EditCells>> } | null>(null);
  function finish() { drag.current = null; setOver(null); }
  return <><div className="db-board">{groups.map((group, i) => <section className={'db-lane tone-' + i % 4} key={group.key} aria-label={group.label}
    data-drop={group.key === over} onDragOver={event => {
      if (!drag.current || drag.current.group === group.key) return;
      event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setOver(group.key);
    }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); }} onDrop={event => {
      if (!drag.current || !field) return;
      event.preventDefault(); event.stopPropagation();
      const source = drag.current; finish();
      if (source.group !== group.key) void source.move(field.id, group.value).catch(cause => setError(cause.message));
    }}>
    <div className="db-lane-title"><i /><strong>{group.label}</strong><small>{group.rows.length}</small>
      {createInGroup && (!field || field.options) && <button type="button" data-reading-control="" aria-label={t('Nueva página en {{name}}', { name: group.label })}
        onClick={() => createInGroup(field, group.value)}><Plus size={15} /></button>}</div>
    {group.rows.map(row => {
      const move = field?.type === 'select' || field?.type === 'status' ? editCells(row) : undefined;
      return <RowCard key={row.id} row={row} properties={properties} display={display} open={open} endDrag={finish} drag={move && (event => {
        event.stopPropagation(); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-amate-database-row', row.id);
        drag.current = { group: group.key, move }; setError('');
      })} />;
    })}
  </section>)}
    {addGroup && (!field || field.options) && <button type="button" data-reading-control="" className="db-board-add" onClick={() => addGroup(field)}><Plus size={15} />{t('Añadir grupo')}</button>}
  </div>{error && <p className="form-error" role="alert">{error}</p>}</>;
}

function Dashboard({ groups, rows, open, view, properties, formats, cells }: { groups: RowGroup[]; rows: DatabaseRow[]; open: OpenRow; view: DatabaseView; properties: DatabaseProperty[]; formats: WorkspaceFormats; cells: DatabaseCells }) {
  const t = useT(), [selected, setSelected] = useState<string | null>(null), [reveal, setReveal] = useState(false);
  const measure: DatabaseMeasure = view.measure ?? { operation: 'count' };
  const field = properties.find(p => p.id === measure.field);
  function summarize(rows: DatabaseRow[]) {
    const state = measure.field && rows.map(r => cells[r.id]?.[measure.field!]?.state).find(Boolean);
    const contributors = measure.operation === 'sum' || measure.operation === 'average' ? rows.filter(r => typeof r.values[measure.field!] === 'number') : rows;
    const inputs = rows.map(r => r.values[measure.field ?? '']);
    const value = state ? undefined : aggregateValues(measure, inputs);
    return { value, contributors, state };
  }
  const all = groups.map(g => ({ ...g, ...summarize(g.rows) }));
  if (measure.sortByValue) all.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  const bars = all.filter(g => (reveal || !measure.hideZero || (g.value !== 0 && g.rows.length > 0)) && !(measure.hideUnclassified && view.groupBy && g.key === 'empty'));
  const unclassified = measure.hideUnclassified && view.groupBy ? all.find(g => g.key === 'empty' && g.rows.length) : undefined;
  const selectedGroup = all.find(g => g.key === selected);
  const format = ({ value: v, state }: ReturnType<typeof summarize>) => {
    if (state) return t(state === 'unavailable' ? 'Origen no disponible' : 'Revisar referencia');
    if (v === undefined) return '—';
    const number = formatNumber(v, measure.operation === 'percent' ? { format: 'percent' } : measure.operation === 'count' ? {} : field ?? {}, formats);
    return measure.unit && !number.includes(measure.unit) ? number + ' ' + measure.unit : number;
  };
  const min = Math.min(0, ...bars.map(g => g.value ?? 0)), max = Math.max(0, ...bars.map(g => g.value ?? 0)), span = max - min || 1;
  return <div className="db-dashboard"><div className="db-total"><span>{t(measure.operation === 'count' ? 'Registros' : measureLabels[measure.operation])}{field && ' · ' + field.name}</span><strong>{format(summarize(rows))}</strong></div>
    <div className="db-bars">{bars.map((g, i) => <button key={g.key} type="button" aria-expanded={selected === g.key} onClick={() => setSelected(selected === g.key ? null : g.key)}>
      <span>{g.label}</span><span className={'db-bar tone-' + i % 4}><i style={{ marginInlineStart: ((Math.min(0, g.value ?? 0) - min) / span * 100) + '%', width: (Math.abs(g.value ?? 0) / span * 100) + '%' }} /></span><b>{format(g)}</b></button>)}
      {measure.hideZero && all.some(g => !g.rows.length || g.value === 0) && <button type="button" onClick={() => setReveal(!reveal)}>{t(reveal ? 'Ocultar grupos con valor cero' : 'Mostrar grupos ocultos')}</button>}</div>
    {unclassified && <button type="button" aria-expanded={selected === 'empty'} onClick={() => setSelected(selected === 'empty' ? null : 'empty')}>{t('Sin clasificar ({{n}})', { n: unclassified.rows.length })}</button>}
    {selectedGroup && <div className="db-drilldown">{(selectedGroup === unclassified ? selectedGroup.rows : selectedGroup.contributors).map(r => <button key={r.id} type="button" onClick={() => open(r)}><FileText size={14} />{r.title}</button>)}{!selectedGroup.rows.length && t('Sin registros')}</div>}
  </div>;
}

function Timeline({ rows, view, startField, open, locale }: { rows: DatabaseRow[]; view: DatabaseView; startField?: string; open: OpenRow; locale: string }) {
  const t = useT();
  const day = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 86400000;
  const items = rows.map(row => {
    const start = String(startField ? row.values[startField] ?? '' : '');
    const end = String(view.endDateBy ? row.values[view.endDateBy] ?? start : start);
    return { row, start, end: end >= start ? end : start };
  });
  if (!view.sort) items.sort((a, b) => a.start && b.start ? a.start.localeCompare(b.start) : Number(!a.start) - Number(!b.start));
  const dated = items.filter(item => item.start);
  const min = Math.min(...dated.map(item => day(item.start))), max = Math.max(...dated.map(item => day(item.end)));
  const span = max - min + 1;
  const label = (day: string) => dateFormat(day, locale);
  const axis = (day: number) => label(new Date(day * 86400000).toISOString().slice(0, 10));
  return <div className="db-timeline">{!!dated.length && <div className="db-time-axis"><span>{t('Nombre')}</span><div><time>{axis(min)}</time>{max !== min && <time>{axis(max)}</time>}</div></div>}
    {items.map(({ row, start, end }) => <button type="button" key={row.id} onClick={() => open(row)} className="db-time-row">
      <strong>{row.title}</strong>{start ? <span className="db-time-track" title={start === end ? label(start) : label(start) + ' – ' + label(end)}>
        <i style={{ left: ((day(start) - min) / span * 100) + '%', width: ((day(end) - day(start) + 1) / span * 100) + '%' }} />
        <span>{label(start)}{end !== start && ' – ' + label(end)}</span></span> : <small>{t('Sin fecha')}</small>}
    </button>)}</div>;
}

export function DatabaseRows({ rows: all, view, properties, source, openRow, editCells, editProperty, addProperty, formats = defaultFormats, cells = {}, now, createOnDate, query, changeView, createRow, pasteRows, createInGroup, addGroup }: TableActions & BoardActions & {
  formats?: WorkspaceFormats; cells?: DatabaseCells; now: Date; createOnDate?: (date: string) => void;
  rows: DatabaseRow[]; view: DatabaseView; properties: DatabaseProperty[]; source: PageDatabase['source']; openRow: OpenRow; editCells: EditCells;
  query: string;
}) {
  const t = useT();
  const rows = useMemo(() => {
    const visible = rowsForView(all, view, properties, formats, now);
    const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const needle = fold(query.trim());
    return !needle ? visible : visible.filter(row =>
      [row.title, row.notes, ...properties.map(p => optionLabel(source, p.id, cellText(row.values[p.id]), t))]
        .some(value => value && fold(value).includes(needle)));
  }, [all, view, properties, formats, now, query, source, t]);
  const display: Display = (value, property, row) => {
    const detail = row && cells[row.id]?.[property.id];
    if (detail?.state) return t(detail.state === 'unavailable' ? 'Origen no disponible' : 'Revisar referencia');
    if (detail?.task) return detail.task.title + ' · ' + t(taskStatusLabels[detail.task.status as keyof typeof taskStatusLabels]);
    if (typeof value === 'number') return formatNumber(value, property, formats) + (detail?.denominator !== undefined ? ' · ' + t('{{n}} de {{total}}', { n: detail.numerator, total: detail.denominator }) : '');

    if (value === undefined) return '';
    if (typeof value === 'boolean') return t(value ? 'Sí' : 'No');
    if (property.type === 'date' && typeof value === 'string') return dateFormat(value, formats.locale);
    return optionLabel(source, property.id, cellText(value), t);
  };
  const propName = (p: DatabaseProperty) => (source === 'tasks' ? t(p.name) : p.name) + (p.format === 'currency' && (p.currency || formats.currency) ? ' · ' + (p.currency ?? formats.currency) : '');
  const empty = <p className="db-empty">{t(query.trim() ? 'Sin resultados' : view.filter || view.filters?.length ? 'Ningún registro coincide con el filtro.' : 'Aún no hay registros.')}</p>;
  if (view.layout === 'table') {
    const field = properties.find(p => p.id === view.groupBy);
    const entries: TableEntry[] = field
      ? groupRows(rows, field, display, t('Sin grupo')).flatMap(group => group.rows.map(row => ({ row, group })))
      : rows.map(row => ({ row }));
    return <RecordPages key={view.id} rows={entries}>{page => <><RecordTable entries={page} properties={tableColumns(properties, view)}
      view={view} changeView={changeView} createRow={createRow} pasteRows={pasteRows} source={source}
      display={display} propName={propName} openRow={openRow} editCells={editCells} addProperty={addProperty} editProperty={editProperty} />{!rows.length && (!createRow || !!view.filter || !!view.filters?.length || !!query.trim()) && empty}</>}</RecordPages>;
  }
  if (view.layout === 'board' || view.layout === 'dashboard') {
    const field = properties.find(p => p.id === view.groupBy) ?? properties.find(p => p.type === 'select' || p.type === 'status') ?? properties[0];
    const groups = groupRows(rows, field, display, t('Sin grupo'));
    if (view.layout === 'dashboard') return <Dashboard groups={groups} rows={rows} open={openRow} view={view} properties={properties} formats={formats} cells={cells} />;
    return <Board groups={groups} field={field} createInGroup={createInGroup} addGroup={addGroup} properties={properties.filter(p => p.id !== field?.id)} display={display} open={openRow} editCells={editCells} />;
  }
  if (view.layout === 'calendar' || view.layout === 'timeline') {
    const field = properties.find(p => p.id === view.dateBy) ?? properties.find(p => p.type === 'date');
    if (view.layout === 'timeline') return rows.length ? <Timeline rows={rows} view={view} startField={field?.id} open={openRow} locale={formats.locale} /> : empty;
    const dates = new Map<string, DatabaseRow[]>();
    for (const r of rows) {
      const day = field ? String(r.values[field.id] ?? '') : '';
      const items = dates.get(day) ?? []; items.push(r); dates.set(day, items);
    }
    return <CalendarView dates={dates} open={openRow} locale={formats.locale} weekStart={formats.weekStart} today={civilDay(now, formats.timeZone)} create={field ? createOnDate : undefined} />;
  }
  if (!rows.length) return empty;
  return <RecordPages key={view.id} rows={rows}>{page => <div className={'db-records db-' + view.layout}>{page.map(r => <RowCard key={r.id} row={r} properties={properties} display={display} open={openRow} notes={view.layout !== 'list'} />)}</div>}</RecordPages>;
}


function RecordPages<T>({ rows, children }: { rows: T[]; children: (rows: T[]) => ReactNode }) {
  const t = useT(), [page, setPage] = useState(0);
  const size = 50, pages = Math.ceil(rows.length / size), current = Math.max(0, Math.min(page, pages - 1));
  return <>{children(pages <= 1 ? rows : rows.slice(current * size, (current + 1) * size))}
    {pages > 1 && <div className="db-pagination" data-reading-control=""><button type="button" disabled={!current} onClick={() => setPage(current - 1)} aria-label={t('Página anterior')}><ChevronLeft size={15} /></button>
      {t('Página {{page}} de {{total}}', { page: current + 1, total: pages })}
      <button type="button" disabled={current === pages - 1} onClick={() => setPage(current + 1)} aria-label={t('Página siguiente')}><ChevronRight size={15} /></button></div>}
  </>;
}
