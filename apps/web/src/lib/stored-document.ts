import { documentSnapshots, documentUpdates, type Database } from '@amate/db';
import { asc, desc, eq } from 'drizzle-orm';
import * as Y from 'yjs';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Read inside one consistent transaction so compaction cannot separate a snapshot from its update log. */
export async function loadStoredDocument(tx: Transaction, documentId: string) {
  const [snapshot] = await tx.select({ state: documentSnapshots.state }).from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, documentId)).orderBy(desc(documentSnapshots.createdAt), desc(documentSnapshots.id)).limit(1);
  const updates = await tx.select({ update: documentUpdates.update }).from(documentUpdates)
    .where(eq(documentUpdates.documentId, documentId)).orderBy(asc(documentUpdates.id));
  if (!snapshot && !updates.length) return null;
  const doc = new Y.Doc();
  try {
    if (snapshot) Y.applyUpdate(doc, snapshot.state);
    for (const row of updates) Y.applyUpdate(doc, row.update);
    return doc;
  } catch (error) { doc.destroy(); throw error; }
}
