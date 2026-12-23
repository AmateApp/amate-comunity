import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, notInArray } from 'drizzle-orm';
import { documentBlockEditors, oauthClient, oauthConsent, oauthWorkspaceGrant, user } from './schema';
import type { Database } from './index';
import { avatarImage } from './avatar';
import { agentImageSql, agentNameSql } from './agent-identity';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Store = Database | Transaction;
export interface BlockEditorIdentity {
  userId: string;
  /** Only supplied by the authenticated MCP boundary, never document input. */
  agentClientId?: string;
}
export interface ResolvedBlockEditorActor {
  key: string;
  kind: 'human' | 'agent';
  name: string;
  image: string | null;
  userId: string;
  clientId: string | null;
}
export interface AttributedBlock { id: string; markdown: string; hash: string }

/** Read trusted identity records again inside the persistence transaction. */
export async function resolveBlockEditorActor(database: Store, identity: BlockEditorIdentity, workspaceId: string): Promise<ResolvedBlockEditorActor | undefined> {
  const [person] = await database.select({ name: user.name, image: user.image, pixels: user.pixelAvatar }).from(user).where(eq(user.id, identity.userId)).for('share');
  if (!person) return undefined;
  if (!identity.agentClientId) return {
    key: `user:${identity.userId}`, kind: 'human', userId: identity.userId,
    clientId: null, name: person.name.slice(0, 200), image: avatarImage(person.pixels, person.image),
  };
  const clientId = identity.agentClientId;
  const [client] = await database.select({ name: agentNameSql(clientId, identity.userId), icon: agentImageSql(clientId, identity.userId), disabled: oauthClient.disabled })
    .from(oauthClient).where(eq(oauthClient.clientId, clientId)).for('share');
  const [consent] = await database.select({ scopes: oauthConsent.scopes }).from(oauthConsent)
    .where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, identity.userId))).for('share');
  const [grant] = await database.select({ workspaceIds: oauthWorkspaceGrant.workspaceIds }).from(oauthWorkspaceGrant)
    .where(and(eq(oauthWorkspaceGrant.clientId, clientId), eq(oauthWorkspaceGrant.userId, identity.userId))).for('share');
  if (!client || client.disabled || !consent?.scopes.includes('documents:write') || !grant?.workspaceIds.includes(workspaceId)) return undefined;
  return {
    key: `agent:${clientId}:${identity.userId}`, kind: 'agent', userId: identity.userId, clientId,
    name: client.name?.trim().slice(0, 200) || 'Agente MCP', image: avatarImage(null, client.icon),
  };
}

/** Must run in the same transaction as the Yjs update, before broadcast. */
export async function recordBlockEdits(transaction: Transaction, input: {
  documentId: string; actor: ResolvedBlockEditorActor;
  before: readonly AttributedBlock[]; after: readonly AttributedBlock[];
  sequence: number; now?: Date;
}) {
  const { documentId, actor, before, after, sequence } = input;
  const now = input.now ?? new Date();
  const previousBlocks = new Map(before.map(block => [block.id, block]));
  const changed = after.filter(block => {
    const previous = previousBlocks.get(block.id);
    return previous ? previous.hash !== block.hash : block.markdown.trim().length > 0;
  });
  // Retain one change per editor even for deleted blocks, so undo/restoration
  // can recover its authors. Hidden blocks are excluded from the public roster.
  const liveIds = after.map(block => block.id);
  await transaction.update(documentBlockEditors).set({ active: false }).where(liveIds.length
    ? and(eq(documentBlockEditors.documentId, documentId), eq(documentBlockEditors.active, true), notInArray(documentBlockEditors.blockId, liveIds))
    : and(eq(documentBlockEditors.documentId, documentId), eq(documentBlockEditors.active, true)));
  if (liveIds.length) await transaction.update(documentBlockEditors).set({ active: true })
    .where(and(eq(documentBlockEditors.documentId, documentId), eq(documentBlockEditors.active, false), inArray(documentBlockEditors.blockId, liveIds)));
  if (!changed.length) return;
  const rows = await transaction.select().from(documentBlockEditors)
    .where(and(eq(documentBlockEditors.documentId, documentId), inArray(documentBlockEditors.blockId, changed.map(block => block.id))))
    .orderBy(desc(documentBlockEditors.sequence), desc(documentBlockEditors.editedAt));
  for (const block of changed) {
    const previous = previousBlocks.get(block.id);
    const own = rows.find(row => row.blockId === block.id && row.actorKey === actor.key);
    const latest = rows.find(row => row.blockId === block.id);
    const coalesce = previous && own && latest?.actorKey === actor.key && now.getTime() - own.editedAt.getTime() <= 5000;
    const beforeMarkdown = coalesce ? own.beforeMarkdown : previous?.markdown ?? '';
    await transaction.insert(documentBlockEditors).values({
      id: own?.id ?? randomUUID(), documentId, blockId: block.id, actorKey: actor.key,
      actorKind: actor.kind, userId: actor.userId, clientId: actor.clientId, name: actor.name, image: actor.image,
      beforeMarkdown, afterMarkdown: block.markdown,
      changeKind: beforeMarkdown === block.markdown ? 'format' : 'content',
      sequence, startedAt: coalesce ? own.startedAt : now, editedAt: now,
    }).onConflictDoUpdate({
      target: [documentBlockEditors.documentId, documentBlockEditors.blockId, documentBlockEditors.actorKey],
      set: {
        userId: actor.userId, name: actor.name, image: actor.image, active: true, beforeMarkdown, afterMarkdown: block.markdown,
        changeKind: beforeMarkdown === block.markdown ? 'format' : 'content', sequence,
        startedAt: coalesce ? own.startedAt : now, editedAt: now,
      },
    });
  }
}
