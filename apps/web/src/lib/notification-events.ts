import { serverMode } from './community';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { notificationEmails, notificationPreferences, notifications, type CommentMention, type Database } from '@amate/db';
import { findMentionTargets } from './document-participants';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
/** Called inside the comment transaction, after server-side mention validation. */
export async function recordMentions(tx: Tx, comment: { id: string; documentId: string; actorKey: string; mentions: CommentMention[] }) {
  const targets = [...new Map(comment.mentions.filter(target => target.key !== comment.actorKey).map(target => [target.key, target])).values()];
  if (!targets.length) return;
  const inserted = await tx.insert(notifications).values(targets.map(target => ({
    id: randomUUID(), documentId: comment.documentId, commentId: comment.id,
    recipientKey: target.key, recipientKind: target.kind, userId: target.userId, clientId: target.clientId,
  }))).onConflictDoNothing().returning();
  if (!inserted.length) return;
  const preferences = await tx.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, inserted.map(row => row.userId)));
  const jobs = inserted.filter(row => {
    const preference = preferences.find(item => item.userId === row.userId);
    return row.recipientKind === 'human' ? preference?.emailMentions : preference?.emailAgentMentions;
  });
  if (jobs.length) await tx.insert(notificationEmails).values(jobs.map(row => ({ deliveryMode: serverMode(), notificationId: row.id }))).onConflictDoNothing();
}
export async function cancelRemovedMentions(tx: Tx, commentId: string, mentions: CommentMention[]) {
  const rows = await tx.select({ id: notifications.id, key: notifications.recipientKey }).from(notifications).where(eq(notifications.commentId, commentId));
  const keys = new Set(mentions.map(item => item.key));
  const removed = rows.filter(row => !keys.has(row.key));
  if (removed.length) await tx.update(notificationEmails).set({ status: 'cancelled', payload: null }).where(and(
    inArray(notificationEmails.notificationId, removed.map(row => row.id)), inArray(notificationEmails.status, ['pending', 'sending']),
  ));
}
/**
 * Notify the direct recipient and the starter of the thread. Runs after recordMentions in the same
 * transaction, so an author who is also mentioned keeps the single mention (one row per comment and recipient).
 * Only authors who can still read the page are notified; there is no email for replies.
 */
export async function recordReply(tx: Tx, page: { id: string; workspaceId: string }, reply: { id: string; actorKey: string }, parents: { actorKey: string; deletedAt: Date | null }[]) {
  const keys = new Set(parents.filter(parent => !parent.deletedAt && parent.actorKey !== reply.actorKey).map(parent => parent.actorKey));
  if (!keys.size) return;
  const authors = await findMentionTargets(tx, page, '', [...keys]);
  if (!authors.length) return;
  await tx.insert(notifications).values(authors.map(author => ({
    id: randomUUID(), documentId: page.id, commentId: reply.id, kind: 'comment_reply' as const,
    recipientKey: author.key, recipientKind: author.kind, userId: author.userId, clientId: author.clientId,
  }))).onConflictDoNothing();
}
