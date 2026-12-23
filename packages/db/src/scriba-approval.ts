import { and, eq, or } from 'drizzle-orm';
import { scribaExchanges } from './schema';
import { resolveDocumentRole } from './sharing';
import { hasRole } from './roles';
import type { Database } from './index';

export type ScribaApproval = { exchangeId: string; proposalId: string };
type Store = Database | Parameters<Parameters<Database['transaction']>[0]>[0];
/** The exchange cascades on either member's removal. Hold it until the document mutation commits. */
export async function activeScribaApproval(db: Store, approval: ScribaApproval, workspace: string, document: string, author: string, lock = false) {
  const t = scribaExchanges;
  const query = db.select({ kind: t.kind, authorId: t.authorId, recipientId: t.recipientId }).from(t).where(and(eq(t.id, approval.exchangeId), eq(t.proposalId, approval.proposalId),
    eq(t.workspaceId, workspace), eq(t.documentId, document), or(and(eq(t.kind, 'proposal'), eq(t.authorId, author)), and(eq(t.kind, 'request'), eq(t.recipientId, author))), eq(t.state, 'applying')));
  const [exchange] = await (lock ? query.for('share') : query);
  if (!exchange) return false;
  const role = await resolveDocumentRole(db, { workspaceId: workspace, documentId: document, userId: exchange.kind === 'request' ? exchange.authorId : exchange.recipientId }, lock);
  return hasRole(role, exchange.kind === 'request' ? 'viewer' : 'reader');
}
