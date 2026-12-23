import { describe, expect, it } from 'vitest';
import { findTaskReminder, reminderDate, rescheduledTitle } from '../reminder-expression';

describe('inline reminder dates use local calendar days and times', () => {
  const friday = new Date(2026, 10, 27, 12, 0);
  it.each([
    ['mañana a las 9', 28, 9, 0], ['hoy a la 1 pm', 27, 13, 0], ['tomorrow', 28, 9, 0],
    ['next Monday at 12am', 30, 0, 0], ['lunes 14:30', 30, 14, 30], ['09:05', 28, 9, 5],
    ['2026-11-29 12pm', 29, 12, 0],
    ['en 15 minutos', 27, 12, 15], ['in 13 hours', 28, 1, 0], ['en 2 días', 29, 12, 0],
    ['at 9', 28, 9, 0], ['este viernes a las 16', 27, 16, 0],
    ['a las 8am de mañana', 28, 8, 0], ['at 8 a.m. tomorrow', 28, 8, 0],
    ['pasado mañana a mediodía', 29, 12, 0], ['at noon on Sunday', 29, 12, 0],
    ['mañana a las 3 de la tarde', 28, 15, 0], ['tomorrow morning at 8', 28, 8, 0],
    ['tomorrow afternoon', 28, 15, 0], ['mañana por la noche', 28, 20, 0],
    ['en una hora', 27, 13, 0], ['in an hour', 27, 13, 0],
    ['a las ocho de mañana', 28, 8, 0], ['tomorrow at eight', 28, 8, 0],
    ['el lunes a las 8.30', 30, 8, 30], ['in two hours', 27, 14, 0],
    ['en 30min', 27, 12, 30], ['al mediodía de mañana', 28, 12, 0],
  ] as const)('parses %s', (expression, day, hours, minutes) => {
    expect(reminderDate(expression, friday)).toEqual(new Date(2026, 10, day, hours, minutes));
  });
  it.each(['', '2026-02-31', 'today 25:00', 'tomorrow 9:75', '13pm', 'tomorrow-ish'])('rejects %s', expression => {
    expect(reminderDate(expression, friday)).toBeNull();
  });
});

describe('a reminder embedded in a task title', () => {
  it.each([
    ['Tengo que leer este documento. Recordar a las 8am de mañana', 'Recordar a las 8am de mañana'],
    ['📗 Recuérdame mañana a las 9, antes de salir.', 'Recuérdame mañana a las 9'],
    ['Read. Remind me at 8am tomorrow. Bring notes.', 'Remind me at 8am tomorrow'],
    ['Review (REMINDER: Friday at 2pm).', 'REMINDER: Friday at 2pm'],
    ['Avísame en 15 minutos y revisamos.', 'Avísame en 15 minutos'],
    ['Review. @remind in 20 minutes.', '@remind in 20 minutes'],
    ['Notify me on 2026-12-04 at noon', 'Notify me on 2026-12-04 at noon'],
  ])('preserves the exact clickable words in %s', (title, text) => {
    const match = findTaskReminder(title)!;
    expect(title.slice(match.start, match.end)).toBe(text);
    expect(reminderDate(match.expression)).toBeInstanceOf(Date);
  });

  it.each(['Leer el documento mañana', 'Recordar el título', 'Recordar 3 puntos',
    'Unrecorded reminder notes', 'someone@remind tomorrow', 'Revisar /remind tomorrow',
    'No recordar mañana', 'Don’t remind me tomorrow', 'Remind me tomorrow-ish', 'Reminder tomorrow at dawn',
  ])('keeps ordinary text as a task: %s', title => expect(findTaskReminder(title)).toBeNull());

  it('updates just the time expression, keeping punctuation and adjacent text', () => {
    const title = '📗 Read. Remind me tomorrow at 8am. Then share.';
    const updated = rescheduledTitle(title, '2026-12-07T15:15');
    expect(updated).toBe('📗 Read. Remind me 2026-12-07 15:15. Then share.');
    expect(reminderDate(findTaskReminder(updated)!.expression)).toEqual(new Date(2026, 11, 7, 15, 15));
  });

  it('preserves a full-length title if the updated date would exceed the limit', () => {
    const title = ' Recordar mañana'.padStart(500, 'x');
    expect(findTaskReminder(title)?.expression).toBe('mañana');
    expect(rescheduledTitle(title, '2026-12-07T15:15')).toBe(title);
  });
});
