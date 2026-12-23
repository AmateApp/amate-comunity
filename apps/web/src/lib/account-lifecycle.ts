import { and, eq, inArray, or, sql } from 'drizzle-orm';
import {
  getDb, workspaces, workspaceMembers, documents, documentHighlights, documentBlockEditors, documentComments, operations, user,
  oauthWorkspaceGrant, verification, accountActivations, workspaceInvitations, documentShares,
} from '@amate/db';
import { communitySettings } from './community';
import { AppError } from './errors';
import { access, workspaceLock, workspaceScope, type Actor } from './service';
import { invalidatePermissions } from './collaboration';
import { processAssetCleanup, queueWorkspaceAssetCleanup } from './asset-cleanup';

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Outcome = { success: true; warning?: string };

function requireAccountSession(actor: Actor) {
  if (actor.allowedWorkspaceIds) throw new AppError('forbidden', 'Esta operación solo está disponible desde la configuración de tu cuenta.', 403);
}

function confirmName(confirmation: string, expected: string) {
  if (confirmation !== expected) throw new AppError('confirmation_mismatch', 'El nombre de confirmación no coincide. Escríbelo exactamente como aparece.', 400);
}

async function pruneWorkspaceGrants(tx: Tx, workspaceId: string, userId?: string) {
  const condition = sql`${oauthWorkspaceGrant.workspaceIds} @> ${JSON.stringify([workspaceId])}::jsonb`;
  await tx.update(oauthWorkspaceGrant).set({
    workspaceIds: sql`${oauthWorkspaceGrant.workspaceIds} - ${workspaceId}::text`,
    updatedAt: new Date(),
  }).where(userId ? and(condition, eq(oauthWorkspaceGrant.userId, userId)) : condition);
}

async function eraseWorkspace(tx: Tx, workspaceId: string) {
  await lockWorkspaceDocuments(tx, workspaceId);
  // operations.documentId predates cascade deletes and must be removed first.
  await tx.delete(operations).where(inArray(operations.documentId, tx.select({ id: documents.id }).from(documents).where(eq(documents.workspaceId, workspaceId))));
  await pruneWorkspaceGrants(tx, workspaceId);
  await queueWorkspaceAssetCleanup(tx, workspaceId);
  await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
}

async function lockWorkspaceDocuments(tx: Tx, workspaceId: string) {
  // Collaboration writes take SHARE locks on document rows. Wait for those
  // writes (and their idempotency records) before deleting operations/documents.
  await tx.select({ id: documents.id }).from(documents).where(eq(documents.workspaceId, workspaceId)).orderBy(documents.id).for('update');
}

async function finishLifecycle(userId: string, affectedWorkspaceIds: string[], deletedWorkspaceIds: string[] = []): Promise<Outcome> {
  let notificationFailed = false;
  let imageCleanupFailed = false;
  // Database access is already revoked. A transport failure cannot undo a
  // committed deletion or make its safe retry look like a second deletion.
  for (const workspaceId of affectedWorkspaceIds) {
    try { await invalidatePermissions(workspaceId, userId); }
    catch { notificationFailed = true; console.warn('Account lifecycle permission notification pending'); }
  }
  for (const workspaceId of deletedWorkspaceIds) {
    try {
      const result = await processAssetCleanup({ prefix: `images/${workspaceId}/`, maxSteps: 2 });
      if (result.failed) imageCleanupFailed = true;
    }
    catch { imageCleanupFailed = true; console.warn('Account lifecycle image cleanup pending'); }
  }
  const warnings = [
    ...(notificationFailed ? ['El acceso ya fue revocado, pero no se pudo confirmar el cierre inmediato de las conexiones de colaboración.'] : []),
    ...(imageCleanupFailed ? ['Los datos del espacio se eliminaron, pero no se pudo completar la limpieza de las imágenes almacenadas.'] : []),
  ];
  return warnings.length ? { success: true, warning: warnings.join(' ') } : { success: true };
}

export async function leaveWorkspace(actor: Actor, workspaceId: string, confirmation: string): Promise<Outcome> {
  requireAccountSession(actor);
  await getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    // Also the way out for someone who only has pages or folders shared with them.
    const scope = await workspaceScope(actor, workspaceId, tx);
    const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    confirmName(confirmation, workspace.name);
    const members = await tx.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    if (scope.memberRole === 'admin' && !members.some(member => member.userId !== actor.userId && member.role === 'admin')) {
      throw new AppError('last_admin', 'Antes de abandonar el espacio, designa otro administrador o elimina el espacio.', 409);
    }
    await tx.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actor.userId)));
    await tx.delete(documentShares).where(and(eq(documentShares.workspaceId, workspaceId), eq(documentShares.userId, actor.userId)));
    await pruneWorkspaceGrants(tx, workspaceId, actor.userId);
  });
  return finishLifecycle(actor.userId, [workspaceId]);
}

export async function deleteWorkspace(actor: Actor, workspaceId: string, confirmation: string): Promise<Outcome> {
  requireAccountSession(actor);
  await getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    await access(actor, workspaceId, 'admin', tx);
    const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    confirmName(confirmation, workspace.name);
    await eraseWorkspace(tx, workspaceId);
  });
  return finishLifecycle(actor.userId, [workspaceId], [workspaceId]);
}

async function relatedWorkspaces(tx: Tx, userId: string) {
  const memberships = await tx.select({ id: workspaceMembers.workspaceId }).from(workspaceMembers).where(eq(workspaceMembers.userId, userId));
  const owned = await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.createdBy, userId));
  const authored = await tx.select({ id: documents.workspaceId }).from(documents).where(eq(documents.createdBy, userId));
  return [...new Set([...memberships, ...owned, ...authored].map(row => row.id))].sort();
}

export async function deleteAccount(actor: Actor, confirmation: string, expectedSpaces?: string[]): Promise<Outcome> {
  requireAccountSession(actor);
  const affected = await getDb().transaction(async tx => {
    if (communitySettings()?.inviteOnly) {
      // Serialize simultaneous deletions on invite-only installations.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('amate:last-remote-account', 0))`);
      if ((await tx.select({ id: user.id }).from(user).limit(2)).length < 2)
        throw new AppError('last_account', 'Activa otra cuenta antes de eliminar la última cuenta de un servidor con acceso por invitación.', 409);
    }
    const [initialPerson] = await tx.select().from(user).where(eq(user.id, actor.userId));
    if (!initialPerson) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    // Coordinate with account activation and invitation acceptance for this email.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'account:' + initialPerson.email}, 0))`);
    const workspaceIds = await relatedWorkspaces(tx, actor.userId);
    // Spaces where the person was only a guest keep their content; open sessions there must close.
    const sharedIds = (await tx.selectDistinct({ id: documentShares.workspaceId }).from(documentShares).where(eq(documentShares.userId, actor.userId))).map(row => row.id);
    for (const workspaceId of workspaceIds) await workspaceLock(tx, workspaceId);
    for (const workspaceId of workspaceIds) await lockWorkspaceDocuments(tx, workspaceId);
    // The user row is locked after workspace/document locks, matching content
    // writers' lock order. New FK references cannot be inserted during removal.
    const [person] = await tx.select().from(user).where(eq(user.id, actor.userId)).for('update');
    if (!person) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    confirmName(confirmation, person.name);
    if ((await relatedWorkspaces(tx, actor.userId)).some(id => !workspaceIds.includes(id))) {
      throw new AppError('conflict', 'Tus espacios cambiaron. Actualiza la configuración y vuelve a intentarlo.', 409);
    }
    const deletedWorkspaceIds: string[] = [];
    for (const workspaceId of workspaceIds) {
      const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId));
      if (!workspace) continue;
      const members = await tx.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
      const remaining = members.filter(member => member.userId !== actor.userId);
      if (!remaining.length) {
        await eraseWorkspace(tx, workspaceId);
        deletedWorkspaceIds.push(workspaceId);
        continue;
      }
      const nextAdmin = remaining.find(member => member.role === 'admin');
      if (!nextAdmin) throw new AppError('last_admin', `Antes de eliminar tu cuenta, designa otro administrador en «${workspace.name}» o elimina ese espacio.`, 409);
      // Preserve shared work while removing mandatory creator references to the
      // deleted account, including spaces the person previously left.
      await tx.update(workspaces).set({ createdBy: nextAdmin.userId }).where(and(eq(workspaces.id, workspaceId), eq(workspaces.createdBy, actor.userId)));
      await tx.update(documents).set({ createdBy: nextAdmin.userId }).where(and(eq(documents.workspaceId, workspaceId), eq(documents.createdBy, actor.userId)));
    }
    // A membership change since the dialog opened must not silently expand
    // the deletion. A mismatch rolls back the entire transaction.
    if (expectedSpaces && (expectedSpaces.length !== deletedWorkspaceIds.length ||
      deletedWorkspaceIds.some(id => !expectedSpaces.includes(id)))) {
      throw new AppError('conflict', 'Tus espacios cambiaron. Actualiza la configuración y vuelve a intentarlo.', 409);
    }
    await tx.delete(operations).where(eq(operations.userId, actor.userId));
    await tx.delete(accountActivations).where(eq(accountActivations.email, person.email));
    await tx.delete(workspaceInvitations).where(eq(workspaceInvitations.email, person.email));
    await tx.delete(documentShares).where(eq(documentShares.email, person.email));
    await tx.delete(verification).where(or(eq(verification.value, actor.userId), eq(verification.identifier, person.email)));
    // Shared block history remains, but account deletion must also erase the
    // human profile copied into attribution rows, including hidden blocks.
    // Agent names/images describe the registered client, not its human owner.
    await tx.update(documentHighlights).set({ author: sql`${documentHighlights.author} || '{"name":"Cuenta eliminada","image":null}'::jsonb` })
      .where(sql`${documentHighlights.author}->>'userId' = ${actor.userId} and ${documentHighlights.author}->>'source' <> 'oauth'`);
    await tx.update(documentBlockEditors).set({ name: 'Cuenta eliminada', image: null })
      .where(and(eq(documentBlockEditors.userId, actor.userId), eq(documentBlockEditors.actorKind, 'human')));
    await tx.update(documentComments).set({ replyTo: 'Cuenta eliminada' })
      .where(inArray(documentComments.parentId, tx.select({ id: documentComments.id }).from(documentComments).where(and(eq(documentComments.userId, actor.userId), eq(documentComments.actorKind, 'human')))));
    await tx.update(documentComments).set({ name: 'Cuenta eliminada', image: null })
      .where(and(eq(documentComments.userId, actor.userId), eq(documentComments.actorKind, 'human')));
    // Keep other people's written text, but remove the deleted account as a
    // structured recipient (including agents whose authorization it owned).
    await tx.update(documentComments).set({ mentions: sql`coalesce((select jsonb_agg(mention) from jsonb_array_elements(${documentComments.mentions}) mention where mention->>'userId' <> ${actor.userId}), '[]'::jsonb)` })
      .where(sql`${documentComments.mentions} @> ${JSON.stringify([{ userId: actor.userId }])}::jsonb`);
    // Schema cascades remove memberships, auth sessions, credentials, OAuth
    // clients/tokens/consents/grants; snapshot authors become null.
    await tx.delete(user).where(eq(user.id, actor.userId));
    return { workspaceIds: [...new Set([...workspaceIds, ...sharedIds])], deletedWorkspaceIds };
  });
  return finishLifecycle(actor.userId, affected.workspaceIds, affected.deletedWorkspaceIds);
}
