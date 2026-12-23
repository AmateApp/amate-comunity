import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, documentChain, documentShares, documents, readableDocument, workspaceMembers, user } from '@amate/db';
import { shareRoles, type ShareRole } from '@amate/db/roles';
import { format } from '../i18n/messages';
import type { Locale } from '../i18n/locale';
import { isLocalIdentity } from './local-identity';
import { appLink } from './app-url';
import { assertCollaborationSharing, invalidatePermissions } from './collaboration';
import { sendEmail } from './email';
import { limitEmailRequests } from './email-rate-limit';
import { AppError } from './errors';
import { access, documentAccess, workspaceLock, workspaceScope, type Actor } from './service';

const emailInput = z.email().max(254);
const roleName: Record<ShareRole, string> = { editor: 'editor', reader: 'lector avanzado', viewer: 'lector' };

async function shareableDocument(actor: Actor, id: string, db?: Parameters<typeof documentAccess>[3]) {
  const access = await documentAccess(actor, id, 'editor', db);
  if (access.document.scribaMemoryOwner) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  return access;
}

/** Personal collaborators. An address or name search only filters existing relationships. */
export async function shareSuggestions(actor: Actor, target: 'workspaces' | 'documents', id: string, query: string) {
  const term = z.string().trim().max(254).parse(query).toLowerCase();
  if (target === 'documents') {
    const { document } = await shareableDocument(actor, id);
    await access(actor, document.workspaceId);
    return getDb().select({ name: user.name, email: user.email }).from(workspaceMembers)
      .innerJoin(user, eq(user.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, document.workspaceId), sql`${user.id} <> ${actor.userId}`,
        sql`not exists(select 1 from document_shares where document_id = ${id} and user_id = ${user.id})`,
        sql`(strpos(lower(${user.email}), ${term}) > 0 or strpos(lower(${user.name}), ${term}) > 0)`))
      .orderBy(user.name, user.email).limit(12);
  }
  await access(actor, id, 'admin');
  const alreadyInvited = sql`select u.email from workspace_members m join "user" u on u.id = m.user_id where m.workspace_id = ${id}
          union all select email from workspace_invitations where workspace_id = ${id}
            and revoked_at is null and accepted_at is null and expires_at > now()`;
  const me = actor.userId;
  const contacts = await getDb().execute<{ name: string | null; email: string }>(sql`
    with my_spaces as (select workspace_id from workspace_members where user_id = ${me}),
    live_shares as not materialized (
      select s.* from document_shares s join documents d on d.id = s.document_id and d.workspace_id = s.workspace_id
      where d.deleted_at is null and d.purged_at is null and d.scriba_memory_owner is null
    ), contacts(workspace_id, email, name, last_shared) as (
      select m.workspace_id, u.email, u.name, m.created_at from my_spaces mine
        join workspace_members m using (workspace_id) join "user" u on u.id = m.user_id
      union all
      select sent.workspace_id, coalesce(u.email, sent.email), u.name, sent.created_at from live_shares sent
        left join "user" u on u.id = sent.user_id
        where sent.created_by = ${me} and ${readableDocument(me, sql`sent.document_id`, sql`sent.workspace_id`)}
      union all
      select s.workspace_id, u.email, u.name, s.created_at from live_shares s
        join "user" u on u.id = s.created_by where s.user_id = ${me}
      union all
      select peer.workspace_id, u.email, u.name, peer.created_at from live_shares mine
        join live_shares peer on peer.document_id = mine.document_id join "user" u on u.id = peer.user_id
        where mine.user_id = ${me} and mine.role = 'editor'
      union all
      select i.workspace_id, i.email, null, i.created_at from workspace_invitations i join my_spaces using (workspace_id)
        where i.invited_by = ${me} and i.revoked_at is null and (i.accepted_at is not null or i.expires_at > now())
    ), existing as (${alreadyInvited})
    select max(c.name) as name, lower(c.email) as email from contacts c
      where lower(c.email) <> (select lower(email) from "user" where id = ${me})
        and not exists (select 1 from existing e where lower(e.email) = lower(c.email))
        ${actor.allowedWorkspaceIds ? sql`and ${inArray(sql`c.workspace_id`, actor.allowedWorkspaceIds)}` : sql``}
      group by lower(c.email)
      having strpos(lower(c.email), ${term}) > 0 or strpos(lower(max(c.name)), ${term}) > 0
      order by max(c.last_shared) desc, lower(c.email) limit 12
  `);
  return contacts.rows.filter(contact => !isLocalIdentity(contact.email));
}

/**
 * People a page or folder is shared with: directly, or through one of its
 * ancestors. Anyone who can edit the node manages its direct shares.
 */
export async function listShares(actor: Actor, documentId: string) {
  const { document, member } = await shareableDocument(actor, documentId);
  const db = getDb();
  const chain = await documentChain(db, document.workspaceId, documentId);
  const rows = await db.select({
    id: documentShares.id, documentId: documentShares.documentId, email: documentShares.email, role: documentShares.role,
    userId: documentShares.userId, name: user.name, accountEmail: user.email, memberId: workspaceMembers.userId,
  }).from(documentShares).leftJoin(user, eq(user.id, documentShares.userId))
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, documentShares.workspaceId), eq(workspaceMembers.userId, documentShares.userId)))
    .where(and(eq(documentShares.workspaceId, document.workspaceId), inArray(documentShares.documentId, chain)));
  const ancestors = chain.length > 1 ? await db.select({ id: documents.id, title: documents.title, kind: documents.kind }).from(documents).where(inArray(documents.id, chain.slice(1))) : [];
  // Walking down from the root, an ancestor is known to this person once a share of theirs covers it.
  const known = new Set<string>();
  let covered = Boolean((await workspaceScope(actor, document.workspaceId)).memberRole);
  for (const id of [...chain].reverse()) {
    covered ||= rows.some(row => row.documentId === id && row.userId === actor.userId);
    if (covered) known.add(id);
  }
  const depth = new Map(chain.map((id, index) => [id, index]));
  return {
    document: { id: document.id, title: document.title, kind: document.kind, workspaceId: document.workspaceId },
    role: member.role,
    shares: rows.sort((a, b) => depth.get(a.documentId)! - depth.get(b.documentId)! || a.email.localeCompare(b.email)).map(row => {
      const source = row.documentId === documentId ? null : ancestors.find(ancestor => ancestor.id === row.documentId);
      return {
        id: row.id, email: row.accountEmail ?? row.email, name: row.name ?? null, role: row.role, isMember: Boolean(row.memberId), pending: !row.userId, self: row.userId === actor.userId,
        // An ancestor outside what this person reaches is acknowledged without naming it.
        inheritedFrom: row.documentId === documentId ? null : source && known.has(source.id) ? source : { id: null, title: null, kind: 'folder' as const },
      };
    }),
  };
}
const membersOnly = () => new AppError('member_required', 'Solo puedes compartir con miembros de este espacio.', 403);

/** Grant a workspace member an additional role on this node or subtree. */
export async function shareDocument(actor: Actor, documentId: string, rawEmail: string, role: ShareRole, locale: Locale = 'es') {
  const email = emailInput.parse(rawEmail.trim().toLowerCase());
  z.enum(shareRoles).parse(role);
  const { document } = await shareableDocument(actor, documentId);
  const [sender] = await getDb().select({ name: user.name, email: user.email }).from(user).where(eq(user.id, actor.userId));
  if (sender?.email.toLowerCase() === email) throw new AppError('already_shared', 'Ya tienes acceso a este elemento.', 409);
  await assertCollaborationSharing();
  await limitEmailRequests(`shares:${document.workspaceId}`, actor.userId, 30);
  await limitEmailRequests(`share-address:${document.workspaceId}`, email, 5);
  const share = await getDb().transaction(async tx => {
    await workspaceLock(tx, document.workspaceId);
    const current = await shareableDocument(actor, documentId, tx);
    await access(actor, document.workspaceId, 'viewer', tx);
    const [person] = await tx.select({ id: user.id }).from(user)
      .innerJoin(workspaceMembers, eq(workspaceMembers.userId, user.id))
      .where(and(eq(workspaceMembers.workspaceId, document.workspaceId), eq(user.email, email)));
    if (!person) throw membersOnly();
    const [existing] = await tx.select({ id: documentShares.id }).from(documentShares).where(and(eq(documentShares.documentId, documentId), eq(documentShares.email, email)));
    const [record] = await tx.insert(documentShares).values({ id: randomUUID(), documentId, workspaceId: document.workspaceId, email, userId: person.id, role, createdBy: actor.userId })
      .onConflictDoUpdate({ target: [documentShares.documentId, documentShares.email], set: { role, userId: person.id } }).returning({ id: documentShares.id });
    return { id: record.id, created: !existing, title: current.document.title, kind: current.document.kind };
  });
  if (share.created) {
    try {
      await sendEmail({
        locale, to: email, subject: format(locale, 'Compartieron «{{title}}» contigo en Amate', { title: share.title }), title: 'Algo nuevo para leer juntos.',
        description: format(locale, share.kind === 'folder'
          ? '{{name}} compartió contigo la carpeta «{{title}}» y todo su contenido como {{role}}. Ábrela en tu espacio de Amate.'
          : '{{name}} compartió contigo la página «{{title}}» como {{role}}. Ábrela en tu espacio de Amate.',
        { name: sender?.name ?? 'Alguien', title: share.title, role: format(locale, roleName[role]) }),
        action: 'Abrir en Amate', url: appLink(`/app?workspace=${document.workspaceId}&document=${documentId}`),
        expiry: 'Conservarás el acceso hasta que alguien lo retire.', idempotencyKey: `document-share/${share.id}`,
      });
    } catch (error) {
      await getDb().delete(documentShares).where(eq(documentShares.id, share.id));
      throw error;
    }
  }
  await invalidatePermissions(document.workspaceId, actor.userId);
  return { success: true, id: share.id };
}

/** Change the role of a direct share, or withdraw it with `role: null`. */
export async function changeShare(actor: Actor, documentId: string, shareId: string, role: ShareRole | null) {
  if (role !== null) z.enum(shareRoles).parse(role);
  const { document } = await shareableDocument(actor, documentId);
  await getDb().transaction(async tx => {
    await workspaceLock(tx, document.workspaceId);
    await shareableDocument(actor, documentId, tx);
    const condition = and(eq(documentShares.id, shareId), eq(documentShares.documentId, documentId));
    if (role !== null) {
      await access(actor, document.workspaceId, 'viewer', tx);
      const [recipient] = await tx.select({ userId: workspaceMembers.userId }).from(documentShares)
        .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, documentShares.workspaceId), eq(workspaceMembers.userId, documentShares.userId)))
        .where(condition);
      if (!recipient) throw membersOnly();
    }
    const changed = role === null ? await tx.delete(documentShares).where(condition).returning({ id: documentShares.id })
      : await tx.update(documentShares).set({ role }).where(condition).returning({ id: documentShares.id });
    // Inherited access is managed on the page or folder that grants it.
    if (!changed.length) throw new AppError('not_found', 'No se encontró este acceso compartido.', 404);
  });
  await invalidatePermissions(document.workspaceId, actor.userId);
  return { success: true };
}
