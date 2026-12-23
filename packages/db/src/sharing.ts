import { isNull, and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { documentShares, documents, workspaceMembers } from './schema';
import { strongerRole, type Role } from './roles';
import type { Database } from './index';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Store = Database | Transaction;

export function scribaMemoryRole(entry: string | null): Role {
  return entry === 'notes' ? 'editor' : 'reader';
}

/** Set-query equivalent of resolveDocumentRole for ordinary document reads. */
export function readableDocument(userId: string | SQL, documentId: SQL, workspaceId: SQL, minimum: 'viewer' | 'reader' = 'viewer'): SQL {
  const memberRole = minimum === 'reader' ? sql`and m.role <> 'viewer'` : sql``;
  const shareRole = minimum === 'reader' ? sql`and s.role <> 'viewer'` : sql``;
  return sql`(exists (select 1 from documents guard where guard.id = ${documentId} and guard.scriba_memory_owner is null)
    and (exists (select 1 from workspace_members m where m.user_id = ${userId} and m.workspace_id = ${workspaceId} ${memberRole})
    or exists (with recursive chain(id, parent_id, depth) as (
      select d.id, d.parent_id, 0 from documents d where d.id = ${documentId} and d.workspace_id = ${workspaceId}
      union all select d.id, d.parent_id, c.depth + 1 from documents d join chain c on d.id = c.parent_id
      where d.workspace_id = ${workspaceId} and c.depth < 256
    ) select 1 from document_shares s join chain c on c.id = s.document_id
      where s.user_id = ${userId} and s.workspace_id = ${workspaceId} ${shareRole})))`;
}

/**
 * A document followed by its ancestors, nearest first. The depth bound also
 * ends the walk if the tree ever held a cycle.
 */
export async function documentChain(database: Store, workspaceId: string, documentId: string): Promise<string[]> {
  const chain = await database.execute<{ id: string }>(sql`
    with recursive chain(id, parent_id, depth) as (
      select id, parent_id, 0 from documents where id = ${documentId} and workspace_id = ${workspaceId}
      union all
      select d.id, d.parent_id, c.depth + 1 from documents d join chain c on d.id = c.parent_id
      where d.workspace_id = ${workspaceId} and c.depth < 256
    ) select id from chain order by depth`);
  return chain.rows.map(row => row.id);
}

/**
 * Current role of a person on one document: their workspace membership, raised
 * by any share on the document or on one of its ancestors. The web application
 * and the collaboration server both authorize through this single query.
 *
 * With `lock`, the document, membership and share rows that grant the access
 * stay share-locked until the transaction ends, so a revocation cannot race a
 * write that was authorized by them.
 */
export async function resolveDocumentRole(database: Store, input: { documentId: string; workspaceId: string; userId: string; pageOnly?: boolean; includeDeleted?: boolean; allowScribaMemory?: boolean }, lock = false): Promise<Role | undefined> {
  const source = database.select({ id: documents.id, memoryOwner: documents.scribaMemoryOwner, memoryEntry: documents.scribaMemoryEntry }).from(documents).where(and(
    eq(documents.id, input.documentId), eq(documents.workspaceId, input.workspaceId),
    or(isNull(documents.scribaMemoryOwner), input.allowScribaMemory ? eq(documents.scribaMemoryOwner, input.userId) : undefined),
    input.pageOnly ? eq(documents.kind, 'page') : undefined,
    input.includeDeleted ? undefined : sql`${documents.deletedAt} is null`,
  ));
  const [document] = await (lock ? source.for('share') : source);
  if (!document) return undefined;
  const membership = database.select({ role: workspaceMembers.role }).from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, input.workspaceId), eq(workspaceMembers.userId, input.userId)));
  const [member] = await (lock ? membership.for('share') : membership);
  if (document.memoryOwner) return member ? scribaMemoryRole(document.memoryEntry) : undefined;
  const ids = await documentChain(database, input.workspaceId, input.documentId);
  const granted = database.select({ role: documentShares.role }).from(documentShares)
    .where(and(eq(documentShares.userId, input.userId), eq(documentShares.workspaceId, input.workspaceId), inArray(documentShares.documentId, ids)));
  const shares = ids.length ? await (lock ? granted.for('share') : granted) : [];
  return shares.reduce<Role | undefined>((role, share) => strongerRole(role, share.role), member?.role);
}
