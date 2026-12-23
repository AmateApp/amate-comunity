import { and, asc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { agentImageSql, agentNameSql, disambiguate, documentChain, documentShares, documents, oauthClient, oauthConsent, oauthWorkspaceGrant, user, workspaceMembers, type Database } from '@amate/db';
import { avatarImage } from '@amate/db/avatar';
import type { CommentTarget } from './comment-types';
import type { Actor } from './service';

type Store = Database | Parameters<Parameters<Database['transaction']>[0]>[0];
export const documentActorKey = (actor: Actor) => actor.agentClientId ? `agent:${actor.agentClientId}:${actor.userId}` : `user:${actor.userId}`;

export function currentAgentGrant(clientId: SQL | string, userId: SQL | string, workspaceId: SQL | string) {
  return sql`exists (select 1 from oauth_client c join oauth_consent consent on consent.client_id = c.client_id
    join oauth_workspace_grant g on g.client_id = c.client_id and g.user_id = consent.user_id
    where c.client_id = ${clientId} and consent.user_id = ${userId}
    and (c.disabled is null or c.disabled = false) and consent.scopes @> ARRAY['documents:read']::text[]
    and g.workspace_ids @> jsonb_build_array(${workspaceId}::text))`;
}

/** Only people with current access to this page and their explicitly authorized agents. */
export async function findMentionTargets(db: Store, document: { id: string; workspaceId: string }, query: string, keys?: string[]): Promise<CommentTarget[]> {
  const chain = await documentChain(db, document.workspaceId, document.id);
  const allowedUsers = db.select({ id: workspaceMembers.userId }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, document.workspaceId));
  const sharedUsers = db.select({ id: documentShares.userId }).from(documentShares)
    .innerJoin(documents, and(eq(documents.id, documentShares.documentId), isNull(documents.deletedAt)))
    .where(and(eq(documentShares.workspaceId, document.workspaceId), inArray(documentShares.documentId, chain)));
  const reachable = or(inArray(user.id, allowedUsers), inArray(user.id, sharedUsers));
  const pattern = `%${query.replace(/[\\%_]/g, character => `\\${character}`)}%`;
  const humanKey = sql<string>`'user:' || ${user.id}`;
  const agentKey = sql<string>`'agent:' || ${oauthClient.clientId} || ':' || ${user.id}`;
  const people = await db.select({ key: humanKey, name: user.name, image: user.image, pixels: user.pixelAvatar, userId: user.id }).from(user)
    .where(and(reachable, keys ? inArray(humanKey, keys) : ilike(user.name, pattern))).orderBy(asc(user.name), asc(user.id)).limit(40);
  const agentName = agentNameSql(oauthClient.clientId, user.id);
  const agents = await db.selectDistinct({ key: agentKey, name: sql<string>`${agentName}`.as('agent_name'), image: agentImageSql(oauthClient.clientId, user.id), userId: user.id, clientId: oauthClient.clientId, ownerName: user.name })
    .from(oauthClient).innerJoin(oauthConsent, eq(oauthConsent.clientId, oauthClient.clientId))
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .innerJoin(oauthWorkspaceGrant, and(eq(oauthWorkspaceGrant.clientId, oauthClient.clientId), eq(oauthWorkspaceGrant.userId, user.id)))
    .where(and(reachable, or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
      sql`${oauthConsent.scopes} @> ARRAY['documents:read']::text[]`,
      sql`${oauthWorkspaceGrant.workspaceIds} @> ${JSON.stringify([document.workspaceId])}::jsonb`,
      keys ? inArray(agentKey, keys) : or(ilike(agentName, pattern), ilike(oauthClient.name, pattern), ilike(user.name, pattern))))
    .orderBy(asc(sql`agent_name`), asc(oauthClient.clientId), asc(user.id)).limit(40);
  const term = query.toLowerCase();
  const rank = (target: CommentTarget) => { const name = target.name.toLowerCase(); return name === term ? 0 : name.startsWith(term) ? 1 : name.includes(term) ? 2 : 3; };
  const namesakes = await sameNamed(db, document.workspaceId, agents.map(agent => agent.name));
  return disambiguate([
    ...people.map(({ pixels, ...person }) => ({ ...person, name: person.name.slice(0, 200), image: avatarImage(pixels, person.image), kind: 'human' as const, clientId: null })),
    ...agents.map(agent => ({ ...agent, name: agent.name.trim().slice(0, 200), image: avatarImage(null, agent.image), kind: 'agent' as const })),
  ], namesakes).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.key.localeCompare(b.key)).slice(0, keys ? 80 : 20);
}

/**
 * Every participant of the workspace whose name matches one of these names, so a filtered or partial
 * listing still labels «Muse» and «Muse de Ana» the same way the full directory would.
 */
export async function sameNamed(db: Store, workspaceId: string, names: string[]) {
  const wanted = [...new Set(names.map(name => name.trim().toLocaleLowerCase('es')))].filter(Boolean);
  if (!wanted.length) return [];
  const agentName = agentNameSql(oauthClient.clientId, user.id);
  const [agents, people] = await Promise.all([
    db.selectDistinct({ key: sql<string>`'agent:' || ${oauthClient.clientId} || ':' || ${user.id}`, name: agentName, ownerName: user.name }).from(oauthWorkspaceGrant)
      .innerJoin(oauthClient, eq(oauthClient.clientId, oauthWorkspaceGrant.clientId)).innerJoin(user, eq(user.id, oauthWorkspaceGrant.userId))
      .where(and(sql`${oauthWorkspaceGrant.workspaceIds} @> ${JSON.stringify([workspaceId])}::jsonb`, or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
        inArray(sql`lower(trim(${agentName}))`, wanted))).limit(100),
    db.select({ key: sql<string>`'user:' || ${user.id}`, name: user.name }).from(workspaceMembers).innerJoin(user, eq(user.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(sql`lower(trim(${user.name}))`, wanted))).limit(100),
  ]);
  return [...agents.map(agent => ({ ...agent, kind: 'agent' as const })), ...people.map(person => ({ ...person, kind: 'human' as const }))];
}

/** The identity others see for this caller: the same key and name used by mentions, assignments, comments and edits. */
export async function describeIdentity(db: Store, actor: Actor) {
  const [owner] = await db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId));
  const [client] = actor.agentClientId
    ? await db.select({ name: agentNameSql(oauthClient.clientId, actor.userId), appName: oauthClient.name, image: agentImageSql(oauthClient.clientId, actor.userId) })
      .from(oauthClient).where(eq(oauthClient.clientId, actor.agentClientId))
    : [];
  const ownerName = owner?.name.slice(0, 200) ?? '';
  return {
    key: documentActorKey(actor), kind: actor.agentClientId ? 'agent' as const : 'human' as const,
    name: actor.agentClientId ? client?.name.trim().slice(0, 200) || 'Agente MCP' : ownerName,
    ...(actor.agentClientId && { appName: client?.appName?.trim() || null, image: avatarImage(null, client?.image ?? null) }),
    clientId: actor.agentClientId ?? null, ownerName,
  };
}

/** Current name and picture of agent identities, so earlier comments show the name the agent goes by today. */
export async function currentAgentLooks(db: Store, keys: string[]) {
  const pairs = [...new Set(keys)].map(key => key.match(/^agent:(.+):([^:]+)$/)).filter((match): match is RegExpMatchArray => Boolean(match));
  const rows = await Promise.all(pairs.map(async ([key, clientId, userId]) => {
    const [row] = await db.select({ ownerName: user.name, name: agentNameSql(clientId, userId), image: agentImageSql(clientId, userId) }).from(user).where(eq(user.id, userId));
    return row ? [key, { ownerName: row.ownerName.slice(0, 200), name: row.name.slice(0, 200), image: avatarImage(null, row.image) }] as const : null;
  }));
  return new Map<string, Pick<CommentTarget, 'name' | 'image' | 'ownerName'>>(rows.filter(row => row !== null));
}
