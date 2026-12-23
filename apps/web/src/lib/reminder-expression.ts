import { TASK_TITLE_LIMIT } from './task-types';

const weekdays = [
  ['domingo', 'sunday'], ['lunes', 'monday'], ['martes', 'tuesday'], ['miércoles', 'wednesday'],
  ['jueves', 'thursday'], ['viernes', 'friday'], ['sábado', 'saturday'],
];
const numbers = [
  ['cero', 'zero'], ['un', 'uno', 'una', 'one', 'a', 'an'], ['dos', 'two'], ['tres', 'three'],
  ['cuatro', 'four'], ['cinco', 'five'], ['seis', 'six'], ['siete', 'seven'], ['ocho', 'eight'],
  ['nueve', 'nine'], ['diez', 'ten'], ['once', 'eleven'], ['doce', 'twelve'],
];

const weekday = weekdays.flat().join('|').replace('miércoles', 'mi[eé]rcoles').replace('sábado', 's[aá]bado');
const numberWords = numbers.flat().filter(word => !['un', 'a', 'an'].includes(word)).join('|');
const hourPattern = String.raw`(?:\d{1,2}|${numberWords})`;
const day = String.raw`(?:(?:el|on)\s+)?(?:pasado\s+ma[ñn]ana|(?:the\s+)?day\s+after\s+tomorrow|hoy|today|ma[ñn]ana|tomorrow|(?:(?:next|this|este|pr[oó]ximo)\s+)?(?:${weekday})|\d{4}-\d{2}-\d{2})`;
const daypart = String.raw`(?:(?:por|de)\s+la\s+(?:ma[ñn]ana|tarde|noche)|(?:in\s+the\s+)?(?:morning|afternoon|evening)|at\s+night)`;
const clock = String.raw`(?:(?:a(?:\s+las?)?|al|at|around)\s+)?(?:mediod[ií]a|noon|medianoche|midnight|${hourPattern}(?:[:.]\d{2})?(?:\s*(?:[ap](?:m|\.\s*m\.?)|${daypart}))?)`;
const clockParts = new RegExp(String.raw`^(${hourPattern})(?:[:.](\d{2}))?\s*(.*)$`, 'iu');
const relative = String.raw`(?:en|in)\s+(?<amount>\d{1,4}|(?:${numberWords}|un|an?)\b)\s*(?<unit>minutos?|minutes?|mins?|horas?|hours?|hrs?|h|d[ií]as?|days?|semanas?|weeks?)`;
const schedule = String.raw`(?:${relative}|(?<dayFirst>${day})(?:\s+(?<daypart>${daypart}))?(?:,?\s+(?<clockLast>${clock}))?|(?<clockFirst>${clock})(?:\s+(?:de\s+)?(?<dayLast>${day}))?)`;
const datePattern = new RegExp('^' + schedule + '$', 'iu');
const keyword = String.raw`(?:recordar(?:me)?|recu[eé]rdame|recordatorio|avisar(?:me)?|av[ií]same|remind(?:\s+me|er)?|notify\s+me)`;
const inlinePattern = new RegExp(String.raw`(?<![\p{L}\p{N}_@/])@?${keyword}(?:\s*:\s*|\s+)(?:(?:para|for)\s+)?(?<expression>${schedule})(?![\p{L}\p{N}_:/-])`, 'giu');
const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ');
const numberValue = (text: string) => /^\d+$/.test(text) ? Number(text) : numbers.findIndex(words => words.includes(text.toLowerCase()));

function resolveDate(parts: Record<string, string>, now: Date) {
  const result = new Date(now);
  if (parts.amount) {
    const amount = numberValue(parts.amount);
    const unit = parts.unit[0].toLowerCase();
    if (unit === 'd' || unit === 's' || unit === 'w') result.setDate(result.getDate() + amount * (unit === 'd' ? 1 : 7));
    else result.setTime(result.getTime() + amount * (unit === 'h' ? 60 : 1) * 60_000);
    result.setSeconds(0, 0);
    return result;
  }

  const day = fold(parts.dayFirst ?? parts.dayLast ?? '').replace(/^(?:el|on) /, '');
  if (day === 'manana' || day === 'tomorrow') result.setDate(result.getDate() + 1);
  else if (day === 'pasado manana' || day.endsWith('day after tomorrow')) result.setDate(result.getDate() + 2);
  else if (/^\d{4}-/.test(day)) {
    const [year, month, date] = day.split('-').map(Number);
    result.setFullYear(year, month - 1, date);
    if (year < 1000 || result.getMonth() !== month - 1 || result.getDate() !== date) return null;
  } else if (day && day !== 'hoy' && day !== 'today') {
    const name = day.split(' ').at(-1)!;
    const weekday = weekdays.findIndex(names => names.some(value => fold(value) === name));
    const offset = (weekday - result.getDay() + 7) % 7;
    result.setDate(result.getDate() + (offset || (/^(this|este) /.test(day) ? 0 : 7)));
  }

  const periodOfDay = fold(parts.daypart ?? '');
  const defaultHour = /afternoon|tarde/.test(periodOfDay) ? '3' : /evening|night|noche/.test(periodOfDay) ? '8' : '9';
  const time = fold(parts.clockFirst ?? parts.clockLast ?? defaultHour).replace(/^(?:a(?: las?)?|al|at|around) /, '');
  let hour = 0, minute = 0;
  if (time === 'mediodia' || time === 'noon') hour = 12;
  else if (time !== 'medianoche' && time !== 'midnight') {
    const [, hours, minutes, clockPeriod] = clockParts.exec(time)!;
    const period = clockPeriod || periodOfDay;
    hour = numberValue(hours);
    minute = Number(minutes ?? 0);
    if (hour > 23 || minute > 59 || (period && (hour < 1 || hour > 12))) return null;
    if (period) hour = hour % 12 + (/^p\.?m|afternoon|evening|night|tarde|noche/.test(period) ? 12 : 0);
  }
  result.setHours(hour, minute, 0, 0);
  if (!day && result <= now) result.setDate(result.getDate() + 1);
  return result.getHours() === hour && result.getMinutes() === minute ? result : null;
}

/** Resolve local wall time once, when the member schedules the reminder. */
export function reminderDate(expression: string, now = new Date()): Date | null {
  const match = datePattern.exec(expression.trim());
  return match?.groups ? resolveDate(match.groups, now) : null;
}

export function findTaskReminder(title: string) {
  for (const match of title.matchAll(inlinePattern)) {
    const expression = match.groups!.expression;
    if (numberValue(expression) >= 0 || /\b(?:no|sin|do not|don['’]t|never)\s+(?:me\s+)?$/iu.test(title.slice(0, match.index))) continue;
    const end = match.index + match[0].length;
    // An incomplete or invalid clock must not silently fall back to the day at 09:00.
    if (/^(?:\.\d|,?\s+(?:at\b|around\b|a las?\b|\d|am\b|pm\b|de la\b))/iu.test(title.slice(end))) continue;
    return { start: match.index, end, expression, text: match[0] };
  }
  return null;
}

/** Keep the rest of the member's title verbatim when the linked time is changed. */
export function rescheduledTitle(title: string, localDateTime: string) {
  const match = findTaskReminder(title);
  if (!match) return title;
  const updated = title.slice(0, match.end - match.expression.length) + localDateTime.replace('T', ' ') + title.slice(match.end);
  // A title at the API limit still supports changing the independent reminder.
  return updated.length <= TASK_TITLE_LIMIT ? updated : title;
}
