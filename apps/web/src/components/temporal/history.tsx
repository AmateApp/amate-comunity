'use client';

import { useState } from 'react';
import { CalendarCheck2, Link2, PencilLine } from 'lucide-react';
import { clientLocale, useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { temporalEvidence, TemporalEntry, TemporalGroup } from '@/lib/temporal/query';
import { temporalEventPath } from '@/lib/workspace-links';
import { endpoint, useRecords, useTemporalData } from './data';
import { TemporalForm, type TemporalDraft } from './confirm';

type Filters = { validAt?: string; knownAt?: string; knownThrough?: string };
export type TemporalTarget = Filters & { eventId?: string };
type Evidence = Awaited<ReturnType<typeof temporalEvidence>>;
type Props = { documentId: string; workspaceId: string; canEdit: boolean; target: TemporalTarget };

function timestamp(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat(clientLocale(), { timeZone, dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(iso));
}

function Proof({ event, previous }: { event: Pick<TemporalEntry, 'recordedAt' | 'timeZone' | 'author' | 'previousId' | 'reason' | 'quote'>; previous: (id: string) => void }) {
  const t = useT();
  return <>
    <blockquote>{event.quote}</blockquote>
    {event.reason && <p>{t('Motivo')} · {event.reason}</p>}
    <small>{t('Registrado por {{author}}', { author: event.author ?? t('Cuenta eliminada') })} · <time dateTime={event.recordedAt}>{timestamp(event.recordedAt, event.timeZone)}</time> · {event.timeZone}</small>
    {event.previousId && <Button size="sm" variant="ghost" onClick={() => previous(event.previousId!)}>{t('Ver registro anterior')}</Button>}
  </>;
}

export function TemporalHistory({ documentId, workspaceId, canEdit, target }: Props) {
  const t = useT();
  const [filters, setFilters] = useState<Filters>({ validAt: target.validAt, knownAt: target.knownAt });
  const [instant, setInstant] = useState(!!target.knownAt);
  const [advanced, showAdvanced] = useState(!!target.knownAt);
  const [eventId, open] = useState(target.eventId);
  const [selected, select] = useState<string>();
  const [version, reload] = useState(0);
  const [draft, edit] = useState<TemporalDraft>();
  const base = endpoint(documentId);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const summaries = useRecords(base + '?mode=as_of&' + params, version);
  const { data } = summaries;
  const topics = summaries.pages.flatMap(page => page.results);
  const cutoff = data ? '&knownAt=' + encodeURIComponent(data.knownAt) + '&validAt=' + data.validAt : '';
  const proof = useTemporalData<Evidence>(eventId && data ? base + '/' + encodeURIComponent(eventId) + '?' + cutoff.slice(1) : null, version);
  const event = proof.data?.event;
  const topicId = selected ?? event?.topicId ?? topics[0]?.topicId;
  const timeline = useRecords(topicId && data ? base + '?mode=timeline&topicId=' + topicId + cutoff : null, version);
  const group = timeline.pages[0]?.results[0];
  const error = summaries.error || timeline.error || proof.error;
  const allowChanges = canEdit && !filters.knownAt && !filters.knownThrough;
  function update(next: Filters) {
    select(undefined); open(undefined); setFilters(next); reload(v => v + 1);
  }
  function inspect(id: string) {
    open(id);
    globalThis.document.querySelector('.history-dialog')?.scrollTo({ top: 0 });
  }
  function atRegistration(record: Evidence['event']) {
    setInstant(true);
    showAdvanced(true);
    update({ validAt: filters.validAt ?? data?.validAt, knownAt: record.recordedAt });
    inspect(record.eventId);
  }
  function change(kind: TemporalDraft['kind'], topic: TemporalGroup, entry?: TemporalEntry) {
    edit({ kind, topic, entry });
  }
  return <div className="temporal temporal-history">
    <div className="temporal-row">
      <label>{t('Qué aplicaba el…')}
        <Input type="date" value={filters.validAt ?? data?.validAt ?? ''} onChange={e => update({ ...filters, validAt: e.target.value || undefined })}/>
      </label>
      {allowChanges && <Button variant="outline" size="sm" onClick={() => edit({ kind: 'set' })}><CalendarCheck2 size={15}/>{t('Registrar desde esta página')}</Button>}
    </div>
    <details open={advanced} onToggle={e => showAdvanced(e.currentTarget.open)} className="temporal-options">
      <summary>{t('Opciones avanzadas')}</summary>
      <div className="temporal-columns">
        <label>{t('Corte de registro')}
          <select className="input" value={instant ? 'instant' : 'day'} onChange={e => { setInstant(e.target.value === 'instant'); update({ validAt: filters.validAt }); }}>
            <option value="day">{t('Cierre del día local')}</option><option value="instant">{t('Instante exacto (UTC)')}</option>
          </select>
        </label>
        <label>{t('Con lo registrado hasta…')}
          {instant ? <Input type="datetime-local" step="0.001" value={filters.knownAt?.replace(/Z$/, '') ?? ''}
            onChange={e => update({ validAt: filters.validAt, knownAt: e.target.value ? new Date(e.target.value + 'Z').toISOString() : undefined })}/>
            : <Input type="date" value={filters.knownThrough ?? ''} onChange={e => update({ validAt: filters.validAt, knownThrough: e.target.value || undefined })}/>}
        </label>
      </div>
      <Button size="sm" variant="ghost" onClick={() => update({})}>{t('Volver a hoy')}</Button>
    </details>
    {data && <small>{t('Con lo registrado hasta…')} {timestamp(data.knownAt, data.timeZone)} · {data.timeZone}</small>}
    {error && <p className="form-error" role="alert">{error} <Button size="sm" variant="outline" onClick={() => reload(v => v + 1)}>{t('Reintentar')}</Button></p>}
    {!data && !error && <p role="status">{t('Cargando historial…')}</p>}
    {event && proof.data && <section className="temporal-proof" aria-label={t('Evidencia original')}>
      <div className="temporal-row"><strong>{t('Evidencia original')} · {event.topic}</strong>
        <Button size="sm" variant="ghost" onClick={() => open(undefined)}>{t('Cerrar cita')}</Button></div>
      <p>{event.value ?? t('Fin de vigencia')} · {t('Desde {{day}}', { day: event.validFrom })}</p>
      <Proof event={event} previous={inspect}/>
      <p>{t(proof.data.source === 'unavailable' ? 'No se pudo comprobar el bloque actual.' : proof.data.source === 'missing' ? 'El bloque original ya no existe.' : proof.data.source === 'changed'
        ? 'El bloque ha cambiado desde el registro.' : 'La cita coincide con el bloque actual.')}</p>
      <div className="temporal-actions">
        <a className="text-link" href={temporalEventPath(workspaceId, documentId, event.eventId, proof.data.validAt, proof.data.knownAt)}>
          <Link2 size={14}/> {t('Enlace a este registro')}</a>
        {filters.knownAt !== event.recordedAt && <Button size="sm" variant="ghost" onClick={() => atRegistration(event)}>
          {t('Usar este registro como corte')}</Button>}
      </div>
    </section>}
    {data && !topics.length && <div className="history-empty"><CalendarCheck2 size={24}/><p>{t('Sin registro para esa fecha')}</p>
      <small>{t('Solo aparecen decisiones confirmadas por una persona con permiso de edición.')}</small></div>}
    {!!topics.length && <div className="temporal-layout">
      <div className="temporal-topics">
        {topics.map(topic => <button key={topic.topicId} type="button" aria-pressed={topic.topicId === topicId} onClick={() => { select(topic.topicId); open(undefined); }}>
          <small>{topic.topic}</small><strong>{topic.entries[0]?.value ?? t('Sin registro para esa fecha')}</strong>
          {topic.entries[0]?.scheduled && <small>{t('Programado')}</small>}
        </button>)}
        {data?.hasMore && <Button variant="ghost" size="sm" onClick={summaries.more}>{t('Más conceptos')}</Button>}
      </div>
      <section aria-label={t('Cronología')}>
        {!group && !error && <p role="status">{t('Cargando…')}</p>}
        {group && <>
          <strong>{group.topic}</strong>
          {allowChanges && <div className="temporal-actions">
            <Button size="sm" variant="outline" onClick={() => change('set', group)}>{t('Cambió la decisión')}</Button>
            <Button size="sm" variant="ghost" onClick={() => change('end', group)}>{t('Terminar vigencia')}</Button>
          </div>}
          <ol className="temporal-line">
            {timeline.pages.flatMap(page => page.results.flatMap(row => row.entries.map(entry =>
              <li key={entry.eventId} data-current={entry.applies || undefined}>
                <small>{t('Desde {{day}}', { day: entry.validFrom })}{entry.until && ' · ' + t('Hasta {{day}} sin incluir', { day: entry.until })}</small>
                <p><strong>{entry.value ?? t('Fin de vigencia')}</strong>
                  {entry.scheduled && <span> · {t('Programado')}</span>}
                  {entry.kind === 'correct' && <span> · {t('Corrección')}</span>}
                </p>
                <Proof event={entry} previous={inspect}/>
                <div className="temporal-actions">
                  <Button variant="ghost" size="sm" onClick={() => inspect(entry.eventId)}><Link2 size={14}/>{t('Ver evidencia')}</Button>
                  {allowChanges && <Button variant="ghost" size="sm" onClick={() => change('correct', group, entry)}>
                    <PencilLine size={14}/>{t('Corregir registro')}</Button>}
                </div>
              </li>)))}
          </ol>
          {timeline.data?.hasMore && <Button size="sm" variant="outline" onClick={timeline.more}>{t('Más registros')}</Button>}
        </>}
      </section>
    </div>}
    {canEdit && draft && <TemporalForm documentId={documentId} draft={draft} close={() => edit(undefined)}
      saved={id => { edit(undefined); update({}); open(id); }}/>}
  </div>;
}
