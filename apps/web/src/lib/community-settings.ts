import { and, eq, inArray, sql } from 'drizzle-orm';
import { documents, getDb, supportStorage, user, workspaceMembers, workspaces } from '@amate/db';
import { access, type Actor } from './service';
import { seatUsage } from './usage/resources';
import { communitySettings } from './community';
import { AppError } from './errors';

function requireMemberSession(actor: Actor) {
  if (actor.allowedWorkspaceIds || actor.agentClientId) throw new AppError('forbidden', 'Acceso denegado.', 403);
}

export async function communityUsage(actor: Actor, id: string) {
  requireMemberSession(actor);
  const db = getDb();
  await access(actor, id, 'admin');
  // Read the same byte ledger as writes and asset cleanup. The web container's
  // filesystem is not the data volume or the host's available disk space.
  const [spaces, [content], seats] = await Promise.all([
    db.select({ id: workspaces.id, name: workspaces.name, bytes: supportStorage.usedBytes })
      .from(workspaceMembers).innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .leftJoin(supportStorage, eq(supportStorage.workspaceId, workspaces.id))
      .where(and(eq(workspaceMembers.userId, actor.userId), eq(workspaceMembers.role, 'admin')))
      .orderBy(workspaces.name, workspaces.id),
    db.select({
      pages: sql<number>`count(*) filter (where ${documents.deletedAt} is null and ${documents.kind} = 'page')::int`,
      trash: sql<number>`count(*) filter (where ${documents.deletedAt} is not null)::int`,
    }).from(documents).where(and(eq(documents.workspaceId, id), sql`${documents.purgedAt} is null`)),
    seatUsage(db, id),
  ]);
  if (!spaces.some(space => space.id === id)) throw new AppError('forbidden', 'Acceso denegado.', 403);
  return { spaces: spaces.map(space => ({ ...space, bytes: space.bytes ?? 0 })), ...content, ...seats };
}

export async function accountImpact(actor: Actor) {
  requireMemberSession(actor);
  const db = getDb();
  const spaces = await db.select({
    id: workspaces.id, name: workspaces.name,
    others: sql<number>`count(*) filter (where ${workspaceMembers.userId} <> ${actor.userId})::int`,
    otherAdmins: sql<number>`count(*) filter (where ${workspaceMembers.userId} <> ${actor.userId} and ${workspaceMembers.role} = 'admin')::int`,
  }).from(workspaces).innerJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(inArray(workspaces.id, db.select({ id: workspaceMembers.workspaceId }).from(workspaceMembers)
      .where(eq(workspaceMembers.userId, actor.userId))))
    .groupBy(workspaces.id).orderBy(workspaces.name, workspaces.id);
  const lastRemoteAccount = !!communitySettings()?.inviteOnly && (await db.select({ id: user.id }).from(user).limit(2)).length === 1;
  return { spaces, lastRemoteAccount };
}
