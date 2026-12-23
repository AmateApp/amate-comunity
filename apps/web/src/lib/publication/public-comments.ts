import { communityReleases as copies } from '@amate/db';
import { visitorFilter } from './site-access';
import { and, desc, eq, lt, sql, isNull } from 'drizzle-orm';
import { documents, getDb, publicDocumentComments, user, workspaceMembers } from '@amate/db';
import { AppError } from '../errors';
import { workspaceLock } from '../service';
import type { Reader } from '../usage/resources';
import type { PublicComment, PublicCommentPage } from './public-comment-types';

const pageSize = 30;
type Page = { workspaceId: string; documentId: string };
const missing = () => new AppError('not_found', 'No se encontró la página.', 404);

async function requirePublicPage(db: Reader, { workspaceId, documentId }: Page) {
  {
    const gate = await visitorFilter(workspaceId, true);
    if (!gate) throw missing();
    const [row] = await db.select({ id: documents.id }).from(documents).innerJoin(copies, eq(copies.documentId, documents.id))
      .where(and(gate.condition, eq(documents.id, documentId), eq(documents.kind, 'page')));
    if (!row) throw missing();
    return gate.siteId;
  }
}

async function canModerate(db: Reader, workspaceId: string, userId?: string) {
  if (!userId) return false;
  const [member] = await db.select({ role: workspaceMembers.role }).from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  return member?.role === 'admin';
}

export async function listPublicComments(page: Page, userId?: string, before?: bigint): Promise<PublicCommentPage> {
  return getDb().transaction(async tx => {
    const siteId = await requirePublicPage(tx, page);
    const scope = siteId ? eq(publicDocumentComments.siteId, siteId) : isNull(publicDocumentComments.siteId);
    const moderator = await canModerate(tx, page.workspaceId, userId);
    const rows = await tx.select({
      id: publicDocumentComments.id,
      sequence: publicDocumentComments.sequence,
      body: publicDocumentComments.body,
      name: sql<string>`case when lower(trim(${user.name})) = lower(${user.email}) then '' else ${user.name} end`,
      createdAt: publicDocumentComments.createdAt,
      author: publicDocumentComments.userId,
    }).from(publicDocumentComments).innerJoin(user, eq(user.id, publicDocumentComments.userId))
      .where(and(scope, eq(publicDocumentComments.documentId, page.documentId),
        before === undefined ? undefined : lt(publicDocumentComments.sequence, before)))
      .orderBy(desc(publicDocumentComments.sequence)).limit(pageSize + 1);
    const visible = rows.slice(0, pageSize);
    return {
      comments: visible.map(row => ({
        id: row.id, body: row.body, name: row.name, createdAt: row.createdAt.toISOString(),
        canDelete: moderator || row.author === userId,
      })),
      next: rows.length > pageSize ? visible.at(-1)!.sequence.toString() : null,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function addPublicComment(page: Page, userId: string, input: { id: string; body: string }): Promise<PublicComment> {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, page.workspaceId);
    const siteId = await requirePublicPage(tx, page);
    const scope = siteId ? eq(publicDocumentComments.siteId, siteId) : isNull(publicDocumentComments.siteId);
    const [author] = await tx.select({ name: user.name, email: user.email, verified: user.emailVerified })
      .from(user).where(eq(user.id, userId));
    if (!author?.verified) throw new AppError('unauthorized', 'Inicia sesión o crea una cuenta para comentar.', 401);
    const [inserted] = await tx.insert(publicDocumentComments).values({
      siteId, id: input.id, documentId: page.documentId, userId, body: input.body,
    }).onConflictDoNothing({ target: publicDocumentComments.id }).returning({ createdAt: publicDocumentComments.createdAt });
    const row = inserted ?? (await tx.select({ createdAt: publicDocumentComments.createdAt })
      .from(publicDocumentComments).where(and(scope, eq(publicDocumentComments.id, input.id),
        eq(publicDocumentComments.documentId, page.documentId), eq(publicDocumentComments.userId, userId),
        eq(publicDocumentComments.body, input.body))))[0];
    if (!row) throw new AppError('conflict', 'El identificador del comentario ya se utilizó.', 409);
    return {
      ...input, createdAt: row.createdAt.toISOString(), canDelete: true,
      name: author.name.trim().toLowerCase() === author.email.toLowerCase() ? '' : author.name,
    };
  });
}

export async function removePublicComment(page: Page, userId: string, commentId: string) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, page.workspaceId);
    const siteId = await requirePublicPage(tx, page);
    const scope = siteId ? eq(publicDocumentComments.siteId, siteId) : isNull(publicDocumentComments.siteId);
    const moderator = await canModerate(tx, page.workspaceId, userId);
    const [removed] = await tx.delete(publicDocumentComments).where(and(
      scope, eq(publicDocumentComments.id, commentId), eq(publicDocumentComments.documentId, page.documentId),
      moderator ? undefined : eq(publicDocumentComments.userId, userId),
    )).returning({ id: publicDocumentComments.id });
    if (!removed) throw new AppError('not_found', 'No se encontró el comentario.', 404);
  });
}
