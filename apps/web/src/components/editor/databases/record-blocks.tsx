'use client';
import { useState } from 'react';
import type { RecordBlock } from '@amate/editor';
import { useT } from '@/i18n/client';

const blockTypes = { heading: 'Encabezado', paragraph: 'Párrafo', prompt: 'Pregunta', checkbox: 'Casilla' };
export function RecordBlocks({ blocks, template, editable, change }: { blocks: RecordBlock[]; template: boolean; editable: boolean; change: (items: RecordBlock[]) => void }) {
  const t = useT(), [kind, setKind] = useState<RecordBlock['type']>('prompt');
  const update = (id: string, patch: Partial<RecordBlock>) => change(blocks.map(b => b.id === id ? { ...b, ...patch } : b));
  return <div className="db-record-blocks">
    {blocks.map(b => <div key={b.id} className={'db-record-block db-record-' + b.type}>
      {template ? <label className="db-field">{t(blockTypes[b.type])}<input className="input" required maxLength={4000} value={b.text} onChange={e => update(b.id, { text: e.target.value })}/></label>
        : b.type === 'prompt' ? <label className="db-field">{b.text}<textarea className="input" rows={2} maxLength={8000} value={b.answer ?? ''} onChange={e => update(b.id, { answer: e.target.value })}/></label>
        : b.type === 'checkbox' ? <label className="db-check"><input type="checkbox" checked={!!b.checked} onChange={e => update(b.id, { checked: e.target.checked })}/>{b.text}</label>
        : b.type === 'heading' ? <h3>{b.text}</h3> : <p>{b.text}</p>}
      {template && editable && <button type="button" onClick={() => change(blocks.filter(x => x.id !== b.id))}>{t('Quitar bloque')}</button>}
    </div>)}
    {template && editable && blocks.length < 80 && <div className="db-block-add"><select className="input" aria-label={t('Tipo de bloque')} value={kind} onChange={e => setKind(e.target.value as RecordBlock['type'])}>
      {Object.entries(blockTypes).map(([id,name]) => <option key={id} value={id}>{t(name)}</option>)}</select>
      <button type="button" onClick={() => change([...blocks, { id: crypto.randomUUID(), type: kind, text: '' }])}>{t('Añadir bloque')}</button></div>}
  </div>;
}
