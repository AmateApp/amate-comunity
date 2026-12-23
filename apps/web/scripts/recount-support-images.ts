import { listImageAssets } from '../src/lib/image-storage';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { closeDb, documents, getDb } from '@amate/db';

// Reconcile active or trashed document media after applying 0014. Each document is
// read again under the same row lock taken by uploads. Metadata only, no downloads.
const seen = new Set<string>();
let cursor: string | undefined;
try {
  do {
    const page = await listImageAssets('images/', cursor);
    for (const blob of page.blobs) {
      const [root, w, id, name, ...extra] = blob.pathname.split('/');
      if (root !== 'images' || !w || !id || extra.length || !name) continue;
      const prefix = `images/${w}/${id}/`;
      if (seen.has(prefix)) continue;
      seen.add(prefix);
      await getDb().transaction(async (tx) => {
        const [doc] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.workspaceId, w), eq(documents.id, id), isNull(documents.purgedAt)))
          .for('update');
        if (!doc) return;
        let next: string | undefined,
          size = 0;
        do {
          const batch = await listImageAssets(prefix, next);
          for (const file of batch.blobs)
            if (file.pathname.startsWith(prefix) && !file.pathname.slice(prefix.length).includes('/'))
              size += file.size;
          next = batch.hasMore ? batch.cursor : undefined;
        } while (next);
        await tx.execute(sql`select set_config('amate.recount_storage','on',true)`);
        await tx.update(documents).set({ assetBytes: size }).where(eq(documents.id, id));
      });
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  console.log('Document media directories reconciled:', seen.size);
} finally {
  await closeDb();
}
