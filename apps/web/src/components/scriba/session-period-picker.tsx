'use client';

import { useRef, useState, type PointerEvent } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { CalendarDays } from 'lucide-react';
import { DayPicker, type DateRange } from 'react-day-picker';
import { enUS, es } from 'react-day-picker/locale';
import { clientLocale, useT } from '@/i18n/client';
import { Button } from '../ui/button';
import { localDate } from '../ui/date-time-picker';

export function SessionPeriodPicker({ from, until, onChange }: {
  from: string; until: string; onChange: (from: string, until: string) => void;
}) {
  const t = useT(), locale = clientLocale();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange>();
  const gesture = useRef<{ pointerId: number; start: string; end: string; moved: boolean } | null>(null);
  const [preview, setPreview] = useState<DateRange>();
  function resetDrag() {
    gesture.current = null;
    setPreview(undefined);
  }
  function dayAtPointer(event: PointerEvent<HTMLDivElement>) {
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-day]:not([data-hidden]):not([data-disabled])');
    return cell && event.currentTarget.contains(cell) ? cell.dataset.day : undefined;
  }
  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const day = dayAtPointer(event);
    if (!day || day === drag.end) return;
    drag.end = day;
    drag.moved = true;
    const [first, last] = [drag.start, day].sort();
    setPreview({ from: new Date(first + 'T12:00'), to: new Date(last + 'T12:00') });
  }
  const selected = from && until ? { from: new Date(from + 'T12:00'), to: new Date(until + 'T12:00') } : undefined;
  const label = selected ? new Intl.DateTimeFormat(locale, { dateStyle: 'short' }).formatRange(selected.from, selected.to) : t('Periodo');
  return <Popover.Root open={open} onOpenChange={next => { resetDrag(); if (next) setDraft(selected); setOpen(next); }}>
    <Popover.Trigger asChild>
      <Button variant="outline" title={label} aria-label={selected ? t('Periodo') + ' · ' + label : label}>
        <CalendarDays size={16}/><span>{label}</span>
      </Button>
    </Popover.Trigger>
    <Popover.Portal><Popover.Content align="end" sideOffset={6} collisionPadding={10} className="date-time-popover" aria-label={t('Periodo')}>
      <p className="field-help" aria-live="polite">{t(draft?.from && !draft.to ? 'Elige la fecha final' : 'Elige la fecha inicial')}</p>
      <div className="scriba-period-calendar" onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        const start = dayAtPointer(event);
        if (!start || !(event.target instanceof Element)) return;
        gesture.current = { pointerId: event.pointerId, start, end: start, moved: false };
        event.target.setPointerCapture(event.pointerId);
      }} onPointerMove={moveDrag} onPointerUp={event => {
        const drag = gesture.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        moveDrag(event);
        if (drag.moved) {
          const [first, last] = [drag.start, drag.end].sort();
          onChange(first, last);
          setOpen(false);
        }
        resetDrag();
      }} onLostPointerCapture={event => { if (gesture.current?.pointerId === event.pointerId) resetDrag(); }}
        onContextMenu={event => { if (gesture.current) event.preventDefault(); }}>
      <DayPicker className="date-time-calendar" mode="range" autoFocus locale={locale === 'es' ? es : enUS}
        defaultMonth={selected?.from} selected={preview ?? draft} onSelect={(range, day) => {
          if (!draft?.from || draft.to) { setDraft({ from: day }); return; }
          if (range?.from && range.to) {
            onChange(localDate(range.from.toISOString()).slice(0, 10), localDate(range.to.toISOString()).slice(0, 10));
            setOpen(false);
          }
        }}/>
      </div>
      {selected && <div className="date-time-actions"><Button size="sm" variant="ghost" onClick={() => {
        onChange('', ''); setOpen(false);
      }}>{t('Quitar periodo')}</Button></div>}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
