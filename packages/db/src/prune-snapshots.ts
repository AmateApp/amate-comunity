import { config } from 'dotenv';
import { sql, TransactionRollbackError } from 'drizzle-orm';
import { closeDb, getDb } from './index';
import { documentSnapshots } from './schema';
import { pruneDocumentSnapshots } from './snapshot-retention';

// One-off backfill: the collaboration service prunes each document whenever it
// writes a snapshot, so this only matters for pages nobody edits any more.
// Dry run by default; pass --apply to delete. Uses .env.local (never production
// unless DATABASE_URL is deliberately pointed there).
config({ path: '../../.env.local', quiet: true });
const apply = process.argv.includes('--apply');
const database = getDb();
try {
  const candidates = await database.select({ documentId: documentSnapshots.documentId }).from(documentSnapshots)
    .groupBy(documentSnapshots.documentId).having(sql`count(*) > 1`);
  let total = 0;
  for (const { documentId } of candidates) {
    // Rolled back on dry runs so the count reflects exactly what --apply would delete.
    await database.transaction(async transaction => {
      total += await pruneDocumentSnapshots(transaction, documentId);
      if (!apply) transaction.rollback();
    }).catch((error: unknown) => { if (apply || !(error instanceof TransactionRollbackError)) throw error; });
  }
  console.info(`${apply ? 'Eliminados' : 'Se eliminarían'} ${total} snapshots automáticos de ${candidates.length} documentos.${apply ? '' : ' Usa --apply para confirmar.'}`);
} catch (error) {
  const failure = error as { code?: string; cause?: { code?: string } };
  console.error('Falló la poda de snapshots.', failure.code || failure.cause?.code || 'Revisa la conexión.');
  process.exitCode = 1;
} finally { await closeDb(); }
