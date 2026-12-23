import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { InvalidMarkdownError } from './errors';

export const DATABASE_LANGUAGE = 'amate-db';
export const layouts = ['table', 'board', 'gallery', 'list', 'feed', 'dashboard', 'calendar', 'timeline'] as const;
export type DatabaseLayout = typeof layouts[number];
export const layoutLabels: Record<DatabaseLayout, string> = {
  table: 'Tabla', board: 'Tablero', gallery: 'Galería', list: 'Lista', feed: 'Novedades',
  dashboard: 'Panel de datos', calendar: 'Calendario', timeline: 'Cronología',
};
export const propertyTypes = ['text', 'number', 'select', 'multi_select', 'status', 'date', 'people', 'checkbox', 'url', 'email', 'phone', 'relation', 'rollup', 'formula', 'task'] as const;
const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).refine(value => !Object.hasOwn(Object.prototype, value) && value !== 'prototype');
const name = z.string().min(1).max(160).refine(value => !!value.trim());
const person = z.strictObject({ key: z.string().min(1).max(2500), kind: z.enum(['human', 'agent']), name: z.string().min(1).max(500) });
export const databaseTarget = z.strictObject({ documentId: z.uuid(), blockId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) });
export const linkedView = databaseTarget.extend({ viewId: key });
export const datePeriods = ['today', 'this_week', 'this_month', 'next_seven_days'] as const;
export const workspaceFormats = z.strictObject({
  locale: z.string().max(48).refine(s => { try { return Intl.DateTimeFormat.supportedLocalesOf(s).length > 0; } catch { return false; } }),
  timeZone: z.string().max(80).refine(s => { try { new Intl.DateTimeFormat('en', { timeZone: s }); return true; } catch { return false; } }),
  weekStart: z.union([z.literal(0), z.literal(1)]), currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  savings: z.enum(['transfer', 'outflow']).optional(),
});
export type WorkspaceFormats = z.infer<typeof workspaceFormats>;
export const defaultFormats: WorkspaceFormats = { locale: 'es', timeZone: 'UTC', weekStart: 1 };
const references = z.strictObject({ records: z.array(key).max(5000).refine(ids => new Set(ids).size === ids.length) });
const value = z.union([z.string().max(8000), z.number(), z.boolean(), z.array(person).max(20), references, z.strictObject({ choices: z.array(name).max(100) })]);
export const aggregates = ['count', 'sum', 'average', 'percent'] as const;
const formula = z.strictObject({ op: z.enum(['sum', 'subtract', 'multiply', 'divide', 'percent_checked', 'weekday', 'if_equal', 'balance']), savings: z.enum(['transfer','outflow']).optional(),
  fields: z.array(key).min(1).max(60), equals: z.string().max(500).optional() });
const format = z.enum(['number', 'currency', 'percent']);
const property = z.strictObject({ id: key, name, type: z.enum(propertyTypes), options: z.array(name).max(100).optional(),
  relation: databaseTarget.extend({ inverseOf: key.optional() }).optional(),
  rollup: z.strictObject({ relation: key, operation: z.enum(aggregates), field: key.optional(), equals: z.string().max(500).optional() }).optional(),
  formula: formula.optional(), format: format.optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(), precision: z.number().int().min(0).max(8).optional(),
});
const recordBlock = z.strictObject({ id: key, type: z.enum(['heading','paragraph','prompt','checkbox']), text: z.string().max(4000),
  answer: z.string().max(8000).optional(), checked: z.boolean().optional() });
const recordBlocks = z.array(recordBlock).max(80).refine(items => new Set(items.map(i => i.id)).size === items.length);
export type RecordBlock = z.infer<typeof recordBlock>;
const row = z.strictObject({ blocks: recordBlocks.optional(), id: key, title: name, notes: z.string().max(16000).optional(), values: z.record(key, value) });
const template = z.strictObject({ blocks: recordBlocks.optional(), id: key, name, title: z.string().max(160).optional(), notes: z.string().max(16000).optional(), values: z.record(key, value), dateProperty: key.optional() });
const filter = z.strictObject({ property: key, value: z.string().min(1).max(500) });
const clause = z.strictObject({ property: key, operator: z.enum(['is', 'is_not', 'period', 'empty', 'not_empty']), value: z.string().max(500).optional() });
const view = z.strictObject({
  id: key, name, layout: z.enum(layouts), filter: filter.optional(), filters: z.array(clause).max(12).optional(),
  sort: z.strictObject({ property: key, direction: z.enum(['asc', 'desc']) }).optional(),
  titleLabel: name.optional(), columnOrder: z.array(key).max(60).optional(),
  hidden: z.array(key).max(60).optional(), widths: z.record(key, z.number().int().min(100).max(800)).optional(),
  groupBy: key.optional(), dateBy: key.optional(), endDateBy: key.optional(),
  measure: z.strictObject({ operation: z.enum(aggregates), field: key.optional(), equals: z.string().max(500).optional(),
    unit: z.string().max(24).optional(), hideZero: z.boolean().optional(), hideUnclassified: z.boolean().optional(), sortByValue: z.boolean().optional() }).optional(),
});
export type DatabaseTarget = z.infer<typeof databaseTarget>;
export type LinkedView = z.infer<typeof linkedView>;
export type DatabaseTemplate = z.infer<typeof template>;
export type DatabaseClause = z.infer<typeof clause>;
export type DatabaseMeasure = NonNullable<z.infer<typeof view>['measure']>;
export type DatabasePerson = z.infer<typeof person>;
export type DatabaseValue = z.infer<typeof value>;
export type DatabaseProperty = z.infer<typeof property>;
export type DatabaseRow = z.infer<typeof row>;
export type DatabaseView = z.infer<typeof view>;

export const taskProperties: DatabaseProperty[] = [
  { id: 'status', name: 'Estado', type: 'select', options: ['todo', 'in_progress', 'done'] },
  { id: 'assignees', name: 'Responsables', type: 'people' },
  { id: 'due', name: 'Vencimiento', type: 'date' },
];
const distinct = (items: string[]) => new Set(items).size === items.length;
function accepts(field: DatabaseProperty, cell: DatabaseValue) {
  switch (field.type) {
    case 'relation': return !field.relation?.inverseOf && typeof cell === 'object' && !Array.isArray(cell) && 'records' in cell;
    case 'task': return typeof cell === 'string' && z.uuid().safeParse(cell).success;
    case 'rollup': case 'formula': return false;
    case 'number': return typeof cell === 'number';
    case 'checkbox': return typeof cell === 'boolean';
    case 'people': return Array.isArray(cell) && distinct(cell.map(item => item.key));
    case 'multi_select': return typeof cell === 'object' && 'choices' in cell && distinct(cell.choices) && cell.choices.every(option => field.options?.includes(option));
    case 'url': return typeof cell === 'string' && z.url({ protocol: /^https?$/ }).safeParse(cell).success;
    case 'email': return typeof cell === 'string' && z.email().safeParse(cell).success;
    case 'phone': return typeof cell === 'string' && /^[+()0-9 .-]{1,80}$/.test(cell) && /\d/.test(cell);
    case 'status': case 'select': return typeof cell === 'string' && field.options?.includes(cell);
    case 'date': return typeof cell === 'string' && z.iso.date().safeParse(cell).success;
    case 'text': return typeof cell === 'string';
  }
}

/** Convert spreadsheet cells consistently for manual imports and agent attachments. */
export function spreadsheetValue(cell: string | number | boolean, field: DatabaseProperty): DatabaseValue | undefined {
  const text = String(cell).trim();
  const match = (candidate: string) => {
    const matches = field.options?.filter(v => v.toLowerCase() === candidate.toLowerCase());
    return matches?.length === 1 ? matches[0] : undefined;
  };
  switch (field.type) {
    case 'text': return String(cell).length <= 8000 ? String(cell) : undefined;
    case 'number':
      if (typeof cell === 'number' || (/^[+-]?\d+(\.\d+)?$/.test(text) && Number.isFinite(Number(text)))) return Number(cell);
      break;
    case 'checkbox':
      if (/^(true|yes|sí|si|1)$/iu.test(text)) return true;
      if (/^(false|no|0)$/iu.test(text)) return false;
      break;
    case 'date': case 'email': case 'phone': case 'url': return accepts(field, text) && text.length <= 8000 ? text : undefined;
    case 'status': case 'select': return match(text);
    case 'multi_select': {
      const single = match(text);
      const choices = single ? [single] : text.split(/[,;\n]/).map(part => match(part.trim()));
      if (choices.every((item): item is string => !!item)) return { choices: [...new Set(choices)] };
      break;
    }
  }
}

export function tableColumns(fields: DatabaseProperty[], view: DatabaseView) {
  const order = new Map(view.columnOrder?.map((id, index) => [id, index]));
  return fields.filter(p => !view.hidden?.includes(p.id))
    .sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
}

export const databaseSchema = z.strictObject({
  version: z.literal(1), name, source: z.enum(['records', 'tasks']),
  link: linkedView.optional(), awaitingSource: z.literal(true).optional(), templates: z.array(template).max(40).optional(), defaultTemplate: key.optional(),
  properties: z.array(property).max(60), views: z.array(view).min(1).max(32), rows: z.array(row).max(5000),
}).superRefine((data, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (data.source === 'tasks' && (data.properties.length || data.rows.length)) fail('Las tareas se gestionan desde las tareas de la página.');
  const properties = data.source === 'tasks' ? taskProperties : data.properties;
  const fields = new Map(properties.map(field => [field.id, field]));
  if (fields.size !== properties.length || fields.has('title') || !distinct(data.rows.map(r => r.id)) || !distinct(data.views.map(v => v.id))) {
    fail('Usa identificadores únicos para las propiedades, las vistas y los registros. El título ya existe.');
  }
  for (const field of properties) {
    if (['select', 'multi_select', 'status'].includes(field.type) ? !field.options?.length || !distinct(field.options) : field.options !== undefined) fail('Define opciones únicas únicamente en propiedades de selección.');
  }
  if (data.link && (data.source !== 'records' || data.properties.length || data.rows.length || data.templates?.length)) fail('Una vista enlazada conserva solo el origen.');
  if (data.awaitingSource && (data.link || data.source !== 'records' || data.properties.length || data.rows.length || data.templates?.length)) fail('Selecciona una base de origen.');
  if ((data.templates?.length && data.source !== 'records') || !distinct((data.templates ?? []).map(t => t.id)) ||
      (data.defaultTemplate && !data.templates?.some(t => t.id === data.defaultTemplate))) fail('La plantilla predeterminada debe pertenecer a la base.');
  for (const f of properties) {
    if (['relation', 'rollup', 'formula'].some(type => (f.type === type) !== (f[type as 'relation' | 'rollup' | 'formula'] !== undefined))) fail('Configura la definición del campo calculado o relacionado.');
    if (f.rollup && (fields.get(f.rollup.relation)?.type !== 'relation' || (f.rollup.operation !== 'count' && !f.rollup.field))) fail('Selecciona la relación y el campo del acumulado.');
    if (f.formula && (f.formula.fields.some(id => !fields.has(id) || id === f.id) ||
        (['subtract', 'divide', 'if_equal'].includes(f.formula.op) && f.formula.fields.length !== 2) ||
        (f.formula.op === 'balance' && f.formula.fields.length !== 3) ||
        (f.formula.op === 'weekday' && fields.get(f.formula.fields[0]!)?.type !== 'date'))) fail('Comprueba los campos de la fórmula.');
  }
  for (const t of data.templates ?? []) if (t.dateProperty && fields.get(t.dateProperty)?.type !== 'date') fail('Selecciona una fecha de la plantilla.');
  for (const v of data.views) {
    if ([v.hidden, v.columnOrder].some(list => list && (!distinct(list) || list.some(id => !fields.has(id)))) ||
        Object.keys(v.widths ?? {}).some(id => id !== 'title' && !fields.has(id))) fail('Revisa las columnas de la vista.');
    if (v.filters?.some(c => (c.property !== 'title' && !fields.has(c.property)) ||
       (c.operator === 'period' && (fields.get(c.property)?.type !== 'date' || !datePeriods.some(p => p === c.value))))) fail('Comprueba las condiciones del filtro.');
    if (v.measure && v.measure.operation !== 'count' && !fields.has(v.measure.field ?? '')) fail('Selecciona el campo de la medida.');
    if ([v.filter?.property, v.sort?.property].some(id => id && id !== 'title' && !fields.has(id)) ||
      (v.groupBy && !fields.has(v.groupBy)) || [v.dateBy, v.endDateBy].some(id => id && fields.get(id)?.type !== 'date')) {
      fail('La vista hace referencia a una propiedad incompatible.');
    }
  }
  for (const r of [...data.rows, ...(data.templates ?? [])]) {
    for (const [id, cell] of Object.entries(r.values)) {
      const field = fields.get(id);
      if (!field || !accepts(field, cell)) { fail('El valor del registro no corresponde al tipo de su propiedad.'); return; }
    }
  }
});
export type PageDatabase = z.infer<typeof databaseSchema>;
export const databaseProperties = (db: PageDatabase) => db.source === 'tasks' ? taskProperties : db.properties;
export const databaseHash = (spec: string) => bytesToHex(sha256(new TextEncoder().encode(spec)));
export const viewFilterHash = (view?: DatabaseView) => databaseHash(JSON.stringify([view?.filter ?? null, view?.filters ?? []]));

export function newDatabase(layout: DatabaseLayout, source: PageDatabase['source'] = 'records', translate = (s: string) => s): PageDatabase {
  const preset = (layout: DatabaseLayout): DatabaseView => ({ id: layout, layout, name: translate(layoutLabels[layout]) });
  return {
    version: 1, name: translate(source === 'tasks' ? 'Sprint' : 'Nueva base de datos'), source,
    properties: source === 'records' && (layout === 'calendar' || layout === 'timeline')
      ? [{ id: 'date', name: translate('Fecha'), type: 'date' }] : [],
    views: (source === 'tasks' ? [...new Set([layout, 'table', 'board', 'calendar'] as const)] : [layout]).map(preset),
    rows: [],
  };
}

// Older editors validate the entire spec strictly and cannot open these additions.
export function databaseProtocol(db: PageDatabase) {
  return db.properties.some(field => ['status', 'multi_select', 'url', 'email', 'phone'].includes(field.type))
    || db.views.some(view => view.hidden || view.widths || view.titleLabel || view.columnOrder) ? 10 : 5;
}

export const databaseChange = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('rename'), name }),
  z.strictObject({ op: z.literal('put_template'), template, makeDefault: z.boolean().optional() }),
  z.strictObject({ op: z.literal('remove_template'), id: key }),
  z.strictObject({ op: z.literal('set_link'), link: linkedView, name: name.optional() }),

  z.strictObject({ op: z.literal('put_row'), row }),
  z.strictObject({ op: z.literal('remove_row'), id: key }),
  z.strictObject({ op: z.literal('put_property'), property }),
  z.strictObject({ op: z.literal('remove_property'), id: key }),
  z.strictObject({ op: z.literal('put_view'), view }),
  z.strictObject({ op: z.literal('remove_view'), id: key }),
]);
export type DatabaseChange = z.infer<typeof databaseChange>;
export const databaseCreateInput = z.strictObject({
  operationId: z.uuid(), expectedRevision: z.string().min(1).max(128), name,
  source: z.enum(['records', 'tasks']).default('records'), layout: z.enum(layouts).optional(),
  link: linkedView.optional(), templates: z.array(template).max(40).optional(), defaultTemplate: key.optional(),
  properties: z.array(property).max(60).optional(), rows: z.array(row).max(5000).optional(), views: z.array(view).min(1).max(32).optional(),
});
export const databaseUpdateInput = z.strictObject({
  operationId: z.uuid(), blockId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/), expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  changes: z.array(databaseChange).min(1).max(500),
});
export const databaseReadInput = z.strictObject({
  blockId: databaseUpdateInput.shape.blockId.optional(), viewId: key.optional(), offset: z.number().int().min(0).max(5000).default(0), limit: z.number().int().min(1).max(100).default(50),
});
export type CreateDatabaseInput = z.infer<typeof databaseCreateInput>;
export type UpdateDatabaseInput = z.infer<typeof databaseUpdateInput>;
export type ReadDatabaseInput = z.infer<typeof databaseReadInput>;
export type DatabaseReceipt = { blockId: string; hash: string; revision: string };

function put<T extends { id: string }>(items: T[], item: T) {
  const index = items.findIndex(existing => existing.id === item.id);
  if (index === -1) items.push(item);
  else items[index] = item;
}
export function applyDatabaseChanges(current: PageDatabase, changes: DatabaseChange[]) {
  const data = structuredClone(current);
  for (const change of changes) {
    if (data.source === 'tasks' && change.op !== 'rename' && change.op !== 'put_view' && change.op !== 'remove_view') {
      throw new InvalidMarkdownError('Las tareas se gestionan desde las tareas de la página.');
    }
    switch (change.op) {
      case 'set_link':
        if (!data.link && (data.rows.length || data.templates?.length)) throw new InvalidMarkdownError('Inserta la vista enlazada en una base vacía.');
        data.link = change.link; data.properties = []; delete data.awaitingSource;
        if (change.name) data.name = change.name;
        data.views = [{ id: 'table', name: data.views[0]!.name, layout: 'table' }];
        break;
      case 'put_template':
        put(data.templates ??= [], change.template);
        if (change.makeDefault) data.defaultTemplate = change.template.id;
        else if (change.makeDefault === false && data.defaultTemplate === change.template.id) delete data.defaultTemplate;
        break;
      case 'remove_template':
        data.templates = data.templates?.filter(t => t.id !== change.id);
        if (data.defaultTemplate === change.id) delete data.defaultTemplate;
        break;
      case 'rename': data.name = change.name; break;
      case 'put_row': put(data.rows, change.row); break;
      case 'remove_row': data.rows = data.rows.filter(r => r.id !== change.id); break;
      case 'put_view': put(data.views, change.view); break;
      case 'remove_view': data.views = data.views.filter(v => v.id !== change.id); break;
      case 'put_property': put(data.properties, change.property); break;
      case 'remove_property':
        data.properties = data.properties.filter(p => p.id !== change.id);
        for (const t of data.templates ?? []) {
          delete t.values[change.id];
          if (t.dateProperty === change.id) delete t.dateProperty;
        }
        for (const r of data.rows) delete r.values[change.id];
        for (const v of data.views) {
          if (v.columnOrder) v.columnOrder = v.columnOrder.filter(id => id !== change.id);
          if (v.hidden) v.hidden = v.hidden.filter(id => id !== change.id);
          if (v.widths) delete v.widths[change.id];
          if (v.filters) v.filters = v.filters.filter(c => c.property !== change.id);
          if (v.measure?.field === change.id) delete v.measure;
          if (v.filter?.property === change.id) delete v.filter;
          if (v.sort?.property === change.id) delete v.sort;
          if (v.groupBy === change.id) delete v.groupBy;
          if (v.dateBy === change.id) delete v.dateBy;
          if (v.endDateBy === change.id) delete v.endDateBy;
        }
        break;
    }
  }
  return databaseSchema.parse(data);
}

export function cellText(cell: DatabaseValue | undefined) {
  return Array.isArray(cell) ? cell.map(person => person.name).join(', ') : cell && typeof cell === 'object' ? ('choices' in cell ? cell.choices : cell.records).join(', ') : String(cell ?? '');
}

export function databaseText(data: PageDatabase) {
  const properties = databaseProperties(data);
  return [data.name, properties.map(field => field.name).join(' · '), ...data.rows.map(r =>
    [r.title, ...properties.map(field => cellText(r.values[field.id])), r.notes, ...((r.blocks ?? []).map(block => [block.text, block.answer].filter(Boolean).join(' ')))].filter(Boolean).join(' · '))].join('\n');
}

export const rowValue = (row: DatabaseRow, field: string) => field === 'title' ? row.title : row.values[field];
const folded = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

export function civilDay(now: Date, zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function inDatePeriod(date: string, period: string, today: string, weekStart: number) {
  if (period === 'today') return date === today;
  if (period === 'this_month') return date.slice(0, 7) === today.slice(0, 7);
  const day = Date.parse(today + 'T00:00:00Z');
  const first = period === 'next_seven_days' ? day : day - ((new Date(day).getUTCDay() - weekStart + 7) % 7) * 86400000;
  const check = Date.parse(date + 'T00:00:00Z');
  return check >= first && check < first + 7 * 86400000;
}

/** Apply the same civil-date and record filters in the editor and agent tools. */
export function rowsForView(rows: DatabaseRow[], view: DatabaseView, properties: DatabaseProperty[], formats = defaultFormats, now = new Date()) {
  const conditions: DatabaseClause[] = [...(view.filters ?? [])];
  if (view.filter) conditions.unshift({ ...view.filter, operator: 'is' });
  const today = conditions.some(c => c.operator === 'period') ? civilDay(now, formats.timeZone) : '';
  let result = rows;
  for (const { property, operator, value = '' } of conditions) {
    const type = properties.find(field => field.id === property)?.type;
    const query = folded(value);
    result = result.filter(row => {
      const cell = rowValue(row, property);
      if (operator === 'period') return typeof cell === 'string' && inDatePeriod(cell, value, today, formats.weekStart);
      const text = folded(cellText(cell));
      if (operator === 'empty' || operator === 'not_empty') return (text === '') === (operator === 'empty');
      const matches = Array.isArray(cell) ? cell.some(person => person.key === value || folded(person.name).includes(query))
        : cell && typeof cell === 'object' && 'choices' in cell ? cell.choices.some(choice => folded(choice) === query)
        : typeof cell === 'number' ? cell === Number(value) : type && !['text', 'url', 'email', 'phone'].includes(type) ? text === query : text.includes(query);
      return operator === 'is_not' ? !matches : matches;
    });
  }
  if (!view.sort) return view.layout === 'feed' ? [...result].reverse() : result;
  const { property, direction } = view.sort;
  return [...result].sort((a, b) => {
    const left = rowValue(a, property), right = rowValue(b, property);
    if (left === undefined || right === undefined) return Number(left === undefined) - Number(right === undefined);
    const diff = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(cellText(left), cellText(right));
    return direction === 'asc' ? diff : -diff;
  });
}
