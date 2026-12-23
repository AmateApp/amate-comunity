import { civilDay } from '@amate/editor';
import { z } from 'zod';
import { AppError } from '../errors';

export const day = z.iso.date().refine(text => text >= '0001-01-01');
export const instant = z.iso.datetime({ offset: true }).refine(text =>
  /(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(text) && Number.isFinite(Date.parse(text)) && !/\.\d{4}/.test(text));
export const invalid = () => new AppError('invalid_temporal', 'Revisa las fechas y los datos de vigencia.', 400);

// First millisecond beyond the civil day, including short/long days and
// midnight transitions. The UTC timestamp is only a binary search seed.
export function dayBoundary(date: string, timeZone: string) {
  const seed = Date.parse(day.parse(date) + 'T00:00:00Z');
  let lo = seed - 86400000, hi = seed + 2 * 86400000;
  while (lo + 1 < hi) {
    const mid = Math.floor((hi + lo) / 2);
    if (civilDay(new Date(mid), timeZone) <= date) lo = mid;
    else hi = mid;
  }
  if (civilDay(new Date(lo), timeZone) !== date) throw invalid();
  return hi;
}

export function temporalCut(input: { validAt?: string; knownAt?: string; knownThrough?: string }, timeZone: string, now: Date) {
  if (input.knownAt && input.knownThrough) throw invalid();
  const cut = input.knownThrough ? dayBoundary(input.knownThrough, timeZone) - 1
    : input.knownAt ? Date.parse(input.knownAt) : now.getTime();
  const knownAt = new Date(Math.min(now.getTime(), cut));
  const localDay = civilDay(knownAt, timeZone);
  return { knownAt: knownAt.toISOString(), timeZone, validAt: input.validAt ?? localDay, localDay };
}

type Entry = { entryId: string; revision: number; validFrom: string; validUntil: string | null; value: string | null };
/** Input is already restricted to one authorized topic and registration cutoff.
 * Corrections replace their logical entry before any dates are compared. */
export function intervals<T extends Entry>(events: T[]) {
  const latest = new Map<string, T>();
  for (const event of events)
    if ((latest.get(event.entryId)?.revision ?? 0) < event.revision) latest.set(event.entryId, event);
  const ordered = [...latest.values()].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  return ordered.map((entry, i) => {
    const next = ordered[i + 1]?.validFrom;
    const until = next && (!entry.validUntil || next < entry.validUntil) ? next : entry.validUntil;
    return { ...entry, until };
  });
}

export function applies(entry: { validFrom: string; until: string | null; value: string | null }, date: string) {
  return entry.value !== null && entry.validFrom <= date && (!entry.until || date < entry.until);
}
