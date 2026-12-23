'use client';

import { useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { DayPicker } from 'react-day-picker';
import { enUS, es } from 'react-day-picker/locale';
import { clientLocale, useT } from '@/i18n/client';
import { Button } from './button';
import 'react-day-picker/style.css';
import './date-time-picker.css';

export function localDate(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function dateValue(value: string, original: string | null | undefined, invalidMessage: string) {
  if (!value) return null;
  // Keep the original instant, even during a DST overlap, when the field is untouched.
  if (original && localDate(original) === value) return original;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || localDate(date.toISOString()) !== value) throw new Error(invalidMessage);
  return date.toISOString();
}

export function DateTimePicker({ id, label, value, onChange, disabled, clearable, trigger, readOnlyInstant, onCloseAutoFocus, children }: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void | Promise<void>;
  disabled?: boolean;
  clearable?: boolean;
  trigger?: ReactElement;
  readOnlyInstant?: string;
  children?: ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useT(), locale = clientLocale(), timeId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [time, setTime] = useState('09:00');
  const pending = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [date, clock] = value.split('T');
  const selected = draft ? new Date(draft + 'T12:00') : undefined;
  const year = new Date().getFullYear();
  const selectedYear = selected?.getFullYear() ?? year;

  function changeOpen(next: boolean) {
    if (pending.current) return;
    if (next) {
      setDraft(date);
      setTime(clock || '09:00');
      setError('');
    }
    setOpen(next);
  }

  async function commit(value: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try { await onChange(value); setOpen(false); }
    catch (cause) { setError((cause as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }

  return <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild>
      {trigger ?? <Button id={id} variant="outline" className="date-time-trigger" disabled={disabled}>
        <CalendarDays size={16} aria-hidden="true" />
        {date ? <span>{new Date(date + 'T12:00').toLocaleDateString(locale, { dateStyle: 'medium' })} · {clock}</span>
          : <span className="muted">{t('Elegir fecha y hora')}</span>}
        {!disabled && <ChevronDown size={14} aria-hidden="true" />}
      </Button>}
    </Popover.Trigger>
    <Popover.Portal><Popover.Content className="date-time-popover" align="start" sideOffset={6} collisionPadding={12} aria-label={label}
      onCloseAutoFocus={onCloseAutoFocus}>
      {readOnlyInstant
        ? <time dateTime={readOnlyInstant}>{new Date(readOnlyInstant).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'long' })}</time>
        : <fieldset disabled={busy}>
          <DayPicker className="date-time-calendar" mode="single" required autoFocus
            locale={locale === 'es' ? es : enUS} selected={selected} defaultMonth={selected}
            labels={{
              labelNav: () => t('Calendario'),
              labelPrevious: () => t('Mes anterior'),
              labelNext: () => t('Mes siguiente'),
              labelMonthDropdown: () => t('Elegir mes'),
              labelYearDropdown: () => t('Elegir año'),
              labelDayButton: (day, modifiers) => day.toLocaleDateString(locale, { dateStyle: 'full' })
                + (modifiers.today ? ' · ' + t('Hoy') : ''),
            }}
            captionLayout="dropdown" navLayout="around" startMonth={new Date(Math.min(year - 100, selectedYear), 0)}
            endMonth={new Date(Math.max(year + 100, selectedYear), 11)}
            onSelect={day => setDraft(localDate(day.toISOString()).slice(0, 10))} />
          <div className="date-time-controls">
            <label htmlFor={timeId} className="field-label">{t('Hora')}</label>
            <input id={timeId} className="input" type="time" value={time} onChange={event => setTime(event.target.value)} />
            <p className="field-help">{t('Hora local ({{zone}})', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</p>
            <div className="date-time-actions">
              {clearable && date && <Button size="sm" variant="ghost" onClick={() => void commit('')}>{t('Quitar fecha')}</Button>}
              <Button size="sm" disabled={!draft || !time} onClick={() => void commit(draft + 'T' + time)}>{t('Aplicar')}</Button>
            </div>
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
        </fieldset>}
      {children}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
