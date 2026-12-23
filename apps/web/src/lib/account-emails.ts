import { format } from '../i18n/messages';
import type { Locale } from '../i18n/locale';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, accountActivations, workspaceInvitations, workspaces, workspaceMembers, user, account } from '@amate/db';
import { isLocalIdentity, localSuffix } from './local-identity';
import { communitySettings } from './community';
import { getAuth } from './auth';
import { createInitialWorkspace } from './onboarding/create-initial-workspace';
import { invitedWorkspacePath } from './auth-destination';
import { appLink } from './app-url';
import { AppError } from './errors';
import { sendEmail } from './email';
import { limitEmailAddress, limitEmailRequests } from './email-rate-limit';
import { access, workspaceLock, type Actor } from './service';
import { requireSeat, workspaceHasSeat } from './usage/resources';

import { workspaceRoles, type Role } from '@amate/db/roles';
type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];
type Credentials = { name: string; password: string; confirmPassword: string };
const emailInput = z.email().max(254).refine(email => !isLocalIdentity(email), 'Para una cuenta local, usa una invitación por enlace o QR.');
const credentialsInput = z.object({
  name: z.string().trim().min(1, 'Escribe tu nombre.').max(100),
  password: z.string().min(12, 'Usa al menos 12 caracteres.').max(128, 'Usa como máximo 128 caracteres.'),
  confirmPassword: z.string(),
}).refine(value => value.password === value.confirmPassword, { message: 'Las contraseñas no coinciden.', path: ['confirmPassword'] });
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
const normalizedEmail = (email: string) => emailInput.parse(email.trim().toLowerCase());
const invalidLink = () => new AppError('invalid_link', 'Este enlace venció, fue cancelado o ya se utilizó. Solicita uno nuevo.', 400);
const signupResponse = { success: true, message: 'Si este correo puede registrarse, recibirás un enlace para crear tu contraseña. Revisa también la carpeta de spam.' };

function loginPath(search: string, values: Record<string, string>) {
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries(values)) params.set(name, value);
  return `/sign-in?${params.toString()}`;
}
async function emailLock(tx: Tx, email: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'account:' + email}, 0))`);
}
async function createCredentialUser(tx: Tx, email: string, name: string, passwordHash: string, locale: Locale) {
  const id = randomUUID();
  await tx.insert(user).values({ id, email, name, emailVerified: !isLocalIdentity(email) });
  await tx.insert(account).values({ id: randomUUID(), userId: id, accountId: id, providerId: 'credential', password: passwordHash });
  await createInitialWorkspace(tx, id, locale);
  return id;
}
async function passwordHash(credentials: Credentials) {
  const input = credentialsInput.parse(credentials);
  const context = await getAuth().$context;
  return { name: input.name, hash: await context.password.hash(input.password) };
}

export async function createLocalAccount(tx: Tx, credentials: Credentials & { username: string }, locale: Locale) {
  if (!/^[a-z][a-z0-9_-]{2,31}$/.test(credentials.username)) throw invalidLink();
  const email = credentials.username + localSuffix;
  await emailLock(tx, email);
  const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) throw new AppError('username_taken', 'Ese usuario local ya existe. Elige otro o inicia sesión.', 409);
  const password = await passwordHash(credentials);
  return createCredentialUser(tx, email, password.name, password.hash, locale);
}

export async function requestRegistration(rawEmail: string, loginSearch = '', locale: Locale = 'es') {
  const email = normalizedEmail(rawEmail);
  z.string().max(4096).parse(loginSearch);
  await limitEmailAddress('registration', email);
  const join = new URLSearchParams(loginSearch).get('join');
  if (!join && communitySettings()?.inviteOnly) throw new AppError('invitation_required', 'Se necesita una invitación para crear una cuenta.', 403);
  if (join) throw invalidLink();
  const [existing] = await getDb().select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) return signupResponse;
  const id = randomUUID();
  const token = randomBytes(32).toString('base64url');
  await getDb().insert(accountActivations).values({ id, email, tokenHash: hashToken(token), loginSearch: new URLSearchParams(loginSearch).toString(), expiresAt: new Date(Date.now() + 3600_000) });
  try {
    await sendEmail({ locale, to: email, subject: 'Activa tu cuenta de Amate', title: 'Tus ideas empiezan aquí.',
      description: 'Confirma tu correo y elige una contraseña para activar tu cuenta de Amate.', action: 'Crear mi contraseña',
      url: appLink(`/activate?token=${token}&lang=${locale}`), expiry: 'Este enlace vence en una hora y solo puede utilizarse una vez.', idempotencyKey: `account-activation/${id}` });
  } catch (error) {
    await getDb().delete(accountActivations).where(eq(accountActivations.id, id));
    throw error;
  }
  // Keep expired requests bounded without ever deleting another live activation.
  await getDb().delete(accountActivations).where(sql`${accountActivations.expiresAt} < now() - interval '1 day'`).catch(() => console.warn('Expired activation cleanup failed'));
  return signupResponse;
}

export async function registrationPreview(token: string) {
  if (!validToken(token)) throw invalidLink();
  const [activation] = await getDb().select().from(accountActivations).where(and(eq(accountActivations.tokenHash, hashToken(token)), gt(accountActivations.expiresAt, new Date())));
  if (!activation || isLocalIdentity(activation.email)) throw invalidLink();
  return { email: activation.email };
}

export async function resetPasswordPreview(token: string) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(token)) throw invalidLink();
  const context = await getAuth().$context;
  const verification = await context.internalAdapter.findVerificationValue(`reset-password:${token}`);
  if (!verification || verification.expiresAt <= new Date()) throw invalidLink();
}

export async function activateAccount(token: string, credentials: Credentials, locale: Locale = 'es') {
  const preview = await registrationPreview(token);
  const password = await passwordHash(credentials);
  return getDb().transaction(async tx => {
    await emailLock(tx, preview.email);
    const [activation] = await tx.delete(accountActivations).where(and(eq(accountActivations.tokenHash, hashToken(token)), gt(accountActivations.expiresAt, new Date()))).returning();
    if (!activation || isLocalIdentity(activation.email)) throw invalidLink();
    const code = new URLSearchParams(activation.loginSearch).get('join');
    if (!code && communitySettings()?.inviteOnly) throw invalidLink();
    if (code) throw invalidLink();
    const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, activation.email));
    if (existing) throw new AppError('account_exists', 'Esta cuenta ya está activa. Inicia sesión o recupera tu contraseña.', 409);
    await createCredentialUser(tx, activation.email, password.name, password.hash, locale);
    await tx.delete(accountActivations).where(eq(accountActivations.email, activation.email));
    return { success: true, redirectTo: loginPath(activation.loginSearch, { activated: '1' }) };
  });
}

async function invitationRecord(token: string, db: ReturnType<typeof getDb> | Tx = getDb()) {
  if (!validToken(token)) throw invalidLink();
  const [invitation] = await db.select({ invitation: workspaceInvitations, workspaceName: workspaces.name, inviter: user.name })
    .from(workspaceInvitations).innerJoin(user, eq(user.id, workspaceInvitations.invitedBy)).innerJoin(workspaces, eq(workspaceInvitations.workspaceId, workspaces.id))
    .where(and(eq(workspaceInvitations.tokenHash, hashToken(token)), isNull(workspaceInvitations.acceptedAt), isNull(workspaceInvitations.revokedAt), gt(workspaceInvitations.expiresAt, new Date())));
  if (!invitation || isLocalIdentity(invitation.invitation.email)) throw invalidLink();
  const [inviter] = await db.select({ role: workspaceMembers.role }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, invitation.invitation.workspaceId), eq(workspaceMembers.userId, invitation.invitation.invitedBy)));
  if (inviter?.role !== 'admin') throw invalidLink();
  return invitation;
}

export async function invitationPreview(token: string) {
  const { invitation, workspaceName, inviter } = await invitationRecord(token);
  const [person] = await getDb().select({ id: user.id }).from(user).where(eq(user.email, invitation.email));
  return { email: invitation.email, workspaceName, inviter, role: invitation.role, hasAccount: Boolean(person),
    available: await workspaceHasSeat(getDb(), invitation.workspaceId, invitation.email) };
}

export async function listInvitations(actor: Actor, workspaceId: string) {
  await access(actor, workspaceId, 'admin');
  return getDb().select({ id: workspaceInvitations.id, email: workspaceInvitations.email, role: workspaceInvitations.role, expiresAt: workspaceInvitations.expiresAt })
    .from(workspaceInvitations).where(and(eq(workspaceInvitations.workspaceId, workspaceId), isNull(workspaceInvitations.acceptedAt), isNull(workspaceInvitations.revokedAt), gt(workspaceInvitations.expiresAt, new Date())));
}

export async function inviteMember(actor: Actor, workspaceId: string, rawEmail: string, role: Role, locale: Locale = 'es') {
  const email = normalizedEmail(rawEmail);
  z.enum(workspaceRoles).parse(role);
  await access(actor, workspaceId, 'admin');
  await limitEmailRequests(`invitations:${workspaceId}`, actor.userId, 10);
  await limitEmailRequests(`invitation-address:${workspaceId}`, email, 3);
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const invitation = await getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId); await access(actor, workspaceId, 'admin', tx);
    const [existingMember] = await tx.select({ id: user.id }).from(workspaceMembers).innerJoin(user, eq(user.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(user.email, email)));
    if (existingMember) throw new AppError('already_member', 'Esta persona ya pertenece al espacio.', 409);
    await requireSeat(tx, workspaceId, email);
    const [workspace] = await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const expiresAt = new Date(Date.now() + 7 * 86400_000);
    const [record] = await tx.insert(workspaceInvitations).values({ id: randomUUID(), workspaceId, email, role, invitedBy: actor.userId, tokenHash, expiresAt })
      .onConflictDoUpdate({ target: [workspaceInvitations.workspaceId, workspaceInvitations.email], set: { role, invitedBy: actor.userId, tokenHash, expiresAt, acceptedAt: null, revokedAt: null, createdAt: new Date() } }).returning();
    return { ...record, workspaceName: workspace.name };
  });
  const roleName = { admin: 'administrador', editor: 'editor', reader: 'lector avanzado', viewer: 'lector' }[role];
  try {
    await sendEmail({ locale, to: email, subject: format(locale, 'Te invitaron a {{name}} en Amate', { name: invitation.workspaceName }), title: 'Un espacio para crear juntos.',
      description: format(locale, 'Te invitaron a colaborar como {{role}} en «{{name}}». Abre el enlace para crear y activar tu cuenta, o aceptar con tu cuenta existente.', { role: format(locale, roleName), name: invitation.workspaceName }),
      action: 'Aceptar invitación', url: appLink(`/invitation?token=${token}`), expiry: 'Esta invitación vence en 7 días y solo puede aceptarse una vez.',
      idempotencyKey: `workspace-invitation/${invitation.id}/${tokenHash}` });
  } catch (error) {
    await getDb().update(workspaceInvitations).set({ revokedAt: new Date() }).where(eq(workspaceInvitations.tokenHash, tokenHash));
    throw error;
  }
  return { success: true, id: invitation.id };
}

export async function cancelInvitation(actor: Actor, workspaceId: string, invitationId: string) {
  await getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId); await access(actor, workspaceId, 'admin', tx);
    await tx.update(workspaceInvitations).set({ revokedAt: new Date() }).where(and(eq(workspaceInvitations.id, invitationId), eq(workspaceInvitations.workspaceId, workspaceId), isNull(workspaceInvitations.acceptedAt)));
  });
  return { success: true };
}

export async function acceptInvitation(token: string, userId?: string, credentials?: Credentials, locale: Locale = 'es') {
  const { invitation: preview } = await invitationRecord(token);
  const [person] = await getDb().select({ id: user.id }).from(user).where(eq(user.email, preview.email));
  if (person && person.id !== userId) throw new AppError('sign_in_required', 'Inicia sesión con el correo al que se envió esta invitación.', 403);
  const password = !person && credentials ? await passwordHash(credentials) : undefined;
  if (!person && !password) throw new AppError('credentials_required', 'Escribe tu nombre y confirma una contraseña para activar tu cuenta.', 400);
  return getDb().transaction(async tx => {
    await emailLock(tx, preview.email); await workspaceLock(tx, preview.workspaceId);
    const { invitation } = await invitationRecord(token, tx);
    await requireSeat(tx, preview.workspaceId, invitation.email);
    const [current] = await tx.select({ id: user.id }).from(user).where(eq(user.email, invitation.email));
    if (current && current.id !== userId) throw new AppError('sign_in_required', 'Inicia sesión con el correo al que se envió esta invitación.', 403);
    if (!current && !password) throw invalidLink();
    const memberId = current?.id ?? await createCredentialUser(tx, invitation.email, password!.name, password!.hash, locale);
    // An invitation must never replace or downgrade an existing membership.
    await tx.insert(workspaceMembers).values({ workspaceId: invitation.workspaceId, userId: memberId, role: invitation.role }).onConflictDoNothing();
    await tx.update(user).set({ emailVerified: true, updatedAt: new Date() }).where(eq(user.id, memberId));
    await tx.update(workspaceInvitations).set({ acceptedAt: new Date() }).where(eq(workspaceInvitations.id, invitation.id));
    await tx.delete(accountActivations).where(eq(accountActivations.email, invitation.email));
    return { success: true, workspaceId: invitation.workspaceId, redirectTo: current ? invitedWorkspacePath(invitation.workspaceId, true) : loginPath('', { activated: '1', workspace: invitation.workspaceId, tour: 'invitation' }) };
  });
}
