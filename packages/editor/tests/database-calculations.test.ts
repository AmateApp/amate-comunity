import { describe, expect, it } from 'vitest';
import { aggregateValues, applyDatabaseChanges, calculateDatabase, civilDay, databaseSchema, defaultFormats, formatNumber, inDatePeriod, newDatabase, recordFromTemplate, rowsForView, sourceKey, type DatabaseSource, type PageDatabase } from '../src';

const documentId = '9d88cc6a-5eff-42c5-900a-d046c6d6a0a6';
const spending = { documentId, blockId: 'movimientos' }, budget = { documentId, blockId: 'presupuesto' };
const formats = { ...defaultFormats, timeZone: 'America/Mexico_City', locale: 'es-MX', currency: 'MXN' };
function source(ref: typeof spending, spec: Partial<PageDatabase>): DatabaseSource {
  return { ...ref, database: databaseSchema.parse({ ...newDatabase('table'), ...spec }), hash: '', canEdit: true };
}
describe('editable relational databases', () => {
  const expenses = source(spending, { properties: [{ id: 'amount', name: 'Monto', type: 'number' }, { id: 'budget', name: 'Presupuesto', type: 'relation', relation: budget }], rows: [
    { id: 'a', title: 'Compra', values: { amount: 850, budget: { records: ['food'] } } }, { id: 'b', title: 'Mercado', values: { amount: 420, budget: { records: ['food'] } } },
  ] });
  const budgets = source(budget, { properties: [
    { id: 'limit', name: 'Presupuesto', type: 'number' }, { id: 'items', name: 'Movimientos', type: 'relation', relation: { ...spending, inverseOf: 'budget' } },
    { id: 'spent', name: 'Gastado', type: 'rollup', rollup: { relation: 'items', field: 'amount', operation: 'sum' } },
    { id: 'left', name: 'Restante', type: 'formula', formula: { op: 'subtract', fields: ['limit', 'spent'] } },
  ], rows: [{ id: 'food', title: 'Alimentación', values: { limit: 4500 } }] });
  it('recomputes both directions, amounts and links; denied sources cannot become a zero', () => {
    const graph = new Map([[sourceKey(expenses), expenses], [sourceKey(budgets), budgets]]);
    let result = calculateDatabase(budgets, graph, formats);
    expect(result.rows[0].values).toMatchObject({ spent: 1270, left: 3230 });
    expect(result.cells.food.spent.links?.map(r => r.rowId)).toEqual(['a','b']);
    const changed = applyDatabaseChanges(expenses.database, [{ op: 'put_row', row: { ...expenses.database.rows[0], title: 'Compra nueva', values: { ...expenses.database.rows[0].values, amount: 900 } } }]);
    graph.set(sourceKey(expenses), { ...expenses, database: changed });
    result = calculateDatabase(budgets, graph, formats);
    expect(result.rows[0].values).toMatchObject({ spent: 1320, left: 3180 });
    expect(result.cells.food.spent.links?.[0]?.title).toBe('Compra nueva');
    graph.delete(sourceKey(expenses));
    result = calculateDatabase(budgets, graph, formats);
    expect(result.rows[0].values.left).toBeUndefined();
    expect(result.cells.food.left.state).toBe('unavailable');
  });
  it('uses the workspace clock, week boundary, AND filters and chosen currency', () => {
    expect(civilDay(new Date('2026-11-29T05:59:59Z'), formats.timeZone)).toBe('2026-11-28');
    expect(civilDay(new Date('2026-11-29T06:00:00Z'), formats.timeZone)).toBe('2026-11-29');
    expect(inDatePeriod('2026-11-29', 'this_week', '2026-11-30', 1)).toBe(false);
    expect(inDatePeriod('2026-11-29', 'this_week', '2026-11-30', 0)).toBe(true);
    expect(inDatePeriod('2026-11-29', 'this_month', '2026-12-01', 1)).toBe(false);
    const db = newDatabase('calendar');
    db.properties.push({ id: 'status', type: 'select', name: 'Estado', options: ['Pendiente', 'Completada'] });
    const rows = [{id:'a',title:'Hoy',values:{date:'2026-11-30',status:'Pendiente'}},{id:'b',title:'Lista',values:{date:'2026-11-30',status:'Completada'}}];
    expect(rowsForView(rows,{ ...db.views[0],filters:[{property:'date',operator:'period',value:'today'},{property:'status',operator:'is_not',value:'Completada'}]},db.properties,formats,new Date('2026-11-30T07:00:00Z'))).toEqual([rows[0]]);
    expect(formatNumber(3180,{format:'currency'},formats)).toContain('MXN');
  });
  it('applies the workspace savings rule to the same stored inputs', () => {
    const db = source(budget, { properties: [
      ...['income','spent','saved'].map(id => ({ id, name: id, type: 'number' as const })),
      { id: 'balance', name: 'Saldo', type: 'formula', formula: { op: 'balance', fields: ['income','spent','saved'] } }],
      rows: [{ id: 'one', title: 'Mes', values: { income: 100, spent: 0, saved: 20 } }] });
    const graph = new Map([[sourceKey(db), db]]);
    expect(calculateDatabase(db, graph, { ...formats, savings: 'transfer' }).rows[0].values.balance).toBe(100);
    expect(calculateDatabase(db, graph, { ...formats, savings: 'outflow' }).rows[0].values.balance).toBe(80);
  });
  it('creates independent calendar rows and distinguishes a sum, an average, a count and an empty percentage', () => {
    const template = {id:'franklin',name:'Día Franklin',notes:'05–07\n08–11\n12–13\n14–17\n18–21',values:{},dateProperty:'date'};
    const a = recordFromTemplate(template, 'date','2026-11-28'), b = recordFromTemplate(template,'date','2026-11-29');
    expect(a.id).not.toBe(b.id); expect(b.values.date).toBe('2026-11-29'); expect(b.notes).toBe(template.notes);
    expect(aggregateValues({operation:'sum'},[40,60])).toBe(100);
    expect(aggregateValues({operation:'count'},[40,60])).toBe(2);
    expect(aggregateValues({operation:'average'},[40,60])).toBe(50);
    expect(aggregateValues({operation:'percent'},[])).toBeUndefined();
  });
});
