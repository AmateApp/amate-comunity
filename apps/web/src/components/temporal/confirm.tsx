'use client';

import { useCallback, useRef, useState, type FormEvent } from 'react';
import { CalendarCheck2 } from 'lucide-react';
import { useT } from '@/i18n/client';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { TemporalEntry, TemporalGroup, TemporalPage } from '@/lib/temporal/query';
import type { sourceOptions } from '@/lib/temporal/source';
import { request } from '../workspace/types';
import { endpoint, useRecords, useTemporalData } from './data';
import './temporal.css';

type Sources = Awaited<ReturnType<typeof sourceOptions>>;
export type TemporalDraft = {
  kind: 'set' | 'correct' | 'end'; topic?: TemporalGroup; entry?: TemporalEntry;
  anchor?: { blockId: string; text: string };
};
type Props = { documentId: string; draft: TemporalDraft; close: () => void; saved: (eventId: string) => void };

export function TemporalForm({ documentId, draft, close, saved }: Props) {
  const t = useT();
  const [version, reload] = useState(0);
  const [offset, setOffset] = useState(0);
  const [blockId, setBlockId] = useState(draft.anchor?.blockId ?? '');
  const [range, setRange] = useState<{ start: number; end: number }>();
  // Native select also covers touch handles and assistive selection changes
  // that aren't preceded by a mouse or keyboard event.
  const trackSelection = useCallback((area: HTMLTextAreaElement | null) => {
    if (!area) return;
    function capture() {
      const { selectionStart: start, selectionEnd: end } = area!;
      if (start !== end) setRange({ start, end });
    }
    area.addEventListener('select', capture);
    return () => area.removeEventListener('select', capture);
  }, []);
  const [topicId, setTopicId] = useState(draft.topic?.topicId ?? '');
  const [name, setName] = useState('');
  const [from, setFrom] = useState(draft.kind === 'correct' ? draft.entry?.validFrom : undefined);
  const [until, setUntil] = useState(draft.kind === 'correct' ? draft.entry?.validUntil ?? '' : '');
  const [value, setValue] = useState(draft.kind === 'correct' ? draft.entry?.value ?? '' : '');
  const [reason, setReason] = useState('');
  const [scheduled, setScheduled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; status?: number }>();
  const retry = useRef<{ input: string; operationId: string } | null>(null);
  const base = endpoint(documentId);
  const list = useTemporalData<Sources>(blockId ? null : base + '/source?offset=' + offset, version);
  const source = useTemporalData<Sources>(blockId ? base + '/source?blockId=' + encodeURIComponent(blockId) : null, version);
  const paragraph = source.data?.paragraphs[0];
  const today = source.data?.today ?? list.data?.today ?? '';
  const validFrom = from ?? today;
  const topics = useRecords(!draft.topic ? base + '?mode=as_of&limit=40' : null, version);
  const preview = useTemporalData<TemporalPage>(topicId && validFrom ?
    base + '?topicId=' + topicId + '&validAt=' + validFrom : null, version);
  const current = preview.data?.results[0];
  const topic = version && current ? current : draft.topic ?? topics.pages.flatMap(item => item.results).find(item => item.topicId === topicId);
  const correcting = draft.kind === 'correct';
  const ending = draft.kind === 'end' || (correcting && draft.entry?.value === null);
  const future = validFrom > today;
  const start = range?.start ?? 0;
  const quote = paragraph?.text.slice(start, range?.end) ?? '';
  const conflict = !version && draft.anchor?.blockId === blockId && paragraph && paragraph.text !== draft.anchor.text;
  const error = failure?.message || source.error || list.error || topics.error || preview.error ||
    (conflict && t('El párrafo cambió. Revisa la fuente guardada.'));
  const disabled = busy || !paragraph || !quote.trim() || quote.length > 600 || !!conflict ||
    (topicId ? !current || !topic : !name.trim()) || (future && !scheduled) || failure?.status === 409;
  const title = correcting ? t('Corregir registro') : ending ? t('Terminar vigencia') : topicId ? t('Registrar cambio') : t('Registrar vigencia');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || !paragraph || !source.data) return;
    const payload = { kind: draft.kind, topicId: topicId || undefined, name: topicId ? undefined : name,
      expectedTopicRevision: topic?.topicRevision ?? 0, previousId: correcting ? draft.entry?.eventId : undefined,
      validFrom, validUntil: until || undefined, reason: reason.trim() || undefined, value: ending ? undefined : value,
      scheduled: future && scheduled, quote, quoteStart: start, blockId, blockHash: paragraph.blockHash,
      expectedContentRevision: source.data.revision };
    const input = JSON.stringify(payload);
    if (retry.current?.input !== input) retry.current = { input, operationId: crypto.randomUUID() };
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await request<{ eventId: string }>(base, { method: 'POST', body: JSON.stringify({ ...payload, operationId: retry.current.operationId }) });
      saved(result.eventId);
    } catch (cause) { setFailure(cause as Error); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }} title={title} className="temporal-confirm"
    description={correcting ? t('El registro tenía un error. Se conservará la versión anterior.') : ending
      ? t('El valor dejará de aplicar. El texto seguirá en el documento.') : t('Confirma una decisión documentada en esta página.')}>
    <form className="temporal" onSubmit={submit}>
      {!blockId && <div className="temporal-picker">
        <strong>{t('Elige un párrafo de la página')}</strong>
        {list.data?.paragraphs.map(item => <button key={item.blockId} type="button" onClick={() => setBlockId(item.blockId)}>{item.text}</button>)}
        {!list.data && !list.error && <span role="status">{t('Cargando…')}</span>}
        {list.data && !list.data.paragraphs.length && <span>{t('Añade un párrafo de texto y espera a que se guarde.')}</span>}
        <div className="temporal-actions">
          {offset > 0 && <Button size="sm" variant="ghost" onClick={() => setOffset(offset - 30)}>{t('Anterior')}</Button>}
          {list.data?.nextOffset && <Button size="sm" variant="ghost" onClick={() => setOffset(list.data!.nextOffset!)}>{t('Siguiente')}</Button>}
        </div>
      </div>}
      {blockId && <>
        <div className="temporal-row"><strong>{t('Cita del documento')}</strong>
          <Button variant="ghost" size="sm" onClick={() => { setBlockId(''); setRange(undefined); }}>{t('Elegir otro párrafo')}</Button>
        </div>
        {!paragraph && !source.error && <p role="status">{t('Cargando…')}</p>}
        {paragraph && <>
          <textarea readOnly className="input temporal-quote" rows={Math.min(5, Math.ceil(paragraph.text.length / 56) + 1)}
            aria-label={t('Cita del documento')} value={paragraph.text} ref={trackSelection}/>
          {range ? <><blockquote>{quote}</blockquote><Button size="sm" variant="ghost" onClick={() => setRange(undefined)}>{t('Usar todo el párrafo')}</Button></>
            : <small>{t('Selecciona una frase si solo quieres citar esa parte.')}</small>}
          {quote.length > 600 && <p role="alert" className="form-error">{t('Selecciona una cita de hasta 600 caracteres.')}</p>}
        </>}
      </>}
      {draft.topic ? <p><strong>{draft.topic.topic}</strong></p> : <>
        {!!topics.pages[0]?.results.length && <label>{t('Concepto existente')}
          <select className="input" value={topicId} onChange={event => setTopicId(event.target.value)}>
            <option value="">{t('Crear un concepto')}</option>
            {topics.pages.flatMap(page => page.results.map(group => <option key={group.topicId} value={group.topicId}>{group.topic}</option>))}
          </select>
        </label>}
        {topics.data?.hasMore && <Button size="sm" variant="ghost" onClick={topics.more}>{t('Más conceptos')}</Button>}
        {!topicId && <label>{t('Concepto')}<Input required maxLength={120} value={name} onChange={event => setName(event.target.value)}/></label>}
      </>}
      {!ending && <label>{t('¿Qué se acordó?')}<Input required maxLength={500} value={value} onChange={event => setValue(event.target.value)}/></label>}
      <div className="temporal-columns">
        <label>{ending ? t('Primer día sin vigencia') : t('¿Desde cuándo aplica?')}<Input type="date" required value={validFrom}
          onChange={event => { setFrom(event.target.value); setScheduled(false); }}/></label>
        {!ending && <label>{t('Hasta, sin incluir (opcional)')}<Input type="date" value={until} onChange={event => setUntil(event.target.value)}/></label>}
      </div>
      <small>{source.data?.timeZone ?? list.data?.timeZone}</small>
      {current && <div className="temporal-preview">
        <span>{t('Antes')} · {current.entries[0]?.value ?? t('Sin registro para esa fecha')}
          {current.entries[0] && ' · ' + t('Desde {{day}}', { day: current.entries[0].validFrom })}
          {current.entries[0]?.until && ' · ' + t('Hasta {{day}} sin incluir', { day: current.entries[0].until })}</span>
        <strong>{t('Desde {{day}}', { day: validFrom })} · {ending ? t('Sin vigencia') : value || '…'}{until && ' → ' + until}</strong>
      </div>}
      <label>{correcting ? t('Motivo de la corrección') : t('Motivo (opcional)')}<Input required={correcting} maxLength={500} value={reason} onChange={event => setReason(event.target.value)}/></label>
      {future && <label className="temporal-check"><input type="checkbox" required checked={scheduled} onChange={event => setScheduled(event.target.checked)}/>
        {t('Programado. Confirmo que la decisión ya se tomó.')}</label>}
      <p className="muted">{t('Visible para lectores avanzados y editores con acceso, incluidos sus agentes autorizados. La cita se conserva hasta eliminar definitivamente la página.')}</p>
      {error && <div role="alert" className="form-error">{error}
        <Button size="sm" variant="outline" onClick={() => { reload(v => v + 1); setRange(undefined); setFailure(undefined); }}>{t('Actualizar fuente')}</Button></div>}
      <div className="dialog-actions">
        <Button variant="ghost" onClick={close}>{t('Cancelar')}</Button>
        <Button type="submit" disabled={disabled}><CalendarCheck2 size={16}/>{busy ? t('Guardando…') : t('Confirmar')}</Button>
      </div>
    </form>
  </Dialog>;
}
