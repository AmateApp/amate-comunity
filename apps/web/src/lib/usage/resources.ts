import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { getDb, workspaceInvitations, workspaceMembers, workspaces, type Database } from '@amate/db';
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Reader = Database | Tx;
export async function mcpWorkspaces(ids: string[]) {
  if (!ids.length) return [];
  const rows = await getDb().select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.id, ids));
  return rows.map(row => row.id);
}

export async function seatUsage(db: Reader, workspaceId: string, excludingInvitation?: string) {
  const members = db.select({ count: sql<number>`count(*)::int`.as('member_seat_count') })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .as('member_seats');
  const pending = db.select({ count: sql<number>`count(*)::int`.as('reserved_seat_count') })
    .from(workspaceInvitations)
    .where(and(
      eq(workspaceInvitations.workspaceId, workspaceId),
      isNull(workspaceInvitations.acceptedAt),
      isNull(workspaceInvitations.revokedAt),
      gt(workspaceInvitations.expiresAt, new Date()),
      excludingInvitation ? ne(workspaceInvitations.email, excludingInvitation) : undefined,
    ))
    .as('reserved_seats');
  const [usage] = await db.select({ memberSeats: members.count, reservedSeats: pending.count })
    .from(members).crossJoin(pending);
  return usage;
}


// Optional installation resource limit. Zero and unset mean unlimited.
export async function workspaceHasSeat(db: Reader, workspaceId: string, email?: string) {
  const limit = Number(process.env.AMATE_MEMBER_LIMIT || 0);
  if (!limit) return true;
  const usage = await seatUsage(db, workspaceId, email);
  return usage.memberSeats + usage.reservedSeats < limit;
}
export async function requireSeat(tx: Tx, workspaceId: string, email: string) {
  if (!await workspaceHasSeat(tx, workspaceId, email)) {
    const { AppError } = await import('../errors');
    throw new AppError('seats', 'Se alcanzó el límite de miembros del servidor.', 409);
  }
}
