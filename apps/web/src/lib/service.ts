import { searchPassage } from './search-passage';
import { brandEntitlement, effectiveBranding } from './edition';
import type { Locale } from '../i18n/locale';
import { format } from '../i18n/messages';
import { effectiveRoles, hasRole, strongerRole, type Role } from '@amate/db/roles';
import { randomUUID, createHash } from 'node:crypto';
import { getTableColumns, and, eq, isNull, desc, inArray, or, sql } from 'drizzle-orm';
import { containingSkill, packageTree, validPackageTree, validSkillPath, materializeSkill, fileHash, textFormat, type FileFormat, getDb, workspaces, workspaceLock, workspaceMembers, workspaceInviteLinks, documents, knowledgeDocuments, documentShares, documentSnapshots, documentBlockEditors, operations, user, recordBlockEdits, resolveBlockEditorActor, documentChain, resolveDocumentRole } from '@amate/db';
import { decodeSkillText, inspectSkill, jsonDocument, skillFileContent, SKILL_CODEC_VERSION, createDocument as createYDocument, createDocumentFromJson, readDocument as readYDocument, getDocumentBlocks, type CreateDatabaseInput, type UpdateDatabaseInput, type ReadDatabaseInput, type DatabaseReceipt, type readDatabases } from '@amate/editor';
import * as Y from 'yjs';
import { allowsAgentApplicationAction, appRequest, requiresAppEditor } from '@amate/editor/application';
import { AppError, conflict } from './errors';
import { callCollaboration, collaborationToken, userColor, invalidatePermissions, assertCollaborationCompatible } from './collaboration';
import type { BlockEditDetail, BlockEditorActor, BlockEditorEntry, BlockEditorsResponse } from './block-editors';
import { agentBrand } from './agent-brand';
import { activeScribaApproval, type ScribaApproval, type NavigationLabel } from '@amate/db';
import { stableOperationId } from './scriba/operation-id';
import { seedMemoryFolder } from './scriba/memory-seed';

export type Actor = { userId: string; allowedWorkspaceIds?: string[]; agentClientId?: string; captureChanges?: boolean; companionHighlights?: true; scribaApproval?: ScribaApproval };
type Content = { markdown: string; revision: string; sections: { id: string; title: string; hash: string; markdown: string }[] };
type DocumentInput = { workspaceId: string; parentId?: string | null; title: string; kind?: 'page' | 'folder'; markdown?: string; fileFormat?: 'markdown' | 'code'; navigationLabel?: NavigationLabel | null; operationId?: string };
type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function assertRole(role: Role, required: Role) {
  if (!hasRole(role, required)) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
}
export function assertWorkspaceGrant(actor: Actor, workspaceId: string) {
  if (actor.allowedWorkspaceIds && !actor.allowedWorkspaceIds.includes(workspaceId)) throw new AppError('not_found', 'No se encontró el espacio.', 404);
}
export async function access(actor: Actor, workspaceId: string, required: Role = 'viewer', db: Db | Tx = getDb()) {
  assertWorkspaceGrant(actor, workspaceId);
  const [membership] = await db.select().from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actor.userId)));
  if (!membership) throw new AppError('not_found', 'No se encontró el espacio.', 404);
  assertRole(membership.role, required);
  return membership;
}
/**
 * What a person reaches in one workspace: everything with their membership role,
 * plus the pages and folders shared with them (each share covers its subtree).
 */
export interface WorkspaceScope { workspaceId: string; memberRole?: Role; shares: Map<string, Role> }
export const documentListColumns = {
  id: documents.id, workspaceId: documents.workspaceId, parentId: documents.parentId,
  skillEnabled: documents.skillEnabled, title: documents.title, navigationLabel: documents.navigationLabel, kind: documents.kind,
  revision: documents.revision, updatedAt: documents.updatedAt,
};

/** Guests see only reachable rows, with the root of each shared subtree detached from its private parent. */
export function visibleDocuments<T extends { id: string; parentId: string | null }>(rows: T[], scope: WorkspaceScope) {
  const roles = effectiveRoles(rows, scope.memberRole, scope.shares);
  return rows.flatMap(row => {
    const role = roles.get(row.id);
    return role ? [{ ...row, parentId: row.parentId && roles.has(row.parentId) ? row.parentId : null, role }] : [];
  });
}

export async function workspaceScope(actor: Actor, workspaceId: string, db: Db | Tx = getDb()): Promise<WorkspaceScope> {
  assertWorkspaceGrant(actor, workspaceId);
  const [membership] = await db.select({ role: workspaceMembers.role }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actor.userId)));
  const rows = await db.select({ documentId: documentShares.documentId, role: documentShares.role }).from(documentShares)
    .innerJoin(documents, and(eq(documents.id, documentShares.documentId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)))
    .where(and(eq(documentShares.workspaceId, workspaceId), eq(documentShares.userId, actor.userId)));
  if (!membership && !rows.length) throw new AppError('not_found', 'No se encontró el espacio.', 404);
  return { workspaceId, memberRole: membership?.role, shares: new Map(rows.map(row => [row.documentId, row.role])) };
}
/**
 * Role on one node and the role inherited from its container. The container of
 * a root node is the workspace itself, which only members can change.
 */
export async function nodeAccess(actor: Actor, workspaceId: string, id: string | null, db: Db | Tx = getDb()) {
  const scope = await workspaceScope(actor, workspaceId, db);
  if (id === null) return { scope, role: scope.memberRole, inherited: scope.memberRole };
  const [node] = await db.select({ memoryOwner: documents.scribaMemoryOwner }).from(documents).where(and(eq(documents.id, id), eq(documents.workspaceId, workspaceId)));
  if (!node || node.memoryOwner) return { scope, role: undefined, inherited: undefined };
  const chain = scope.shares.size ? await documentChain(db, workspaceId, id) : [id];
  const inherited = chain.slice(1).reduce<Role | undefined>((role, ancestor) => strongerRole(role, scope.shares.get(ancestor)), scope.memberRole);
  return { scope, role: strongerRole(inherited, scope.shares.get(id)), inherited };
}
/** Effective role on every live node the person reaches in a workspace. */
export async function reachableNodes(actor: Actor, workspaceId: string, db: Db | Tx = getDb()) {
  const scope = await workspaceScope(actor, workspaceId, db);
  const nodes = await db.select({ id: documents.id, parentId: documents.parentId }).from(documents).where(and(eq(documents.workspaceId, workspaceId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)));
  return { scope, roles: effectiveRoles(nodes, scope.memberRole, scope.shares) };
}
/** Creating in, moving into or removing from a container needs the editor role on it. */
export async function assertContainer(actor: Actor, workspaceId: string, parentId: string | null, db: Db | Tx = getDb()) {
  const { role } = await nodeAccess(actor, workspaceId, parentId, db);
  if (!role) {
    if (parentId === null) throw new AppError('forbidden', 'Solo los miembros del espacio pueden organizar su raíz. Usa una página o carpeta compartida contigo.', 403);
    throw new AppError('invalid_parent', 'La página superior no existe en este espacio.', 400);
  }
  assertRole(role, 'editor');
  return role;
}
function assertRelocatable(inherited: Role | undefined) {
  if (!hasRole(inherited, 'editor')) throw new AppError('forbidden', 'Solo puedes mover o eliminar elementos dentro de una página o carpeta que puedas editar.', 403);
}
export async function documentAccess(actor: Actor, id: string, required: Role = 'viewer', db: Db | Tx = getDb()) {
  const allowMemory = !actor.agentClientId && !actor.allowedWorkspaceIds;
  const [document] = await db.select().from(documents).where(and(eq(documents.id, id), isNull(documents.deletedAt),
    or(isNull(documents.scribaMemoryOwner), allowMemory ? eq(documents.scribaMemoryOwner, actor.userId) : undefined)));
  if (!document) throw new AppError('not_found', 'No se encontró el documento.', 404);
  const { role, inherited } = document.scribaMemoryOwner
    ? { role: await resolveDocumentRole(db, { documentId: id, workspaceId: document.workspaceId, userId: actor.userId, allowScribaMemory: allowMemory }), inherited: undefined }
    : await nodeAccess(actor, document.workspaceId, id, db);
  if (!role) throw new AppError('not_found', 'No se encontró el espacio.', 404);
  assertRole(role, required);
  const [person] = await db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId));
  return { document, member: { role }, inherited, identity: { userId: actor.userId, name: person?.name ?? 'Usuario', documentId: id, workspaceId: document.workspaceId, role, ...(actor.agentClientId ? { agentClientId: actor.agentClientId } : {}) } };
}
function blockEditorOwnerName(workspaceId: string) {
  return sql<string | null>`case when ${documentBlockEditors.actorKind} = 'agent' and exists (
    select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId} = ${workspaceId} offset 1
  ) then (select ${user.name} from ${user} where ${user.id} = ${documentBlockEditors.userId}) end`;
}

function blockEditorActor(row: Pick<typeof documentBlockEditors.$inferSelect, 'actorKey' | 'actorKind' | 'name' | 'image' | 'userId' | 'clientId'> & { ownerName: string | null }): BlockEditorActor {
  const deleted = row.userId === null && row.actorKind === 'human';
  const brand = row.actorKind === 'agent' ? agentBrand(row.clientId) : null;
  return {
    key: row.actorKey, kind: row.actorKind, name: deleted ? 'Cuenta eliminada' : brand === 'codex' ? 'Codex' : row.name,
    image: deleted ? null : row.image, brand, ...(row.ownerName && { ownerName: row.ownerName }),
  };
}
export { workspaceLock };
async function checkSkillLocation(tx: Tx, workspaceId: string, id: string) {
  const root = await containingSkill(tx, workspaceId, id);
  if (root && !validPackageTree(await packageTree(tx, workspaceId, root)))
    throw new AppError('skill_path', 'La carpeta contiene rutas duplicadas, anidadas o fuera de los límites.', 409);
}
function assertPage(document: { kind: string }) {
  if (document.kind === 'folder') throw new AppError('folder_content', 'Las carpetas no tienen contenido, colaboración ni historial de versiones.', 400);
}
async function replay(actor: Actor, id: string, operationId: string, kind: string, input: unknown, db: Db | Tx = getDb()) {
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const [previous] = await db.select().from(operations).where(eq(operations.id, operationId));
  if (previous) {
    if (previous.userId !== actor.userId || previous.documentId !== id || previous.kind !== kind || previous.fingerprint !== fingerprint) conflict('El identificador de operación ya fue utilizado con otros datos.');
    return { fingerprint, previous: JSON.parse(previous.result) };
  }
  return { fingerprint, previous: undefined };
}
async function remember(actor: Actor, id: string, operationId: string, kind: string, fingerprint: string, result: unknown, db: Db | Tx = getDb()) {
  await db.insert(operations).values({ id: operationId, userId: actor.userId, documentId: id, kind, fingerprint, result: JSON.stringify(result) });
}

async function withDocumentAsset<T>(actor: Actor, documentId: string, save: (tx: Tx, directory: string) => Promise<T>) {
  return getDb().transaction(async tx => {
    // An upload that already started must finish before workspace/account
    // deletion purges its assets; otherwise it could leave an orphan asset.
    const allowMemory = !actor.agentClientId && !actor.allowedWorkspaceIds;
    const [document] = await tx.select().from(documents).where(and(eq(documents.id, documentId), isNull(documents.deletedAt),
      or(isNull(documents.scribaMemoryOwner), allowMemory ? eq(documents.scribaMemoryOwner, actor.userId) : undefined))).for('update');
    if (!document) throw new AppError('not_found', 'No se encontró el documento.', 404);
    assertWorkspaceGrant(actor, document.workspaceId);
    const role = await resolveDocumentRole(tx, { documentId, workspaceId: document.workspaceId, userId: actor.userId, allowScribaMemory: allowMemory }, true);
    if (!role) throw new AppError('not_found', 'No se encontró el documento.', 404);
    assertRole(role, 'editor'); assertPage(document);
    if (actor.agentClientId && !await resolveBlockEditorActor(tx, actor, document.workspaceId)) {
      throw new AppError('forbidden', 'La autorización del editor ya no es válida.', 403);
    }
    return save(tx, `images/${document.workspaceId}/${document.id}`);
  });
}

async function countAssetBytes(tx: Tx, documentId: string, bytes: number) {
  await tx.update(documents).set({ assetBytes: sql`${documents.assetBytes} + ${bytes}` }).where(eq(documents.id, documentId));
}

export const service = {
  async leaveWorkspace(actor: Actor, workspaceId: string, confirmation: string) {
    const { leaveWorkspace } = await import('./account-lifecycle');
    return leaveWorkspace(actor, workspaceId, confirmation);
  },
  async deleteWorkspace(actor: Actor, workspaceId: string, confirmation: string) {
    const { deleteWorkspace } = await import('./account-lifecycle');
    return deleteWorkspace(actor, workspaceId, confirmation);
  },
  async deleteAccount(actor: Actor, confirmation: string, expectedSpaces?: string[]) {
    const { deleteAccount } = await import('./account-lifecycle');
    return deleteAccount(actor, confirmation, expectedSpaces);
  },
  async imageDirectory(actor: Actor, documentId: string, required: Role = 'viewer', file?: string) {
    const { document } = await documentAccess(actor, documentId, required);
    assertPage(document);
    return `images/${document.workspaceId}/${(file && document.mediaOrigins?.[file]) || document.id}`;
  },
  async voiceDirectory(actor: Actor, documentId: string, required: 'viewer' | 'editor', file?: string) {
    if (!actor.agentClientId) return service.imageDirectory(actor, documentId, required, file);
    return getDb().transaction(async tx => {
      const { document } = await documentAccess(actor, documentId, required, tx);
      assertPage(document);
      if (!await resolveBlockEditorActor(tx, actor, document.workspaceId)) {
        throw new AppError('forbidden', 'La autorización del editor ya no es válida.', 403);
      }
      return `images/${document.workspaceId}/${(file && document.mediaOrigins?.[file]) || document.id}`;
    });
  },
  async uploadImage(actor: Actor, documentId: string, bytes: Uint8Array, contentType: string) {
    const { storeImage } = await import('./image-storage');
    return withDocumentAsset(actor, documentId, async (tx, directory) => {
      await countAssetBytes(tx, documentId, bytes.byteLength);
      return storeImage(directory, documentId, bytes, contentType);
    });
  },
  async uploadVoice(actor: Actor, documentId: string, pcm: Uint8Array, operationId: string) {
    const { validateVoicePcm, voiceWav } = await import('./voice-audio');
    const { putPrivateAsset } = await import('./image-storage');
    validateVoicePcm(pcm);
    const pcmHash = createHash('sha256').update(pcm).digest('hex');
    const kind = 'upload-voice-note';
    return withDocumentAsset(actor, documentId, async (tx, directory) => {
      const { previous, fingerprint } = await replay(actor, documentId, operationId, kind, { pcmHash, client: actor.agentClientId }, tx);
      if (previous) return previous as { documentId: string; assetId: string };
      const source = { documentId, assetId: randomUUID() };
      const wav = voiceWav(pcm);
      await remember(actor, documentId, operationId, kind, fingerprint, source, tx);
      try { await countAssetBytes(tx, documentId, wav.byteLength); }
      catch (error) {
        if ((error as { cause?: { code?: string } })?.cause?.code !== 'P4001') throw error;
        throw new AppError('storage_limit', 'Se alcanzó el límite de almacenamiento del espacio.', 413);
      }
      await putPrivateAsset(`${directory}/${source.assetId}.wav`, wav, 'audio/wav');
      return source;
    });
  },
  /**
   * Workspaces the person belongs to (`access: 'member'`) and workspaces where
   * only some pages or folders were shared with them (`access: 'shared'`, with
   * the strongest of those roles).
   */
  async listWorkspaces(actor: Actor) {
    const member = await getDb().select({ id: workspaces.id, name: workspaces.name, homeDocumentId: workspaces.homeDocumentId, branding: effectiveBranding(), brandingAvailable: brandEntitlement(workspaces.id), brandingRevision: workspaces.brandingRevision, role: workspaceMembers.role, createdAt: workspaces.createdAt }).from(workspaces).innerJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id)).where(eq(workspaceMembers.userId, actor.userId)).orderBy(workspaces.createdAt);
    const shared = await getDb().select({ id: workspaces.id, name: workspaces.name, branding: effectiveBranding(), brandingAvailable: brandEntitlement(workspaces.id), brandingRevision: workspaces.brandingRevision, role: documentShares.role, createdAt: workspaces.createdAt }).from(documentShares)
      .innerJoin(documents, and(eq(documents.id, documentShares.documentId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)))
      .innerJoin(workspaces, eq(workspaces.id, documentShares.workspaceId))
      .where(eq(documentShares.userId, actor.userId)).orderBy(workspaces.createdAt);
    const result = new Map<string, { id: string; name: string; role: Role; access: 'member' | 'shared'; homeDocumentId?: string | null; branding: typeof workspaces.$inferSelect.branding; brandingRevision: number; brandingAvailable?: boolean }>(member.map(({ createdAt: _createdAt, homeDocumentId, ...workspace }) => [workspace.id, { ...workspace, ...(!actor.allowedWorkspaceIds && homeDocumentId && { homeDocumentId }), access: 'member' }]));
    for (const { createdAt: _createdAt, ...workspace } of shared) {
      const known = result.get(workspace.id);
      if (!known) result.set(workspace.id, { ...workspace, access: 'shared' });
      else if (known.access === 'shared') known.role = strongerRole(known.role, workspace.role)!;
    }
    return [...result.values()].filter(w => !actor.allowedWorkspaceIds || actor.allowedWorkspaceIds.includes(w.id));
  },
  async setWorkspaceHome(actor: Actor, workspaceId: string, documentId: string | null) {
    return getDb().transaction(async tx => {
      await workspaceLock(tx, workspaceId);
      await access(actor, workspaceId, 'admin', tx);
      if (documentId) {
        const { document } = await documentAccess(actor, documentId, 'viewer', tx);
        if (document.workspaceId !== workspaceId || document.kind !== 'page' || document.scribaMemoryOwner)
          throw new AppError('invalid_home', 'Elige una página de este espacio.', 400);
      }
      await tx.update(workspaces).set({ homeDocumentId: documentId }).where(eq(workspaces.id, workspaceId));
      return { homeDocumentId: documentId };
    });
  },
  async createWorkspace(actor: Actor, name: string, locale: Locale = 'es') {
    if (actor.allowedWorkspaceIds) throw new AppError('forbidden', 'Esta autorización no permite crear espacios.', 403);
    const id = randomUUID();
    await getDb().transaction(async tx => {
      await tx.insert(workspaces).values({ id, name, createdBy: actor.userId });
      await tx.insert(workspaceMembers).values({ workspaceId: id, userId: actor.userId, role: 'admin' });
      await seedMemoryFolder(tx, actor.userId, id, locale);
    });
    return { id, name, role: 'admin' as const, access: 'member' as const };
  },
  async listMembers(actor: Actor, workspaceId: string) {
    await access(actor, workspaceId, 'admin');
    return getDb().select({ userId: user.id, name: user.name, email: user.email, role: workspaceMembers.role }).from(workspaceMembers).innerJoin(user, eq(workspaceMembers.userId, user.id)).where(eq(workspaceMembers.workspaceId, workspaceId));
  },
  async addMember(actor: Actor, workspaceId: string, email: string, role: Role, locale: Locale = 'es') {
    const { inviteMember } = await import('./account-emails');
    return inviteMember(actor, workspaceId, email, role, locale);
  },
  async changeMember(actor: Actor, workspaceId: string, userId: string, role: Role | null) {
    // Older collaboration servers do not recognize the basic reader policy.
    if (role === 'viewer') {
      await access(actor, workspaceId, 'admin');
      await assertCollaborationCompatible();
    }
    await getDb().transaction(async tx => {
      await workspaceLock(tx, workspaceId); await access(actor, workspaceId, 'admin', tx);
      const members = await tx.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
      const current = members.find(m => m.userId === userId);
      if (!current) throw new AppError('not_found', 'No se encontró al miembro.', 404);
      if (current.role === 'admin' && role !== 'admin' && members.filter(m => m.role === 'admin').length === 1) throw new AppError('last_admin', 'El espacio necesita al menos un administrador.', 409);
      const condition = and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId));
      if (role === null || (current.role === 'admin' && role !== 'admin')) {
        // A removed member must not regain access with the same invitation.
        await tx.delete(workspaceInviteLinks).where(and(eq(workspaceInviteLinks.workspaceId, workspaceId),
          role === null ? undefined : eq(workspaceInviteLinks.invitedBy, userId)));
      }
      if (role === null) {
        await tx.delete(workspaceMembers).where(condition);
        // Removing a person from the space withdraws everything shared with them in it.
        await tx.delete(documentShares).where(and(eq(documentShares.workspaceId, workspaceId), eq(documentShares.userId, userId)));
      }
      else await tx.update(workspaceMembers).set({ role }).where(condition);
    });
    await invalidatePermissions(workspaceId, actor.userId);
    return { success: true };
  },
  /** Every node the person reaches, with their role on it. A shared subtree appears at the root. */
  async listDocuments(actor: Actor, workspaceId: string) {
    const scope = await workspaceScope(actor, workspaceId);
    const rows = await getDb().select(documentListColumns).from(documents).where(and(eq(documents.workspaceId, workspaceId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt))).orderBy(documents.createdAt);
    return visibleDocuments(rows, scope);
  },
  // Basic readers render current content through a read-only collaboration
  // session. Do not return a Markdown export or section bodies in this response.
  async documentDetails(actor: Actor, id: string, locale: Locale = 'es', includeCreatorName = true) {
    const { document, member, inherited, identity } = await documentAccess(actor, id);
    const { annotationsRevision: _annotationsRevision, searchText: _searchText, mediaOrigins: _mediaOrigins, createdBy, scribaMemoryOwner, ...metadata } = document;
    if (metadata.scribaMemoryEntry === 'folder') metadata.title = format(locale, 'Memoria Ambar');
    // The parent of a shared subtree is not part of what was shared.
    if (!inherited && !scribaMemoryOwner) metadata.parentId = null;
    const canInspect = hasRole(member.role, 'reader');
    const [content, creator] = await Promise.all([
      document.kind === 'folder' || !canInspect
        ? { markdown: '', revision: String(document.revision), sections: [] }
        : callCollaboration<Content>(identity, 'read'),
      includeCreatorName && canInspect && createdBy ? getDb().select({ name: user.name }).from(user).where(eq(user.id, createdBy)) : [],
    ]);
    return { ...metadata, ...(canInspect ? { createdBy } : {}), ...(canInspect && includeCreatorName ? { creatorName: creator[0]?.name ?? null } : {}), ...content, metadataRevision: document.revision, role: member.role };
  },
  async readDocument(actor: Actor, id: string, locale?: Locale) {
    await documentAccess(actor, id, 'reader');
    const detail = await service.documentDetails(actor, id, locale, false);
    assertRole(detail.role, 'reader');
    return detail;
  },
  async createDocument(actor: Actor, input: DocumentInput, authorize?: (tx: Tx) => Promise<void>, options?: { transaction: Tx; privatePage?: true; skill?: { format: FileFormat; original?: Buffer; bytes?: Buffer }; template?: { id: string; content?: Parameters<typeof createDocumentFromJson>[0]; mediaOrigins?: Record<string, string>; publication: typeof documents.$inferSelect.publication } }) {
    await assertContainer(actor, input.workspaceId, input.parentId ?? null, options?.transaction);
    const kind = input.kind ?? 'page';
    if (kind !== 'page' && kind !== 'folder') throw new AppError('invalid_kind', 'El tipo debe ser página o carpeta.', 400);
    if (kind === 'folder' && input.markdown !== undefined) throw new AppError('folder_content', 'Las carpetas no admiten contenido Markdown.', 400);
    const id = options?.template?.id ?? randomUUID();
    let content: Content = { markdown: '', revision: '0', sections: [] };
    let state: Buffer | undefined;
    let blocks: ReturnType<typeof getDocumentBlocks> = [];
    const fingerprint = input.operationId && createHash('sha256').update(JSON.stringify([input.workspaceId, input.parentId ?? null, kind, input.title, input.markdown ?? '', input.navigationLabel?.text, input.navigationLabel?.color, ...(input.fileFormat ? [input.fileFormat] : [])])).digest('hex');
    async function create(tx: Tx) {
      await workspaceLock(tx, input.workspaceId);
      const role = await assertContainer(actor, input.workspaceId, input.parentId ?? null, tx);
      await authorize?.(tx);
      if (input.operationId) {
        const [prior] = await tx.select().from(operations).where(eq(operations.id, input.operationId));
        if (prior) {
          if (prior.userId !== actor.userId || prior.kind !== 'create-document' || prior.fingerprint !== fingerprint) conflict('El identificador de operación ya fue utilizado con otros datos.');
          const { member } = await documentAccess(actor, prior.documentId, 'editor', tx);
          const saved = JSON.parse(prior.result) as Content & DocumentInput & { id: string; metadataRevision: number; kind: 'page' | 'folder' };
          return { ...saved, role: member.role };
        }
      }
      if (input.parentId) {
        const [parent] = await tx.select().from(documents).where(and(eq(documents.id, input.parentId), eq(documents.workspaceId, input.workspaceId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)));
        if (!parent) throw new AppError('invalid_parent', 'La página superior no existe en este espacio.', 400);
      }
      const root = await containingSkill(tx, input.workspaceId, input.parentId ?? null);
      if (root && (input.title.includes('/') || !validSkillPath(input.title))) throw new AppError('skill_path', 'El nombre de archivo no es válido.');
      const format = kind === 'page' ? options?.skill?.format ?? input.fileFormat ?? (root || input.title === 'SKILL.md' ? input.title.includes('.') ? textFormat(input.title) : 'markdown' : null) : null;
      let projection: { canonical: string; inspection: ReturnType<typeof inspectSkill> } | undefined;
      if (kind === 'page') {
        const raw = input.markdown ?? '';
        const json = options?.template?.content ?? (format === 'binary'
          ? { type: 'doc', content: [{ type: 'skillBinary', attrs: { digest: fileHash(options?.skill?.bytes ?? options?.skill?.original ?? Buffer.alloc(0)) } }] }
          : format ? decodeSkillText(raw, format, input.title) : null);
        const ydoc = json ? createDocumentFromJson(json) : createYDocument(raw);
        try {
          content = readYDocument(ydoc); blocks = getDocumentBlocks(ydoc); state = Buffer.from(Y.encodeStateAsUpdate(ydoc));
          if (format) {
            const current = jsonDocument(ydoc);
            projection = { canonical: skillFileContent(current, format), inspection: inspectSkill(current, format === 'markdown') };
          }
        } finally { ydoc.destroy(); }
      }
      const [created] = await tx.insert(documents).values({ id, contentRevision: state ? content.revision : null, skillFormat: format, workspaceId: input.workspaceId, parentId: input.parentId ?? null, title: input.title, navigationLabel: input.navigationLabel, kind, mediaOrigins: options?.template?.mediaOrigins, publication: options?.privatePage ? 'private' : options?.template?.publication ?? (root ? 'private' : undefined), createdBy: actor.userId, searchText: content.markdown })
        .returning({ createdAt: documents.createdAt, updatedAt: documents.updatedAt });
      const result = { id, ...input, kind, ...content, metadataRevision: 0, role, skillFormat: format,
        createdAt: created.createdAt.toISOString(), updatedAt: created.updatedAt.toISOString() };
      if (root) await checkSkillLocation(tx, input.workspaceId, root);
      if (projection) await materializeSkill(tx, id, content.revision, SKILL_CODEC_VERSION, projection.canonical, projection.inspection,
        { original: options?.skill?.original, bytes: options?.skill?.bytes, binaryHash: format === 'binary' ? projection.canonical : undefined });
      if (state) await tx.insert(documentSnapshots).values({ id: randomUUID(), documentId: id, state, revision: content.revision, markdown: content.markdown, createdBy: actor.userId, reason: 'created' });
      if (state && blocks.some(block => block.markdown.trim())) {
        const editor = await resolveBlockEditorActor(tx, actor, input.workspaceId);
        if (!editor) throw new AppError('forbidden', 'La autorización del editor ya no es válida.', 403);
        await recordBlockEdits(tx, { documentId: id, actor: editor, before: [], after: blocks, sequence: 0 });
      }
      if (input.operationId && fingerprint) await remember(actor, id, input.operationId, 'create-document', fingerprint, result, tx);
      return result;
    }
    return options ? create(options.transaction) : getDb().transaction(create);
  },
  async documentSession(actor: Actor, id: string) {
    const { document, identity } = await documentAccess(actor, id);
    assertPage(document);
    const url = process.env.COLLABORATION_PUBLIC_URL;
    if (!url) throw new AppError('configuration', 'Falta COLLABORATION_PUBLIC_URL.', 503);
    await assertCollaborationCompatible();
    return { url, fileFormat: document.skillFormat, skillEntry: document.title === 'SKILL.md', token: await collaborationToken(identity, '5m'), user: { id: actor.userId, name: identity.name, color: userColor(actor.userId) } };
  },
  async application<T = unknown>(actor: Actor, id: string, raw: unknown) {
    const input = appRequest.parse(raw);
    const editing = requiresAppEditor(input.action);
    const { document, identity } = await documentAccess(actor, id, editing ? 'editor' : 'viewer');
    assertPage(document);
    if (actor.agentClientId && !allowsAgentApplicationAction(input.action)) throw new AppError('forbidden', 'Esta operación requiere una sesión de Amate.', 403);
    return callCollaboration<T>({ ...identity, applicationService: true }, 'applications', input);
  },
  async editDocument(actor: Actor, input: { id: string; expectedRevision: string; markdown: string; operationId: string }) {
    const { document, identity } = await documentAccess(actor, input.id, 'editor');
    assertPage(document);
    return callCollaboration<Content>(identity, 'edit', input);
  },
  async readDatabases(actor: Actor, id: string, input: ReadDatabaseInput) {
    const { document, identity } = await documentAccess(actor, id, 'reader');
    assertPage(document);
    if (input.blockId) {
      const { projectedDatabaseRead } = await import('./database-projection');
      return projectedDatabaseRead(actor, id, input);
    }
    return callCollaboration<ReturnType<typeof readDatabases>>(identity, 'read-database', input);
  },
  async createDatabase(actor: Actor, id: string, input: CreateDatabaseInput) {
    const { document, identity } = await documentAccess(actor, id, 'editor');
    assertPage(document);
    return callCollaboration<DatabaseReceipt>(identity, 'create-database', actor.captureChanges ? { ...input, captureBefore: true } : input);
  },
  async updateDatabase(actor: Actor, id: string, input: UpdateDatabaseInput) {
    const { document, identity } = await documentAccess(actor, id, 'editor');
    assertPage(document);
    return callCollaboration<DatabaseReceipt>(identity, 'update-database', actor.captureChanges ? { ...input, captureBefore: true } : input);
  },
  async editSection(actor: Actor, input: { id: string; sectionId: string; expectedHash: string; markdown: string; operationId: string }) {
    const { document, identity } = await documentAccess(actor, input.id, 'editor');
    assertPage(document);
    return callCollaboration<Content>({ ...identity, scribaApproval: actor.scribaApproval }, 'edit-section', actor.captureChanges ? { ...input, captureBefore: true } : input);
  },
  async updateDocument(actor: Actor, input: { id: string; title?: string; navigationLabel?: NavigationLabel | null; parentId?: string | null; expectedRevision: number; operationId: string }) {
    const { document } = await documentAccess(actor, input.id, 'editor');
    if (document.scribaMemoryOwner)
      throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
    let relocated = false;
    const updated = await getDb().transaction(async tx => {
      await workspaceLock(tx, document.workspaceId);
      const { inherited, document: current } = await documentAccess(actor, input.id, 'editor', tx);
      if (actor.scribaApproval && !await activeScribaApproval(tx, actor.scribaApproval, current.workspaceId, current.id, actor.userId, true)) throw new AppError('forbidden', 'La aprobación ya no está vigente.', 403);
      const [previous] = await tx.select().from(operations).where(eq(operations.id, input.operationId));
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      if (previous) {
        if (previous.userId !== actor.userId || previous.documentId !== input.id || previous.fingerprint !== fingerprint) conflict();
        return JSON.parse(previous.result);
      }
      if (current.revision !== input.expectedRevision) conflict();
      if (input.parentId !== undefined && input.parentId !== null) {
        const rows = await tx.select({ id: documents.id, parentId: documents.parentId }).from(documents)
          .where(and(eq(documents.workspaceId, document.workspaceId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)));
        let cursor: string | null = input.parentId;
        const visited = new Set<string>();
        while (cursor) {
          if (cursor === input.id || visited.has(cursor)) throw new AppError('cycle', 'Una página no puede moverse dentro de sí misma.', 400);
          visited.add(cursor); const parent = rows.find(d => d.id === cursor);
          if (!parent) throw new AppError('invalid_parent', 'La página superior no existe en este espacio.', 400);
          cursor = parent.parentId;
        }
      }
      const moved = input.parentId !== undefined && input.parentId !== current.parentId;
      // A move changes two containers: the one it leaves and the one it enters.
      if (moved) {
        assertRelocatable(inherited);
        await assertContainer(actor, document.workspaceId, input.parentId!, tx);
        if (current.publication === 'inherit') {
          const visibility = (await tx.execute<{ id: string; visible: boolean }>(sql`select document_id as id, visible from support_public_tree(${document.workspaceId}) where document_id in (${input.id}, ${input.parentId ?? ''})`)).rows;
          if (Boolean(visibility.find(v => v.id === input.id)?.visible) !== Boolean(visibility.find(v => v.id === input.parentId)?.visible)) await access(actor, document.workspaceId, 'admin', tx);
        }
      }
      const [result] = await tx.update(documents).set({ title: input.title, navigationLabel: input.navigationLabel, parentId: input.parentId, revision: current.revision + 1, updatedAt: new Date() }).where(eq(documents.id, input.id)).returning();
      const root = await containingSkill(tx, document.workspaceId, result.parentId);
      if (root && (result.title.includes('/') || !validSkillPath(result.title))) throw new AppError('skill_path', 'El nombre de archivo no es válido.');
      if (root) await checkSkillLocation(tx, document.workspaceId, root);
      // The parent of a shared subtree is not part of what was shared.
      const value = inherited ? result : { ...result, parentId: null };
      await remember(actor, input.id, input.operationId, 'metadata', fingerprint, value, tx);
      if (moved) relocated = (await tx.select({ id: documentShares.id }).from(documentShares).where(eq(documentShares.workspaceId, document.workspaceId)).limit(1)).length > 0;
      return value;
    });
    // Moving a subtree changes what it inherits. Open sessions re-check on every
    // message regardless; this only closes read connections sooner.
    if (relocated) await invalidatePermissions(document.workspaceId, actor.userId).catch(() => undefined);
    if (input.title !== undefined || input.parentId !== undefined) {
      const root = await containingSkill(getDb(),document.workspaceId,updated.parentId);
      if (root) {
        const nodes = await packageTree(getDb(),document.workspaceId,root);
        const target = nodes.find(n => n.id === input.id);
        if (target) {
          const { adoptFiles } = await import('./skills/adopt');
          await adoptFiles(actor,nodes.filter(n => n.id === target.id || n.path.startsWith(target.path+'/')),input.operationId,root);
        }
      }
    }
    return updated;
  },
  async moveDocument(actor: Actor, input: { id: string; parentId: string | null; expectedRevision: number; operationId: string }) { return service.updateDocument(actor, input); },
  async deleteDocument(actor: Actor, input: { id: string; expectedRevision: number; operationId: string; onlyUnchangedCreation?: boolean }) {
    // The access check precedes replay so a revoked user cannot recover old data.
    const [document] = await getDb().select().from(documents).where(eq(documents.id, input.id));
    if (!document) throw new AppError('not_found', 'No se encontró el documento.', 404);
    const granted = await nodeAccess(actor, document.workspaceId, input.id);
    if (!granted.role) throw new AppError('not_found', 'No se encontró el espacio.', 404);
    assertRole(granted.role, 'editor'); assertRelocatable(granted.inherited);
    const { previous, fingerprint } = await replay(actor, input.id, input.operationId, 'delete', input);
    if (previous) { await invalidatePermissions(document.workspaceId, actor.userId); return previous; }
    if (document.deletedAt) throw new AppError('not_found', 'No se encontró el documento.', 404);
    const result = await getDb().transaction(async tx => {
      await workspaceLock(tx, document.workspaceId);
      const member = await nodeAccess(actor, document.workspaceId, input.id, tx);
      if (!member.role) throw new AppError('not_found', 'No se encontró el espacio.', 404);
      assertRole(member.role, 'editor'); assertRelocatable(member.inherited);
      const [prior] = await tx.select().from(operations).where(eq(operations.id, input.operationId));
      if (prior) {
        if (prior.userId !== actor.userId || prior.documentId !== input.id || prior.kind !== 'delete' || prior.fingerprint !== fingerprint) conflict();
        return JSON.parse(prior.result);
      }
      const rows = await tx.select().from(documents).where(and(eq(documents.workspaceId, document.workspaceId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)));
      const current = rows.find(d => d.id === input.id);
      if (!current || current.revision !== input.expectedRevision) conflict();
      const ids = new Set([input.id]);
      let changed = true;
      while (changed) { changed = false; for (const row of rows) if (row.parentId && ids.has(row.parentId) && !ids.has(row.id)) { ids.add(row.id); changed = true; } }
      const pages = rows.filter(row => ids.has(row.id) && row.kind === 'page');
      if (pages.length) {
        const [person] = await tx.select({ name: user.name }).from(user).where(eq(user.id, actor.userId));
        for (const page of pages) await callCollaboration({ userId: actor.userId, name: person?.name ?? 'Usuario', documentId: page.id, workspaceId: document.workspaceId, role: member.role! }, 'snapshot', { reason: 'before-delete' });
      }
      if (input.onlyUnchangedCreation) {
        // Lock after the protective snapshot. A competing collab writer also locks this row
        // before persisting and must pass its authorization check against the live document.
        const [live] = await tx.select().from(documents).where(eq(documents.id, input.id)).for('update');
        const [created] = await tx.select({ markdown: documentSnapshots.markdown }).from(documentSnapshots)
          .where(and(eq(documentSnapshots.documentId, input.id), eq(documentSnapshots.reason, 'created'))).limit(1);
        const additions = await tx.execute(sql`select 1 where exists(select 1 from document_tasks where document_id=${input.id} and deleted_at is null)
          or exists(select 1 from document_comments where document_id=${input.id})
          or exists(select 1 from document_shares where document_id=${input.id})`);
        if (!live || live.createdBy !== actor.userId || live.deletedAt || live.revision !== input.expectedRevision || ids.size !== 1 || additions.rows.length ||
            (live.kind === 'page' && (!created || live.searchText !== created.markdown))) conflict('El elemento recibió otros cambios. Revisa su contenido antes de deshacer.');
      }
      await tx.update(documents).set({ deletedAt: new Date(), updatedAt: new Date(), revision: sql`${documents.revision} + 1`, deletionId: randomUUID() }).where(inArray(documents.id, [...ids]));
      const value = { success: true, deletedIds: [...ids] };
      await remember(actor, input.id, input.operationId, 'delete', fingerprint, value, tx);
      return value;
    });
    await invalidatePermissions(document.workspaceId, actor.userId); return result;
  },
  async listTrash(actor: Actor, workspaceId: string) {
    await access(actor, workspaceId, 'editor');
    const rows = await getDb().select().from(documents).where(and(eq(documents.workspaceId, workspaceId), isNull(documents.scribaMemoryOwner)));
    const byId = new Map(rows.map(row => [row.id, row]));
    const now = Date.now();
    return rows.filter(row => row.deletedAt && !row.purgedAt && row.deletedAt.getTime() + 30 * 86400000 > now).sort((a, b) => b.deletedAt!.getTime() - a.deletedAt!.getTime()).map(row => {
      const path: string[] = []; const seen = new Set([row.id]); let parentId = row.parentId;
      while (parentId && !seen.has(parentId)) { seen.add(parentId); const parent = byId.get(parentId); if (!parent) break; path.unshift(parent.title); parentId = parent.parentId; }
      return { id: row.id, workspaceId, title: row.title, kind: row.kind, revision: row.revision, deletedAt: row.deletedAt, expiresAt: new Date(row.deletedAt!.getTime() + 30 * 86400000), location: path.join(' / ') || 'Raíz del espacio' };
    });
  },
  async readTrash(actor: Actor, id: string) {
    const [row] = await getDb().select().from(documents).where(eq(documents.id, id));
    if (!row || row.scribaMemoryOwner) throw new AppError('not_found', 'No se encontró el elemento.', 404);
    await access(actor, row.workspaceId, 'editor');
    if (!row.deletedAt || row.purgedAt || row.deletedAt.getTime() + 30 * 86400000 <= Date.now()) throw new AppError('not_found', 'El elemento ya no está disponible en la papelera.', 404);
    const [snapshot] = await getDb().select({ markdown: documentSnapshots.markdown }).from(documentSnapshots).where(eq(documentSnapshots.documentId, id)).orderBy(desc(documentSnapshots.createdAt)).limit(1);
    return { title: row.title, kind: row.kind, skillFormat: row.skillFormat, markdown: snapshot?.markdown || '' };
  },
  async recoverDocument(actor: Actor, input: { id: string; expectedRevision: number; operationId: string }, permanentlyDelete = false) {
    const [document] = await getDb().select().from(documents).where(eq(documents.id, input.id));
    if (!document || document.scribaMemoryOwner) throw new AppError('not_found', 'No se encontró el elemento.', 404);
    await access(actor, document.workspaceId, 'editor');
    const kind = permanentlyDelete ? 'purge' : 'recover';
    const { previous, fingerprint } = await replay(actor, input.id, input.operationId, kind, input);
    if (previous) return previous;
    return getDb().transaction(async tx => {
      await workspaceLock(tx, document.workspaceId); await access(actor, document.workspaceId, 'editor', tx);
      const [prior] = await tx.select().from(operations).where(eq(operations.id, input.operationId));
      if (prior) {
        if (prior.userId !== actor.userId || prior.documentId !== input.id || prior.kind !== kind || prior.fingerprint !== fingerprint) conflict();
        return JSON.parse(prior.result);
      }
      const rows = await tx.select().from(documents).where(eq(documents.workspaceId, document.workspaceId));
      const current = rows.find(row => row.id === input.id)!;
      if (!current.deletedAt || current.purgedAt) throw new AppError('not_found', 'El elemento ya no está en la papelera.', 404);
      if (current.deletedAt.getTime() + 30 * 86400000 <= Date.now()) throw new AppError('trash_expired', 'El plazo de recuperación de 30 días terminó.', 410);
      if (current.revision !== input.expectedRevision) conflict();
      // A deletion batch excludes descendants removed separately beforehand.
      // Old soft deletions without a batch use their original exact timestamp.
      const sameBatch = (row: typeof current) => row.deletedAt && !row.purgedAt && (current.deletionId ? row.deletionId === current.deletionId : !row.deletionId && row.deletedAt.getTime() === current.deletedAt!.getTime());
      const ids = new Set([current.id]); let changed = true;
      while (changed) { changed = false; for (const row of rows) if (row.parentId && ids.has(row.parentId) && sameBatch(row) && !ids.has(row.id)) { ids.add(row.id); changed = true; } }
      let parentId = current.parentId;
      if (parentId && !rows.some(row => row.id === parentId && !row.deletedAt && !row.purgedAt)) parentId = null;
      const now = new Date();
      await tx.update(documents).set(permanentlyDelete
        ? { purgedAt: now, updatedAt: now, revision: sql`${documents.revision} + 1` }
        : { deletedAt: null, deletionId: null, updatedAt: now, revision: sql`${documents.revision} + 1` }).where(inArray(documents.id, [...ids]));
      // The purge trigger erases document content and queues its storage prefix in this transaction.
      if (!permanentlyDelete) await tx.update(documents).set({ parentId }).where(eq(documents.id, current.id));
      if (!permanentlyDelete && parentId) await checkSkillLocation(tx, document.workspaceId, parentId);
      const value = { success: true, ids: [...ids], movedToRoot: Boolean(current.parentId && !parentId) };
      await remember(actor, input.id, input.operationId, kind, fingerprint, value, tx);
      return value;
    });
  },
  async searchDocuments(actor: Actor, query: string, workspaceId?: string) {
    if (workspaceId) await workspaceScope(actor, workspaceId);
    const allowed = (await service.listWorkspaces(actor)).filter(w => !workspaceId || w.id === workspaceId);
    if (!allowed.length || !query.trim()) return [];
    // Members search the whole space; everyone else only what was shared with them.
    const whole: string[] = []; const reachable: string[] = [];
    for (const workspace of allowed) {
      if (workspace.access === 'member') whole.push(workspace.id);
      else reachable.push(...(await reachableNodes(actor, workspace.id)).roles.keys());
    }
    if (!whole.length && !reachable.length) return [];
    const visible = or(whole.length ? inArray(documents.workspaceId, whole) : undefined, reachable.length ? inArray(documents.id, reachable) : undefined);
    const rows = await getDb().select({ id: documents.id, workspaceId: documents.workspaceId, title: documents.title, kind: documents.kind, parentId: documents.parentId, revision: documents.revision, updatedAt: documents.updatedAt, markdown: documents.searchText, outline: knowledgeDocuments.outline }).from(documents).leftJoin(knowledgeDocuments, and(eq(knowledgeDocuments.documentId, documents.id), eq(knowledgeDocuments.sourceUpdatedAt, documents.updatedAt))).where(and(visible, isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt), sql`(to_tsvector('simple', ${documents.title} || ' ' || ${documents.searchText}) @@ plainto_tsquery('simple', ${query}) OR ${documents.title} ILIKE ${'%' + query.replace(/[\\%_]/g, '\\$&') + '%'})`)).orderBy(desc(documents.updatedAt)).limit(50);
    const shown = new Set(reachable);
    return rows.map(({ markdown, outline, ...row }) => ({ ...row, ...searchPassage(row.title, markdown, query, outline?.filter(entry => entry.sectionId !== 'preamble')), parentId: row.parentId && (whole.includes(row.workspaceId) || shown.has(row.parentId)) ? row.parentId : null }));
  },
  async listVersions(actor: Actor, id: string) {
    const { document } = await documentAccess(actor, id, 'reader');
    assertPage(document);
    return getDb().select({ id: documentSnapshots.id, revision: documentSnapshots.revision, createdAt: documentSnapshots.createdAt, createdBy: documentSnapshots.createdBy, reason: documentSnapshots.reason }).from(documentSnapshots).where(eq(documentSnapshots.documentId, id)).orderBy(desc(documentSnapshots.createdAt)).limit(100);
  },
  async listBlockEditors(actor: Actor, id: string): Promise<BlockEditorsResponse> {
    const { document } = await documentAccess(actor, id, 'reader');
    assertPage(document);
    const rows = await getDb().select({
      id: documentBlockEditors.id, blockId: documentBlockEditors.blockId, actorKey: documentBlockEditors.actorKey,
      actorKind: documentBlockEditors.actorKind, userId: documentBlockEditors.userId, clientId: documentBlockEditors.clientId,
      name: documentBlockEditors.name, image: documentBlockEditors.image, editedAt: documentBlockEditors.editedAt,
      ownerName: blockEditorOwnerName(document.workspaceId),
    }).from(documentBlockEditors).where(and(eq(documentBlockEditors.documentId, id), eq(documentBlockEditors.active, true)))
      .orderBy(desc(documentBlockEditors.sequence), desc(documentBlockEditors.editedAt), documentBlockEditors.id);
    const blocks = new Map<string, BlockEditorEntry[]>();
    for (const row of rows) {
      const editors = blocks.get(row.blockId) ?? [];
      editors.push({ actor: blockEditorActor(row), changeId: row.id, editedAt: row.editedAt.toISOString() });
      blocks.set(row.blockId, editors);
    }
    return { blocks: [...blocks].map(([blockId, editors]) => ({ blockId, editors })) };
  },
  async readBlockEdit(actor: Actor, id: string, changeId: string): Promise<BlockEditDetail> {
    const { document } = await documentAccess(actor, id, 'reader');
    assertPage(document);
    const [row] = await getDb().select({ ...getTableColumns(documentBlockEditors), ownerName: blockEditorOwnerName(document.workspaceId) }).from(documentBlockEditors)
      .where(and(eq(documentBlockEditors.documentId, id), eq(documentBlockEditors.id, changeId)));
    if (!row) throw new AppError('not_found', 'No se encontró el cambio.', 404);
    return { id: row.id, blockId: row.blockId, actor: blockEditorActor(row), editedAt: row.editedAt.toISOString(), beforeMarkdown: row.beforeMarkdown, afterMarkdown: row.afterMarkdown, changeKind: row.changeKind };
  },
  async readVersion(actor: Actor, id: string, versionId: string) {
    const { document } = await documentAccess(actor, id, 'reader');
    assertPage(document);
    const [version] = await getDb().select({ id: documentSnapshots.id, ...(document.skillFormat && { state: documentSnapshots.state }), markdown: documentSnapshots.markdown, createdAt: documentSnapshots.createdAt }).from(documentSnapshots).where(and(eq(documentSnapshots.id, versionId), eq(documentSnapshots.documentId, id)));
    if (!version) throw new AppError('not_found', 'No se encontró la versión.', 404);
    const { state, ...metadata } = version;
    if (!state) return metadata;
    const doc = new Y.Doc();
    try { Y.applyUpdate(doc,state); return { ...metadata, content:jsonDocument(doc) }; }
    finally { doc.destroy(); }
  },
  async restoreVersion(actor: Actor, id: string, versionId: string, expectedRevision: string, operationId?: string) {
    const { document, identity } = await documentAccess(actor, id, 'editor');
    assertPage(document);
    return callCollaboration<Content>(identity, 'restore', { snapshotId: versionId, expectedRevision, operationId:operationId ?? stableOperationId(['restore',actor.userId,actor.agentClientId,id,versionId,expectedRevision]) });
  },
};
