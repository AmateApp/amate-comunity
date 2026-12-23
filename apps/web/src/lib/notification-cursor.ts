import { sql, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';

const sequence = z.string().refine(value => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n);
function validCursor(value: string, includeRequests: boolean) {
  const parts = value.split('~');
  if (parts.length === 1) return sequence.safeParse(value).success;
  const serial = includeRequests ? parts[1].replace(/^-/, '') : parts[1];
  return parts.length === 2 && z.iso.datetime({ precision: 6 }).safeParse(parts[0]).success && sequence.safeParse(serial).success;
}
export const inboxCursor = z.string().max(50).refine(value => validCursor(value, false));
export const webInboxCursor = z.string().max(50).refine(value => validCursor(value, true));

export function cursorTime(date: SQLWrapper) {
  return sql<string>`to_char(${date} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}
export function beforeCursor(cursor: string | undefined, date: SQLWrapper, serial: SQLWrapper) {
  if (!cursor) return;
  const [time, tie] = cursor.split('~');
  return tie ? sql`(${date}, ${serial}) < (${time}::timestamptz, ${tie}::bigint)`
    : sql`${serial} > 0 and ${serial} < ${time}::bigint`;
}
export type TimelineRow<T> = { time: string; sequence: bigint; entry: T };
export function timelinePage<T>(rows: TimelineRow<T>[], limit: number) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { items: page.map(row => row.entry), nextCursor: rows.length > limit && last ? last.time + '~' + last.sequence : null };
}
