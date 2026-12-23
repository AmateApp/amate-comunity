'use client';
import { useState } from 'react';
import { aggregates, datePeriods, isNumeric, type DatabaseClause, type DatabaseMeasure, type DatabaseProjection, type DatabaseProperty, type DatabaseTarget, type PageDatabase } from '@amate/editor';
import { useT } from '@/i18n/client';
import { projectionUrl, SourcePicker, useDatabaseWorkspace, useProjection } from './database-context';

export const periodLabels = { today: 'Hoy', this_week: 'Esta semana', this_month: 'Este mes', next_seven_days: 'Próximos siete días' };
export const measureLabels = { count: 'Conteo', sum: 'Suma', average: 'Promedio', percent: 'Porcentaje que cumple' };
const formulaLabels = { sum: 'Sumar', subtract: 'Restar', multiply: 'Multiplicar', divide: 'Dividir', percent_checked: 'Porcentaje de casillas marcadas', weekday: 'Día de la semana', if_equal: 'Valor si coincide', balance: 'Balance con ahorro' };

export function MeasureFields({ measure, fields, onChange }: { measure: DatabaseMeasure; fields: DatabaseProperty[]; onChange: (m: DatabaseMeasure) => void }) {
  const t = useT();
  return <>
    <label className="db-field">{t('Operación')}<select className="input" value={measure.operation} onChange={e => onChange({ ...measure, operation: e.target.value as DatabaseMeasure['operation'], field: undefined })}>{aggregates.map(op => <option key={op} value={op}>{t(measureLabels[op])}</option>)}</select></label>
    {measure.operation !== 'count' && <label className="db-field">{t('Campo de la medida')}<select required className="input" value={measure.field ?? ''} onChange={e => onChange({ ...measure, field: e.target.value })}><option value="">—</option>{fields.filter(f => measure.operation === 'percent' || isNumeric(f)).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
    {measure.operation === 'percent' && fields.find(f => f.id === measure.field)?.type !== 'checkbox' && <label className="db-field">{t('Valor que debe coincidir')}<input className="input" required value={measure.equals ?? ''} onChange={e => onChange({ ...measure, equals: e.target.value })} /></label>}
  </>;
}
export function PropertyDefinition({ draft, db, change, target }: { draft: DatabaseProperty; db: PageDatabase; change: (p: DatabaseProperty) => void; target: DatabaseTarget }) {
  const t = useT(), [picked, setPicked] = useState<DatabaseProjection>();
  const { formats } = useDatabaseWorkspace();
  const relation = db.properties.find(p => p.id === draft.rollup?.relation)?.relation;
  const result = useProjection(relation ? projectionUrl(relation) : '');
  const formula = draft.formula ?? { op: 'sum', fields: [] };
  const rollup = draft.rollup ?? { relation: '', operation: 'count' };
  const operands = db.properties.filter(p => p.id !== draft.id);
  return <>
    {draft.type === 'relation' && <><SourcePicker initial={draft.relation} onSelect={(ref, data) => {
      setPicked(data); change({ ...draft, relation: ref && { documentId: ref.documentId, blockId: ref.blockId, inverseOf: draft.relation?.inverseOf } });
    }} />{picked && <label className="db-field">{t('Dirección de la relación')}<select className="input" value={draft.relation?.inverseOf ?? ''} onChange={e => change({ ...draft, relation: { ...draft.relation!, inverseOf: e.target.value || undefined } })}>
      <option value="">{t('Elegir registros')}</option>{picked.database.properties.filter(p => p.relation?.documentId === target.documentId && p.relation.blockId === target.blockId && !p.relation.inverseOf).map(p => <option key={p.id} value={p.id}>{t('Inversa de {{name}}', { name: p.name })}</option>)}</select></label>}</>}
    {draft.type === 'rollup' && <><label className="db-field">{t('Relación de origen')}<select className="input" required value={rollup.relation} onChange={e => change({ ...draft, rollup: { relation: e.target.value, operation: 'count' } })}><option value="">—</option>{db.properties.filter(p => p.relation).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <MeasureFields measure={rollup} fields={result?.data?.database.properties ?? []} onChange={m => change({ ...draft, rollup: { relation: rollup.relation, operation: m.operation, field: m.field, equals: m.equals } })} /></>}
    {draft.type === 'formula' && <><label className="db-field">{t('Cálculo')}<select className="input" value={formula.op} onChange={e => change({ ...draft, formula: { op: e.target.value as typeof formula.op, fields: [], ...(e.target.value === 'balance' && { savings: 'transfer' as const }) } })}>{Object.entries(formulaLabels).map(([id, label]) => <option value={id} key={id}>{t(label)}</option>)}</select></label>
      {(['subtract','divide','if_equal','weekday','balance'].includes(formula.op)) ? Array.from({ length: formula.op === 'weekday' ? 1 : formula.op === 'balance' ? 3 : 2 }, (_, i) => <label className="db-field" key={i}>{t(formula.op === 'balance' ? ['Ingresos','Gastos','Ahorro'][i] : i === 0 ? 'Primer campo' : 'Segundo campo')}<select required className="input" value={formula.fields[i] ?? ''} onChange={e => { const fields = [...formula.fields]; fields[i] = e.target.value; change({ ...draft, formula: { ...formula, fields } }); }}><option value="">—</option>{operands.filter(f => formula.op !== 'weekday' || f.type === 'date').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>)
        : <fieldset><legend>{t('Campos del cálculo')}</legend>{operands.filter(f => formula.op === 'percent_checked' ? f.type === 'checkbox' : isNumeric(f)).map(p => <label className="db-check" key={p.id}><input type="checkbox" checked={formula.fields.includes(p.id)} onChange={e => change({ ...draft, formula: { ...formula, fields: e.target.checked ? [...formula.fields, p.id] : formula.fields.filter(id => id !== p.id) } })} />{p.name}</label>)}</fieldset>}
      {formula.op === 'balance' && <label className="db-field">{t('Ahorro en el balance')}<select className="input" required value={formula.savings ?? formats.savings ?? ''} onChange={e => change({ ...draft, formula: { ...formula, savings: e.target.value as 'transfer' | 'outflow' || undefined } })}><option value="">—</option><option value="transfer">{t('Transferencia entre cuentas')}</option><option value="outflow">{t('Salida del saldo disponible')}</option></select></label>}
      {formula.op === 'if_equal' && <label className="db-field">{t('Valor que debe coincidir')}<input className="input" required value={formula.equals ?? ''} onChange={e => change({ ...draft, formula: { ...formula, equals: e.target.value } })} /></label>}</>}
    {isNumeric(draft) && <><label className="db-field">{t('Formato numérico')}<select className="input" value={draft.format ?? 'number'} onChange={e => change({ ...draft, format: e.target.value as DatabaseProperty['format'] })}><option value="number">{t('Número')}</option><option value="currency">{t('Moneda')}</option><option value="percent">{t('Porcentaje')}</option></select></label>
      {draft.format === 'currency' && <label className="db-field">{t('Código de moneda')}<input className="input" placeholder={t('Moneda del espacio')} pattern="[A-Z]{3}" maxLength={3} value={draft.currency ?? ''} onChange={e => change({ ...draft, currency: e.target.value.toUpperCase() || undefined })} /></label>}
      <label className="db-field">{t('Decimales')}<input className="input" type="number" min={0} max={8} placeholder={t('Automático')} value={draft.precision ?? ''} onChange={e => change({ ...draft, precision: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label></>}
  </>;
}

export function FilterClauses({ clauses, fields, change }: { clauses: DatabaseClause[]; fields: DatabaseProperty[]; change: (v: DatabaseClause[]) => void }) {
  const t = useT();
  const replace = (i: number, c: DatabaseClause) => change(clauses.map((old, index) => index === i ? c : old));
  return <><div className="db-conditions">{clauses.map((clause, i) => {
    const field = fields.find(f => f.id === clause.property);
    return <div key={i} className="db-condition"><label>{t('Propiedad del filtro')}<select className="input" value={clause.property} onChange={e => replace(i, { property: e.target.value, operator: 'is', value: '' })}><option value="title">{t('Nombre')}</option>{fields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <label>{t('Condición')}<select className="input" value={clause.operator} onChange={e => replace(i, { ...clause, operator: e.target.value as DatabaseClause['operator'], value: e.target.value === 'period' ? 'today' : '' })}>
        {Object.entries({ is: 'Es', is_not: 'Es distinto de', empty: 'Está vacío', not_empty: 'Tiene valor', ...(field?.type === 'date' && { period: 'Fecha relativa' }) }).map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}</select></label>
      {clause.operator === 'period' ? <label>{t('Período')}<select className="input" value={clause.value} onChange={e => replace(i, { ...clause, value: e.target.value })}>{datePeriods.map(p => <option key={p} value={p}>{t(periodLabels[p])}</option>)}</select></label>
        : ['is','is_not'].includes(clause.operator) && <label>{t('Valor del filtro')}<input className="input" required type={field?.type === 'date' ? 'date' : 'text'} value={clause.value ?? ''} onChange={e => replace(i, { ...clause, value: e.target.value })} /></label>}
      <button type="button" onClick={() => change(clauses.filter((_, index) => i !== index))}>{t('Quitar condición')}</button></div>;
  })}</div>{clauses.length < 12 && <button type="button" onClick={() => change([...clauses, { property: fields.find(f => f.type === 'date')?.id ?? 'title', operator: fields.some(f => f.type === 'date') ? 'period' : 'is', value: fields.some(f => f.type === 'date') ? 'today' : '' }])}>{t('Añadir condición')}</button>}</>;
}
