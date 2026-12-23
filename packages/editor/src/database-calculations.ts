import { cellText, type DatabaseMeasure, type DatabaseProperty, type DatabaseRow, type DatabaseTarget, type DatabaseTemplate, type DatabaseValue, type PageDatabase, type WorkspaceFormats } from './database';

export type RecordLink = DatabaseTarget & { rowId: string; title: string };
export type CellDetail = { task?: { id: string; title: string; status: string }; taskStatusRevision?: number; state?: 'unavailable' | 'invalid'; links?: RecordLink[]; numerator?: number; denominator?: number };
export type DatabaseCells = Record<string, Record<string, CellDetail>>;
export type DatabaseSource = DatabaseTarget & { database: PageDatabase; hash: string; canEdit: boolean };
export type DatabaseProjection = DatabaseSource & {
  rows: DatabaseRow[]; cells: DatabaseCells; formats: WorkspaceFormats; workspaceId: string;
  viewId?: string; navigationLabel?: { text: string; color: string } | null;
};
export const sourceKey = (target: DatabaseTarget) => target.documentId + '/' + target.blockId;
export const isComputed = (p: DatabaseProperty) => p.type === 'formula' || p.type === 'rollup' || !!p.relation?.inverseOf;
export const isNumeric = (p: DatabaseProperty) => p.type === 'number' || (p.type === 'formula' && p.formula?.op !== 'weekday') || p.type === 'rollup';
export function recordFromTemplate(template: DatabaseTemplate | undefined, dateField?: string, day?: string): DatabaseRow {
  const values = structuredClone(template?.values ?? {});
  if (day) for (const field of [template?.dateProperty, dateField]) if (field) values[field] = day;
  const blocks = template?.blocks?.map(b => ({ id: b.id, type: b.type, text: b.text, ...(b.type === 'checkbox' && { checked: false }) }));
  return { id: crypto.randomUUID(), title: template?.title ?? '', notes: template?.notes, ...(blocks && { blocks }), values };
}
export function aggregateValues(measure: DatabaseMeasure, values: (DatabaseValue | undefined)[]): number | undefined {
  if (measure.operation === 'count') return values.length;
  if (measure.operation === 'percent') {
    if (!values.length) return;
    return 100 * values.filter(v => measure.equals === undefined ? v === true : cellText(v) === measure.equals).length / values.length;
  }
  const numeric = values.filter((v): v is number => typeof v === 'number');
  if (measure.operation === 'sum') return values.length && !numeric.length ? undefined : numeric.reduce((sum, n) => sum + n, 0);
  return numeric.length ? numeric.reduce((sum, n) => sum + n, 0) / numeric.length : undefined;
}
export function formatNumber(value: number, field: Pick<DatabaseProperty, 'format' | 'currency' | 'precision'>, formats: WorkspaceFormats) {
  const currency = field.currency ?? formats.currency;
  const options: Intl.NumberFormatOptions = {};
  if (field.format === 'currency' && currency) Object.assign(options, { style: 'currency', currency, currencyDisplay: 'code' });
  if (field.format === 'percent') options.style = 'percent';
  if (field.precision !== undefined) options.minimumFractionDigits = options.maximumFractionDigits = field.precision;
  else if (field.format === 'percent') options.maximumFractionDigits = 1;
  return new Intl.NumberFormat(formats.locale, options).format(field.format === 'percent' ? value / 100 : value);
}

type Result = { value?: DatabaseValue; detail?: CellDetail };
/** Derived cells exist only in this read. IDs, formulas and inputs remain canonical in Yjs. */
export function calculateDatabase(root: DatabaseSource, sources: Map<string, DatabaseSource>, formats: WorkspaceFormats) {
  const cache = new Map<string, Result>(), visiting = new Set<string>();
  const indexes = new Map([...sources].map(([key, source]) => [key, new Map(source.database.rows.map(r => [r.id, r]))]));
  const inverseIndexes = new Map<string, Map<string, string[]>>();
  const invalid: Result = { detail: { state: 'invalid' } }, unavailable: Result = { detail: { state: 'unavailable' } };

  function cell(source: DatabaseSource, row: DatabaseRow, id: string): Result {
    const field = source.database.properties.find(p => p.id === id);
    if (!field) return id === 'title' ? { value: row.title } : invalid;
    if (!isComputed(field) && !field.relation) return { value: row.values[id] };
    const key = sourceKey(source) + '/' + row.id + '/' + id;
    const cached = cache.get(key);
    if (cached) return cached;
    if (visiting.has(key) || visiting.size > 64) return invalid;
    visiting.add(key);
    const result = derive(source, row, field);
    visiting.delete(key); cache.set(key, result);
    return result;
  }
  function derive(source: DatabaseSource, row: DatabaseRow, field: DatabaseProperty): Result {
    if (field.relation) {
      const targetKey = sourceKey(field.relation), target = sources.get(targetKey);
      if (!target) return unavailable;
      const stored = row.values[field.id];
      let ids = stored && typeof stored === 'object' && 'records' in stored ? stored.records : [];
      const inverse = field.relation.inverseOf;
      if (inverse) {
        const back = target.database.properties.find(p => p.id === inverse)?.relation;
        if (!back || back.inverseOf || sourceKey(back) !== sourceKey(source)) return invalid;
        const indexKey = targetKey + '/' + inverse;
        let index = inverseIndexes.get(indexKey);
        if (!index) {
          index = new Map();
          for (const other of target.database.rows) {
            const refs = other.values[inverse];
            if (!refs || typeof refs !== 'object' || !('records' in refs)) continue;
            for (const id of refs.records) { const list = index.get(id) ?? []; list.push(other.id); index.set(id, list); }
          }
          inverseIndexes.set(indexKey, index);
        }
        ids = index.get(row.id) ?? [];
      }
      const links: RecordLink[] = [];
      for (const id of ids) {
        const other = indexes.get(targetKey)?.get(id);
        if (!other) return invalid;
        links.push({ documentId: target.documentId, blockId: target.blockId, rowId: id, title: other.title });
      }
      return { value: links.map(x => x.title).join(', '), detail: { links } };
    }
    if (field.rollup) {
      const rollup = field.rollup, rel = cell(source, row, rollup.relation);
      if (rel.detail?.state) return rel;
      const links = rel.detail?.links ?? [];
      const targetField = source.database.properties.find(p => p.id === rollup.relation)?.relation;
      const target = targetField && sources.get(sourceKey(targetField));
      if (!target) return unavailable;
      if (rollup.operation !== 'count' && !target.database.properties.some(p => p.id === rollup.field) && rollup.field !== 'title') return invalid;
      if ((rollup.operation === 'sum' || rollup.operation === 'average') && !target.database.properties.some(p => p.id === rollup.field && isNumeric(p))) return invalid;
      const values = links.map(link => rollup.operation === 'count' ? {} : cell(target, indexes.get(sourceKey(target))!.get(link.rowId)!, rollup.field!));
      const failure = values.find(v => v.detail?.state);
      if (failure) return failure;
      const inputs = values.map(v => v.value), value = aggregateValues(rollup, inputs);
      return { value, detail: { links, ...(rollup.operation === 'percent' && { numerator: inputs.filter(v => rollup.equals === undefined ? v === true : cellText(v) === rollup.equals).length, denominator: inputs.length }) } };
    }
    if (!field.formula) return invalid;
    const { op, fields, equals } = field.formula, inputs = fields.map(f => cell(source, row, f));
    const failure = inputs.find(v => v.detail?.state);
    if (failure) return failure;
    const values = inputs.map(input => input.value), first = values[0], second = values[1];
    if (op === 'weekday') return { value: typeof first === 'string' ? new Intl.DateTimeFormat(formats.locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(first + 'T12:00:00Z')) : undefined };
    if (op === 'percent_checked') {
      const numerator = values.filter(v => v === true).length;
      return { value: 100 * numerator / values.length, detail: { numerator, denominator: values.length } };
    }
    if (op === 'if_equal') return { value: cellText(first) === equals ? second : 0 };
    if (!values.every((v): v is number => typeof v === 'number')) return {};
    let result: number;
    if (op === 'balance') {
      const treatment = field.formula.savings ?? formats.savings;
      if (!treatment) return invalid;
      result = values[0]! - values[1]! - (treatment === 'outflow' ? values[2]! : 0);
    } else if (op === 'sum') result = values.reduce((a, b) => a + b, 0);
    else if (op === 'multiply') result = values.reduce((a, b) => a * b, 1);
    else if (op === 'subtract') result = values[0]! - values[1]!;
    else result = values[0]! / values[1]!;
    return Number.isFinite(result) ? { value: result } : invalid;
  }
  const cells: DatabaseCells = Object.create(null);
  const rows = root.database.rows.map(row => {
    const values = { ...row.values };
    for (const field of root.database.properties) {
      if (!field.relation && !isComputed(field)) continue;
      const result = cell(root, row, field.id);
      if (result.value === undefined) delete values[field.id]; else values[field.id] = result.value;
      if (result.detail) (cells[row.id] ??= Object.create(null))[field.id] = result.detail;
    }
    return { ...row, values };
  });
  return { rows, cells };
}
export function recordPath(workspaceId: string, target: DatabaseTarget, viewId?: string, rowId?: string) {
  const query = new URLSearchParams({ workspace: workspaceId, document: target.documentId, db: target.blockId });
  if (viewId) query.set('dbView', viewId);
  if (rowId) query.set('record', rowId);
  return '/app?' + query;
}
