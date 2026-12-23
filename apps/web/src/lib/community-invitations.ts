import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull, like } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, workspaceInviteLinks as links, workspaceMembers, workspaceInvitations, workspaces, user } from '@amate/db';
import type { Locale } from '../i18n/locale';
import { appLink } from './app-url';
import { invitedWorkspacePath } from './auth-destination';
import { createLocalAccount } from './account-emails';
import { requireSeat, type Reader } from './usage/resources';
import { limitEmailRequests } from './email-rate-limit';
import { AppError } from './errors';
import { isLocalIdentity, localSuffix } from './local-identity';
import { access, workspaceLock, type Actor } from './service';

const invalid = () => new AppError('invalid_link', 'Enlace o PIN no válido. Solicita una invitación nueva.', 400);
const prefix = (token: string) => 'pair1:' + createHash('sha256').update(appLink('/pair')).update(token).digest('hex') + ':';
type Grant = Pick<typeof links.$inferSelect, 'workspaceId' | 'invitedBy' | 'nonce' | 'expiresAt'>;

function proof(grant: Grant, token: string, pin: string) {
  return createHmac('sha256', process.env.BETTER_AUTH_SECRET!).update(JSON.stringify([
    'community-pair-v1', appLink('/pair'), grant.workspaceId, grant.invitedBy, grant.nonce, grant.expiresAt, token, pin,
  ])).digest('hex');
}

export async function managePair(actor: Actor, workspaceId: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown) {
  if (actor.allowedWorkspaceIds || actor.agentClientId) throw new AppError('forbidden', 'Acceso denegado.', 403);
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    await access(actor, workspaceId, 'admin', tx);
    if (method === 'DELETE') {
      const { nonce } = z.strictObject({ nonce: z.uuid() }).parse(body);
      await tx.delete(links).where(and(eq(links.workspaceId, workspaceId), eq(links.nonce, nonce)));
      return { active: false };
    }
    const [current] = await tx.select().from(links).where(and(eq(links.workspaceId, workspaceId),
      like(links.tokenHash, 'pair1:%'), gt(links.expiresAt, new Date())));
    if (current) {
      if (method === 'POST') throw new AppError('active', 'Ya existe una invitación. Revócala antes de crear otra.', 409);
      return { active: true, nonce: current.nonce, expiresAt: current.expiresAt };
    }
    if (method === 'GET') return { active: false };
    const grant = { workspaceId, invitedBy: actor.userId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 15 * 60_000) };
    const token = randomBytes(32).toString('base64url');
    const pin = String(randomInt(100_000_000)).padStart(8, '0');
    const record = { ...grant, tokenHash: prefix(token) + proof(grant, token, pin) };
    await tx.insert(links).values(record).onConflictDoUpdate({ target: links.workspaceId, set: record });
    return { active: true, nonce: grant.nonce, expiresAt: grant.expiresAt, url: appLink('/pair#' + token), pin };
  });
}

async function active(db: Reader, token: string) {
  const [row] = await db.select({ link: links }).from(links).innerJoin(workspaceMembers, and(
    eq(workspaceMembers.workspaceId, links.workspaceId), eq(workspaceMembers.userId, links.invitedBy),
    eq(workspaceMembers.role, 'admin'))).where(and(like(links.tokenHash, prefix(token) + '%'), gt(links.expiresAt, new Date())));
  if (!row) throw invalid();
  return row.link;
}

const secrets = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), pin: z.string().regex(/^\d{8}$/),
});
const input = secrets.extend({
  userId: z.string().min(1).optional(),
  credentials: z.strictObject({
    username: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{2,31}$/),
    name: z.string(), password: z.string(), confirmPassword: z.string(),
  }).optional(),
});

async function verify(token: string, pin: string) {
  const grant = await active(getDb(), token);
  // Count in a separate transaction so an invalid PIN cannot roll the counter back.
  await limitEmailRequests('pair', grant.nonce, 5, 15 * 60);
  const stored = Buffer.from(grant.tokenHash.slice(prefix(token).length));
  const expected = Buffer.from(proof(grant, token, pin));
  if (stored.length !== expected.length || !timingSafeEqual(stored, expected)) throw invalid();
  return grant;
}

// A URL preview bot (or someone with a screenshot of the QR) gets no names.
export async function previewPair(body: unknown) {
  const { token, pin } = secrets.parse(body);
  const grant = await verify(token, pin);
  const [space] = await getDb().select({ name: workspaces.name }).from(workspaces)
    .where(eq(workspaces.id, grant.workspaceId));
  if (!space) throw invalid();
  return space;
}

export async function redeemPair(body: unknown, sessionId: string | undefined, locale: Locale) {
  const { token, pin, credentials, userId } = input.parse(body);
  if (sessionId !== userId || Boolean(sessionId) === Boolean(credentials)) throw invalid();
  const grant = await verify(token, pin);
  const { workspaceId } = grant;
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    const current = await active(tx, token);
    if (current.tokenHash !== grant.tokenHash) throw invalid();
    const [person] = sessionId ? await tx.select().from(user).where(eq(user.id, sessionId)) : [];
    if (sessionId && (!person || (!person.emailVerified && !isLocalIdentity(person.email)))) throw invalid();
    const email = person?.email ?? credentials!.username + localSuffix;
    if (person) {
      const [member] = await tx.select().from(workspaceMembers).where(and(
        eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, person.id)));
      if (member) throw new AppError('already_member', 'Esta persona ya pertenece al espacio.', 409);
      const [pending] = await tx.select().from(workspaceInvitations).where(and(eq(workspaceInvitations.workspaceId, workspaceId),
        eq(workspaceInvitations.email, email.toLowerCase()), isNull(workspaceInvitations.acceptedAt),
        isNull(workspaceInvitations.revokedAt), gt(workspaceInvitations.expiresAt, new Date())));
      if (pending) throw new AppError('pending_email', 'Ya tienes una invitación por correo. Ábrela para conservar el rol asignado.', 409);
    }
    await requireSeat(tx, workspaceId, email);
    const memberId = person?.id ?? await createLocalAccount(tx, credentials!, locale);
    const [consumed] = await tx.delete(links).where(and(eq(links.workspaceId, workspaceId),
      eq(links.tokenHash, grant.tokenHash), gt(links.expiresAt, new Date()))).returning();
    if (!consumed) throw invalid();
    await tx.insert(workspaceMembers).values({ workspaceId, userId: memberId, role: 'viewer' });
    return { redirectTo: person ? invitedWorkspacePath(workspaceId, true)
      : '/sign-in?' + new URLSearchParams({ activated: '1', workspace: workspaceId, tour: 'invitation' }) };
  });
}
