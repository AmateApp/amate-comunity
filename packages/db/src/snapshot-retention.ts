import { and, eq, inArray } from 'drizzle-orm';
import { documentSnapshots } from './schema';
import type { Database } from './index';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Store = Database | Transaction;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/**
 * Only snapshots taken on a timer or on disconnect are thinned out. Versions a
 * person asked for or that guard a destructive action (`created`, `manual`,
 * `before-delete`, `before-restore`) are always kept.
 */
export const PRUNABLE_SNAPSHOT_REASONS: readonly string[] = ['automatic', 'disconnect'];

/** Every automatic snapshot of the last day is kept; then one per day; past this, one per week. */
export const SNAPSHOT_RETENTION = { keepAllFor: DAY, dailyFor: 30 * DAY } as const;

export interface SnapshotRetentionRow { id: string; reason: string; createdAt: Date }

/**
 * Pure retention policy: returns the ids that may be deleted. The newest
 * snapshot is never returned because it is the base `loadDocument` replays
 * pending updates onto. Buckets use UTC days and Monday-based UTC weeks.
 */
export function prunableSnapshotIds(rows: readonly SnapshotRetentionRow[], now: Date = new Date()): string[] {
  const ordered = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const kept = new Set<string>();
  const prunable: string[] = [];
  ordered.forEach((row, index) => {
    const age = now.getTime() - row.createdAt.getTime();
    if (!PRUNABLE_SNAPSHOT_REASONS.includes(row.reason) || age < SNAPSHOT_RETENTION.keepAllFor) return;
    const time = row.createdAt.getTime();
    // 1970-01-01 was a Thursday: shifting by three days aligns buckets to Mondays.
    const bucket = age < SNAPSHOT_RETENTION.dailyFor ? `d${Math.floor(time / DAY)}` : `w${Math.floor((time + 3 * DAY) / WEEK)}`;
    // The newest row is always kept and represents its own period.
    if (index > 0 && kept.has(bucket)) prunable.push(row.id);
    else kept.add(bucket);
  });
  return prunable;
}

/**
 * Deletes the automatic snapshots of one document that the retention policy no
 * longer needs. Run it inside the transaction (and per-document mutex) that
 * writes snapshots, so no concurrent writer can observe a half-pruned history.
 */
export async function pruneDocumentSnapshots(database: Store, documentId: string, now: Date = new Date()): Promise<number> {
  const rows = await database.select({ id: documentSnapshots.id, reason: documentSnapshots.reason, createdAt: documentSnapshots.createdAt })
    .from(documentSnapshots).where(eq(documentSnapshots.documentId, documentId));
  const ids = prunableSnapshotIds(rows, now);
  if (!ids.length) return 0;
  await database.delete(documentSnapshots).where(and(eq(documentSnapshots.documentId, documentId), inArray(documentSnapshots.id, ids)));
  return ids.length;
}
