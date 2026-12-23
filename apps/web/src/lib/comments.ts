import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { avatarImage } from '@amate/db/avatar';
import { user, commentReactions, documentComments, getDb, notifications, resolveBlockEditorActor, type CommentMention } from '@amate/db';
import { documentAccess, workspaceLock, type Actor } from './service';
import { AppError } from './errors';
import { COMMENT_REACTIONS, type CommentEntry, type CommentsPage } from './comment-types';
import { currentAgentLooks, documentActorKey, findMentionTargets } from './document-participants';
import { recordMentions, recordReply, cancelRemovedMentions } from './notification-events';

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Store = Db | Tx;
type Row = typeof documentComments.$inferSelect;
const id = z.string().uuid();
const cursor = z.string().regex(/^[1-9]\d{0,18}$/).refine(value => BigInt(value) <= 9223372036854775807n);
const mention = z.object({ key: z.string().min(1).max(2500), start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict();
const content = { body: z.string().min(1).max(5000).refine(value => value.trim().length > 0, 'Escribe un comentario.'), mentions: z.array(mention).max(40).default([]) };
export const commentInput = z.object({ id, parentId: id.optional(), ...content }).strict();
export const commentEditInput = z.object({ expectedRevision: z.number().int().nonnegative(), ...content }).strict();
export const commentPageInput = z.object({ rootId: id.optional(), cursor: cursor.optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
const singleEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v');
export const reactionInput = z.object({ emoji: z.string().max(64).refine(value => singleEmoji.test(value), 'Elige un solo emoji.'), active: z.boolean() }).strict();
export const mentionQuery = z.string().trim().max(80).default('');
const missing = () => new AppError('not_found', 'No se encontró el comentario.', 404);
const MAX_INLINE_REPLIES = 200;

async function pageAccess(actor: Actor, documentId: string, db: Store = getDb()) {
  const access = await documentAccess(actor, documentId, 'viewer', db);
  if (access.document.scribaMemoryOwner) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  if (access.document.kind !== 'page') throw new AppError('folder_comments', 'Los comentarios están disponibles en las páginas.', 400);
  return access;
}
async function find(db: Store, documentId: string, commentId: string) {
  const [row] = await db.select().from(documentComments).where(and(eq(documentComments.id, commentId), eq(documentComments.documentId, documentId)));
  if (!row) throw missing();
  return row;
}

async function resolveMentions(db: Store, document: { id: string; workspaceId: string }, input: z.infer<typeof commentEditInput>): Promise<CommentMention[]> {
  if (!input.mentions.length) return [];
  const available = new Map((await findMentionTargets(db, document, '', [...new Set(input.mentions.map(item => item.key))])).map(target => [target.key, target]));
  let lastEnd = 0;
  return [...input.mentions].sort((a, b) => a.start - b.start).map(item => {
    const target = available.get(item.key);
    if (!target || item.start < lastEnd || item.end <= item.start || item.end > input.body.length || input.body.slice(item.start, item.end) !== `@${target.name}`) {
      throw new AppError('invalid_mention', 'La mención ya no es válida. Selecciona de nuevo a la persona o agente.', 400);
    }
    lastEnd = item.end;
    return { key: target.key, kind: target.kind, name: target.name, userId: target.userId, clientId: target.clientId, start: item.start, end: item.end };
  });
}
async function entries(db: Store, actor: Actor, rows: Row[], admin: boolean): Promise<CommentEntry[]> {
  const key = documentActorKey(actor);
  const reactions = rows.length ? await db.select({ commentId: commentReactions.commentId, emoji: commentReactions.emoji, count: sql<number>`count(*)::int`, mine: sql<boolean>`bool_or(${commentReactions.actorKey} = ${key})` })
    .from(commentReactions).where(inArray(commentReactions.commentId, rows.map(row => row.id))).groupBy(commentReactions.commentId, commentReactions.emoji).orderBy(commentReactions.emoji) : [];
  const looks = await currentAgentLooks(db, rows.filter(row => row.actorKind === 'agent' && row.userId).map(row => row.actorKey));
  const people = rows.flatMap(row => row.actorKind === 'human' && row.userId ? [row.userId] : []);
  if (people.length) {
    const authors = await db.select({ id: user.id, image: user.image, pixels: user.pixelAvatar, name: user.name })
      .from(user).where(inArray(user.id, [...new Set(people)]));
    for (const author of authors) looks.set('user:' + author.id, { name: author.name, image: avatarImage(author.pixels, author.image) });
  }
  const byComment = new Map<string, Map<string, typeof reactions[number]>>();
  for (const reaction of reactions) {
    const group = byComment.get(reaction.commentId) ?? new Map();
    group.set(reaction.emoji, reaction);
    byComment.set(reaction.commentId, group);
  }
  return rows.map(row => ({
    id: row.id, parentId: row.parentId, rootId: row.rootId, depth: row.depth, replyCount: row.replyCount,
    author: { key: row.actorKey, kind: row.actorKind, ownerName: row.userId ? looks.get(row.actorKey)?.ownerName : undefined,
      name: row.userId === null && row.actorKind === 'human' ? 'Cuenta eliminada' : looks.get(row.actorKey)?.name ?? row.name,
      image: row.userId === null ? null : looks.has(row.actorKey) ? looks.get(row.actorKey)!.image : row.image },
    body: row.body, mentions: row.mentions, replyTo: row.replyTo, revision: row.revision,
    createdAt: row.createdAt.toISOString(), editedAt: row.editedAt?.toISOString() ?? null, deleted: !!row.deletedAt,
    canEdit: !row.deletedAt && row.actorKey === key, canDelete: !row.deletedAt && (row.actorKey === key || admin),
    reactions: [...new Set([...COMMENT_REACTIONS, ...(byComment.get(row.id)?.keys() ?? [])])].map(emoji => {
      const reaction = byComment.get(row.id)?.get(emoji);
      return { emoji, count: reaction?.count ?? 0, mine: reaction?.mine ?? false };
    }),
  }));
}
async function mutate<T>(actor: Actor, documentId: string, run: (tx: Tx, access: Awaited<ReturnType<typeof pageAccess>>, identity: NonNullable<Awaited<ReturnType<typeof resolveBlockEditorActor>>>) => Promise<T>) {
  const initial = await pageAccess(actor, documentId);
  return getDb().transaction(async tx => {
    await workspaceLock(tx, initial.document.workspaceId);
    const access = await pageAccess(actor, documentId, tx);
    const identity = await resolveBlockEditorActor(tx, actor, access.document.workspaceId);
    if (!identity) throw new AppError('forbidden', 'La autorización para comentar ya no es válida.', 403);
    return run(tx, access, identity);
  });
}
export const comments = {
  /** includeReplies (MCP only) attaches each listed thread's replies, oldest first, so one call reads whole conversations. */
  async list(actor: Actor, documentId: string, raw: unknown = {}, options: { includeReplies?: boolean } = {}): Promise<CommentsPage> {
    const input = commentPageInput.parse(raw);
    const access = await pageAccess(actor, documentId);
    if (input.rootId) { const root = await find(getDb(), documentId, input.rootId); if (root.rootId) throw missing(); }
    const conditions = and(eq(documentComments.documentId, documentId), input.rootId ? eq(documentComments.rootId, input.rootId) : isNull(documentComments.rootId));
    const rows = await getDb().select().from(documentComments).where(and(conditions, input.cursor ? (input.rootId ? gt : lt)(documentComments.sequence, BigInt(input.cursor)) : undefined))
      .orderBy((input.rootId ? asc : desc)(documentComments.sequence)).limit(input.limit + 1);
    const more = rows.length > input.limit;
    const page = rows.slice(0, input.limit);
    const [count] = await getDb().select({ total: sql<number>`count(*)::int` }).from(documentComments).where(conditions);
    const admin = access.member.role === 'admin';
    const items: CommentEntry[] = await entries(getDb(), actor, page, admin);
    if (options.includeReplies && !input.rootId && page.length) {
      const replies = await getDb().select().from(documentComments).where(and(eq(documentComments.documentId, documentId), inArray(documentComments.rootId, page.map(row => row.id))))
        .orderBy(asc(documentComments.sequence)).limit(MAX_INLINE_REPLIES + 1);
      const shown = await entries(getDb(), actor, replies.slice(0, MAX_INLINE_REPLIES), admin);
      for (const item of items) {
        item.replies = shown.filter(reply => reply.rootId === item.id);
        if (item.replies.length < item.replyCount) item.repliesTruncated = true;
      }
    }
    return { items, nextCursor: more ? page.at(-1)!.sequence.toString() : null, total: count.total };
  },
  async read(actor: Actor, documentId: string, commentId: string) {
    const access = await pageAccess(actor, documentId);
    return (await entries(getDb(), actor, [await find(getDb(), documentId, commentId)], access.member.role === 'admin'))[0];
  },
  async mentionTargets(actor: Actor, documentId: string, rawQuery: unknown = '') {
    const { document } = await pageAccess(actor, documentId);
    return { items: await findMentionTargets(getDb(), document, mentionQuery.parse(rawQuery)) };
  },
  async create(actor: Actor, documentId: string, raw: unknown) {
    const input = commentInput.parse(raw);
    return mutate(actor, documentId, async (tx, access, identity) => {
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const [existing] = await tx.select().from(documentComments).where(eq(documentComments.id, input.id));
      if (existing) {
        if (existing.documentId !== documentId || existing.actorKey !== identity.key || existing.fingerprint !== fingerprint) throw new AppError('conflict', 'El identificador del comentario ya se utilizó.', 409);
        return (await entries(tx, actor, [existing], access.member.role === 'admin'))[0];
      }
      const parent = input.parentId ? await find(tx, documentId, input.parentId) : undefined;
      const mentions = await resolveMentions(tx, access.document, { ...input, expectedRevision: 0 });
      const [row] = await tx.insert(documentComments).values({
        id: input.id, documentId, parentId: parent?.id, rootId: parent ? parent.rootId ?? parent.id : null,
        depth: parent ? parent.depth + 1 : 0, replyTo: parent ? parent.name : null,
        actorKey: identity.key, actorKind: identity.kind, userId: identity.userId, clientId: identity.clientId,
        name: identity.name, image: identity.image, body: input.body, mentions, fingerprint,
      }).returning();
      if (row.rootId) await tx.update(documentComments).set({ replyCount: sql`${documentComments.replyCount} + 1` }).where(eq(documentComments.id, row.rootId));
      await recordMentions(tx, row);
      if (parent) {
        const root = parent.rootId ? await find(tx, documentId, parent.rootId) : parent;
        await recordReply(tx, access.document, row, [parent, root]);
      }
      return (await entries(tx, actor, [row], access.member.role === 'admin'))[0];
    });
  },
  async edit(actor: Actor, documentId: string, commentId: string, raw: unknown) {
    const input = commentEditInput.parse(raw);
    return mutate(actor, documentId, async (tx, access, identity) => {
      const row = await find(tx, documentId, commentId);
      if (row.actorKey !== identity.key) throw new AppError('forbidden', 'Solo quien escribió el comentario puede editarlo.', 403);
      if (row.deletedAt || row.revision !== input.expectedRevision) throw new AppError('conflict', 'El comentario cambió. Actualiza la conversación.', 409);
      const mentions = await resolveMentions(tx, access.document, input);
      const [updated] = await tx.update(documentComments).set({ body: input.body, mentions, editedAt: new Date(), revision: row.revision + 1 }).where(eq(documentComments.id, row.id)).returning();
      await cancelRemovedMentions(tx, row.id, mentions);
      const previous = new Set(row.mentions.map(target => target.key));
      await recordMentions(tx, { ...updated, mentions: mentions.filter(target => !previous.has(target.key)) });
      return (await entries(tx, actor, [updated], access.member.role === 'admin'))[0];
    });
  },
  async remove(actor: Actor, documentId: string, commentId: string) {
    return mutate(actor, documentId, async (tx, access, identity) => {
      const row = await find(tx, documentId, commentId);
      if (row.actorKey !== identity.key && access.member.role !== 'admin') throw new AppError('forbidden', 'No puedes eliminar este comentario.', 403);
      const [updated] = await tx.update(documentComments).set({ body: '', mentions: [], deletedAt: row.deletedAt ?? new Date(), revision: row.deletedAt ? row.revision : row.revision + 1 }).where(eq(documentComments.id, row.id)).returning();
      await tx.delete(commentReactions).where(eq(commentReactions.commentId, row.id));
      await tx.delete(notifications).where(eq(notifications.commentId, row.id));
      return (await entries(tx, actor, [updated], access.member.role === 'admin'))[0];
    });
  },
  async react(actor: Actor, documentId: string, commentId: string, raw: unknown) {
    const input = reactionInput.parse(raw);
    return mutate(actor, documentId, async (tx, access, identity) => {
      const row = await find(tx, documentId, commentId);
      if (row.deletedAt) throw missing();
      if (input.active) await tx.insert(commentReactions).values({ commentId, actorKey: identity.key, userId: identity.userId, emoji: input.emoji }).onConflictDoNothing();
      else await tx.delete(commentReactions).where(and(eq(commentReactions.commentId, commentId), eq(commentReactions.actorKey, identity.key), eq(commentReactions.emoji, input.emoji)));
      return (await entries(tx, actor, [row], access.member.role === 'admin'))[0];
    });
  },
};
