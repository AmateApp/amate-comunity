import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { documents, documentFavorites, documentShares, getDb, scribaMemoryRole, workspaceMembers, workspaceSidebarShortcuts as shortcuts } from '@amate/db';
import { effectiveRoles, hasRole, strongerRole, type Role } from '@amate/db/roles';
import { AppError } from './errors';
import { documentAccess, documentListColumns, visibleDocuments, workspaceLock, workspaceScope, type Actor } from './service';
import { availableSidebarShortcuts, defaultSidebarItems, type DocumentVisibility, type SidebarItem } from './sidebar-options';
import { published } from './publication/publication';
import { memoryFolder } from './scriba/memory';
import { memberCompanionName } from './scriba/companion-profile';
import type { Locale } from '../i18n/locale';
import { format } from '../i18n/messages';
import { withMemoryFolderTitle } from './workspace-links';

export async function getWorkspaceSidebar(actor: Actor, workspaceId: string, locale: Locale = 'es') {
  const result = await readWorkspaceSidebar(actor, workspaceId, locale);
  if (result.member && !result.documents.some(item => item.scribaMemoryEntry === 'folder')) {
    try { await memoryFolder(actor, workspaceId, locale); }
    catch (error) {
      const databaseError = error as { code?: string; cause?: { code?: string } };
      if ((databaseError?.cause?.code ?? databaseError?.code) !== 'P4001') throw error;
      return result;
    }
    return readWorkspaceSidebar(actor, workspaceId, locale);
  }
  return result;
}

// Only grants that increase someone's inherited role introduce a new access boundary.
function shareBoundaries(nodes: { id: string; parentId: string | null }[], grants: {
  documentId: string; userId: string | null; role: Role; membership: Role | null;
}[]) {
  const parents = new Map(nodes.map(node => [node.id, node]));
  const recipients = new Map<string, { membership?: Role; direct: Map<string, Role> }>();
  for (const grant of grants) {
    if (!grant.userId || !parents.has(grant.documentId) || hasRole(grant.membership ?? undefined, grant.role)) continue;
    const recipient = recipients.get(grant.userId) ?? { membership: grant.membership ?? undefined, direct: new Map<string, Role>() };
    recipient.direct.set(grant.documentId, strongerRole(recipient.direct.get(grant.documentId), grant.role)!);
    recipients.set(grant.userId, recipient);
  }
  const changed = new Set<string>();
  for (const { direct, membership } of recipients.values()) {
    // Resolve only paths leading to this recipient's grants, not the entire workspace per person.
    const paths = new Map<string, (typeof nodes)[number]>();
    for (const id of direct.keys()) {
      let node = parents.get(id);
      while (node && !paths.has(node.id)) {
        paths.set(node.id, node);
        node = node.parentId ? parents.get(node.parentId) : undefined;
      }
    }
    const roles = effectiveRoles([...paths.values()], membership, direct);
    for (const [id, role] of direct) {
      const parent = paths.get(id)?.parentId;
      if (!hasRole(parent ? roles.get(parent) : membership, role)) changed.add(id);
    }
  }
  return changed;
}

function readWorkspaceSidebar(actor: Actor, workspaceId: string, locale: Locale) {
  return getDb().transaction(async tx => {
    const scope = await workspaceScope(actor, workspaceId, tx);
    const member = Boolean(scope.memberRole) && !actor.agentClientId && !actor.allowedWorkspaceIds;
    const rows = await tx.select({
      ...documentListColumns,
      starterFolder: documents.starterFolder,
      scribaMemoryEntry: documents.scribaMemoryEntry,
      published: sql<boolean>`${published(workspaceId)}`,
      favorite: sql<boolean>`${documentFavorites.documentId} is not null`,
    }).from(documents)
      .leftJoin(documentFavorites, and(eq(documentFavorites.documentId, documents.id), eq(documentFavorites.userId, actor.userId)))
      .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt),
        or(isNull(documents.scribaMemoryOwner), member ? eq(documents.scribaMemoryOwner, actor.userId) : undefined)))
      .orderBy(documents.createdAt, sql`case when ${documents.scribaMemoryEntry} = 'notes' then 1 else 0 end`, documents.id);
    const grants = await tx.select({ documentId: documentShares.documentId, userId: documentShares.userId,
      role: documentShares.role, membership: workspaceMembers.role }).from(documentShares)
      .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, documentShares.userId)))
      .where(and(eq(documentShares.workspaceId, workspaceId), isNotNull(documentShares.userId)));
    const boundaries = shareBoundaries(rows, grants);
    const [otherMember] = await tx.select({ id: workspaceMembers.userId }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), ne(workspaceMembers.userId, actor.userId))).limit(1);
    const activeShares = grants.filter(grant => otherMember || grant.userId !== actor.userId);
    const shared = effectiveRoles(rows, undefined, new Map(activeShares.map(grant => [grant.documentId, 'viewer' as const])));
    const publicIds = new Set(rows.filter(row => row.published).map(row => row.id));
    const memoryTitle = member ? format(locale, 'Memoria {{companion}}', { companion: await memberCompanionName(actor.userId, locale, tx) }) : '';
    const saved = await tx.select({ key: shortcuts.shortcut, pinned: shortcuts.pinned }).from(shortcuts)
      .where(and(eq(shortcuts.workspaceId, workspaceId), eq(shortcuts.userId, actor.userId)));
    const preferences = new Map(saved.map(row => [row.key, row.pinned]));
    const available: SidebarItem[] = availableSidebarShortcuts(scope.memberRole);
    if (member && rows.some(row => row.starterFolder)) available.unshift('welcome');
    return {
      member,
      documents: visibleDocuments(rows, scope).map(({ published: isPublic, ...row }) => {
        const visibility: DocumentVisibility = row.scribaMemoryEntry ? 'private' : isPublic ? 'published'
          : shared.has(row.id) ? 'shared' : otherMember ? 'workspace' : 'private';
        const accessBoundary = !row.parentId || boundaries.has(row.id) || isPublic !== publicIds.has(row.parentId);
        return { ...withMemoryFolderTitle(row, memoryTitle), visibility, accessBoundary, role: row.scribaMemoryEntry ? scribaMemoryRole(row.scribaMemoryEntry) : row.role };
      }),
      shortcuts: available.filter(key => preferences.get(key) ?? defaultSidebarItems.has(key)),
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export function setDocumentFavorite(actor: Actor, documentId: string, favorite: boolean) {
  return getDb().transaction(async tx => {
    const [node] = await tx.select({ workspaceId: documents.workspaceId }).from(documents).where(eq(documents.id, documentId));
    if (!node) throw new AppError('not_found', 'No se encontró el documento.', 404);
    await workspaceLock(tx, node.workspaceId);
    await documentAccess(actor, documentId, 'viewer', tx);
    if (favorite) await tx.insert(documentFavorites).values({ documentId, userId: actor.userId }).onConflictDoNothing();
    else await tx.delete(documentFavorites).where(and(eq(documentFavorites.documentId, documentId), eq(documentFavorites.userId, actor.userId)));
    return { favorite };
  });
}

export function setSidebarShortcut(actor: Actor, workspaceId: string, shortcut: SidebarItem, pinned: boolean) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    const scope = await workspaceScope(actor, workspaceId, tx);
    const allowed = shortcut === 'welcome' ? Boolean(scope.memberRole) : availableSidebarShortcuts(scope.memberRole).includes(shortcut);
    if (!allowed) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
    await tx.insert(shortcuts).values({ workspaceId, userId: actor.userId, shortcut, pinned })
      .onConflictDoUpdate({ target: [shortcuts.userId, shortcuts.workspaceId, shortcuts.shortcut], set: { pinned } });
    return { shortcut, pinned };
  });
}
