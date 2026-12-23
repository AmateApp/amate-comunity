import { and, asc, eq, inArray, isNotNull, lte, notInArray, sql } from 'drizzle-orm';
import { assetCleanupFiles as files, assetCleanupJobs as jobs, documents, getDb, lockWorkspaceMedia, tryWorkspaceLock, workspaces, type Database } from '@amate/db';
import { deleteCleanupAsset, listCleanupAssets } from './image-storage';
import { retainedDocumentMedia } from './retained-document-media';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Job = typeof jobs.$inferSelect;
const retryAt = sql`now() + interval '5 minutes'`;
const revisitAt = sql`now() + interval '1 day'`;
const due = sql`now()`;
const timeout = () => AbortSignal.timeout(10_000);

export async function queueWorkspaceAssetCleanup(tx: Tx, workspaceId: string) {
  // The caller has revoked the entire workspace under its tree lock. Its root
  // prefix now also covers branding and any interrupted document inventories.
  await tx.delete(jobs).where(eq(jobs.workspaceId, workspaceId));
  await tx.insert(jobs).values({ prefix: `images/${workspaceId}/`, workspaceId });
}

async function inventoryPage(tx: Tx, job: Job) {
  const page = await listCleanupAssets(job.prefix, job.cursor ?? undefined, 128, timeout());
  if (page.hasMore && (!page.cursor || page.cursor === job.cursor)) throw new Error('Incomplete media listing');
  const entries = page.blobs.map(blob => {
    const name = blob.pathname.slice(job.prefix.length);
    if (!blob.pathname.startsWith(job.prefix) || name.split('/').some(part => !part || part === '.' || part === '..') ||
        (job.documentId && name.includes('/')) || !Number.isSafeInteger(blob.size) || blob.size < 0) {
      throw new Error('Unexpected object in media listing');
    }
    return { prefix: job.prefix, name, versionId: blob.versionId ?? '', bytes: blob.size };
  });
  if (entries.length) await tx.insert(files).values(entries).onConflictDoNothing();
  if (job.documentId) {
    const total = sql`(select coalesce(sum(bytes), 0) from asset_cleanup_files where prefix = ${job.prefix})`;
    // A partial list only establishes a lower bound. A complete one confirms
    // missing objects and repairs old counters, including spaces over quota.
    await tx.execute(sql`select set_config('amate.recount_storage', 'on', true)`);
    await tx.update(documents).set({ assetBytes: page.hasMore ? sql`greatest(${documents.assetBytes}, ${total})` : total })
      .where(and(eq(documents.id, job.documentId), eq(documents.workspaceId, job.workspaceId), isNotNull(documents.purgedAt)));
  }
  await tx.update(jobs).set({ cursor: page.hasMore ? page.cursor : null, listed: !page.hasMore, listFailures: 0, nextAttemptAt: due }).where(eq(jobs.prefix, job.prefix));
}

function versions(batch: (typeof files.$inferSelect)[]) {
  return sql`(${files.name}, ${files.versionId}) in (${sql.join(batch.map(file => sql`(${file.name}, ${file.versionId})`), sql`, `)})`;
}

async function removeBatch(tx: Tx, job: Job) {
  const batch = await tx.select().from(files).where(and(eq(files.prefix, job.prefix), lte(files.nextAttemptAt, due)))
    .orderBy(asc(files.nextAttemptAt), asc(files.name), asc(files.versionId)).limit(8);
  const names = batch.map(file => file.name);
  const retained = job.documentId && batch.length ? await retainedDocumentMedia(tx, job.workspaceId, job.documentId, names) : new Set<string>();
  const unreferenced = batch.filter(file => !retained.has(file.name));
  const results = await Promise.allSettled(unreferenced.map(file => deleteCleanupAsset(job.prefix + file.name, file.versionId, timeout())));
  const removed = unreferenced.filter((_, i) => results[i].status === 'fulfilled');
  const failed = unreferenced.filter((_, i) => results[i].status === 'rejected');
  const scope = eq(files.prefix, job.prefix);
  if (retained.size) await tx.update(files).set({ nextAttemptAt: revisitAt }).where(and(scope, inArray(files.name, [...retained])));
  if (failed.length) await tx.update(files).set({ nextAttemptAt: retryAt }).where(and(scope, versions(failed)));
  if (removed.length) {
    await tx.delete(files).where(and(scope, versions(removed)));
    if (job.documentId) {
      const bytes = removed.reduce((total, file) => total + file.bytes, 0);
      await tx.update(documents).set({ assetBytes: sql`${documents.assetBytes} - ${bytes}` })
        .where(and(eq(documents.id, job.documentId), eq(documents.workspaceId, job.workspaceId), isNotNull(documents.purgedAt)));
    }
  }
  const [next] = await tx.select({ at: files.nextAttemptAt, retainedOnly: sql<boolean>`${files.nextAttemptAt} > ${retryAt}` })
    .from(files).where(scope).orderBy(asc(files.nextAttemptAt)).limit(1);
  if (next) {
    // Only referenced keys are deferred past the provider retry interval. List
    // their prefix afresh on the next visit: e.g. an S3 lifecycle rule can
    // expire a noncurrent version. Its bytes stay charged until that listing completes.
    if (next.retainedOnly) await tx.delete(files).where(scope);
    await tx.update(jobs).set({ listed: !next.retainedOnly, nextAttemptAt: next.at }).where(eq(jobs.prefix, job.prefix));
  } else await tx.delete(jobs).where(eq(jobs.prefix, job.prefix));
  return { removed: removed.length, failed: failed.length };
}

async function step(workspaceId: string, prefix: string) {
  return getDb().transaction(async tx => {
    // Tree mutations take this same lock. Leave a busy workspace for the next run.
    if (!await tryWorkspaceLock(tx, workspaceId)) return null;
    const [job] = await tx.select().from(jobs).where(and(eq(jobs.prefix, prefix), lte(jobs.nextAttemptAt, due))).for('update');
    if (!job) return { removed: 0, failed: 0 };
    // A savepoint rolls back incomplete listings and DB writes. An uncertain
    // provider delete can safely run again against the same immutable key.
    try {
      return await tx.transaction(async inner => {
        await inner.execute(sql`set local lock_timeout = '5s'`);
        if (job.prefix !== `images/${workspaceId}/` + (job.documentId ? job.documentId + '/' : '')) throw new Error('Invalid cleanup prefix');
        if (job.documentId) {
          const [source] = await inner.select({ purgedAt: documents.purgedAt }).from(documents)
            .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, job.documentId)));
          if (source && !source.purgedAt) throw new Error('Document is still recoverable');
        } else {
          const [live] = await inner.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId));
          if (live) throw new Error('Workspace is still active');
        }
        if (job.listed) {
          if (job.documentId) await lockWorkspaceMedia(inner, workspaceId, true);
          return removeBatch(inner, job);
        }
        await inventoryPage(inner, job);
        return { removed: 0, failed: 0 };
      });
    } catch (error) {
      console.warn('Media cleanup deferred', { prefix, cause: error instanceof Error ? error.name : 'unknown' });
      // An opaque continuation can expire while a worker is offline. Retry
      // transient errors in place, then rebuild the inventory without releasing quota.
      const restart = !job.listed && job.cursor && job.listFailures >= 2;
      if (restart) await tx.delete(files).where(eq(files.prefix, prefix));
      await tx.update(jobs).set({ nextAttemptAt: retryAt, cursor: restart ? null : job.cursor,
        listFailures: job.listed || restart ? 0 : job.listFailures + 1 }).where(eq(jobs.prefix, prefix));
      return { removed: 0, failed: 1 };
    }
  });
}

/** Each transaction commits one provider page or at most eight individual deletes. */
export async function processAssetCleanup(options: { prefix?: string; maxSteps?: number } = {}) {
  const totals = { steps: 0, removed: 0, failed: 0 };
  const limit = options.maxSteps ?? 32;
  const deadline = Date.now() + 60_000;
  const busy = new Set<string>();
  while (totals.steps < limit && Date.now() < deadline) {
    const dueJobs = await getDb().select({ prefix: jobs.prefix, workspaceId: jobs.workspaceId }).from(jobs)
      .where(and(lte(jobs.nextAttemptAt, due), options.prefix ? eq(jobs.prefix, options.prefix) : undefined,
        busy.size ? notInArray(jobs.workspaceId, [...busy]) : undefined))
      .orderBy(asc(jobs.nextAttemptAt), asc(jobs.prefix)).limit(Math.min(8, limit - totals.steps));
    if (!dueJobs.length) break;
    for (const job of dueJobs) {
      const result = await step(job.workspaceId, job.prefix);
      if (!result) { busy.add(job.workspaceId); continue; }
      totals.steps++;
      totals.removed += result.removed;
      totals.failed += result.failed;
      if (Date.now() >= deadline) break;
    }
  }
  return totals;
}
