import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { documents, projectedFile, type FileFormat, applicationSources, applicationVersions, documentApplications, documentTasks, getDb, operations,
  user, workspaceMembers, workspaceTemplates, type Database, type NavigationLabel } from '@amate/db';
import { SKILL_CODEC_VERSION, applicationBlock, databaseBlock, decodeAppRef, decodeDatabase, getDocumentBlockIds, jsonDocument, readDocument, storedAppSource,
  type DatabaseTarget } from '@amate/editor';
import { access, documentAccess, service, workspaceLock, type Actor } from './service';
import { createTemplateTask, type TemplateTask } from './document-tasks';
import { loadStoredDocument } from './stored-document';
import { AppError, conflict } from './errors';
import { documentMedia } from './document-media';
import { appUrl } from './app-url';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Content = ReturnType<typeof jsonDocument>;
type Source = ReturnType<typeof storedAppSource.parse>;
type SavedApp = { source: Source } | { draft: Source }; // Previously saved templates store the latest source under "draft".
type SavedTask = Omit<TemplateTask, 'dueAt' | 'remindAt'> & { dueAt: string | null; remindAt: string | null };
type TemplateNode = {
  id: string; parentId: string | null; title: string; kind: 'page' | 'folder'; navigationLabel: NavigationLabel | null;
  skillFormat?: FileFormat | null; skillEnabled?: boolean | null; skillOrigin?: typeof documents.$inferSelect.skillOrigin;
  fileBytes?: string;
  private: boolean; mediaOrigins?: Record<string, string> | null; content?: Content; apps: Record<string, SavedApp>; tasks: SavedTask[];
};
type Snapshot = { savedAt: string; nodes: TemplateNode[] };
type Instance = { name: string; templateId: string; operationId: string; parentId: string | null; visibility: 'private' | 'public'; assigneeIds: string[] };
const missing = () => new AppError('not_found', 'No se encontró la plantilla o su página de origen.', 404);

export async function templateLibrary(actor: Actor, workspaceId: string) {
  await access(actor, workspaceId, 'editor');
  const [templates, members] = await Promise.all([
    getDb().select({ id: workspaceTemplates.id, name: workspaceTemplates.name }).from(workspaceTemplates)
      .where(eq(workspaceTemplates.workspaceId, workspaceId)).orderBy(asc(workspaceTemplates.name), asc(workspaceTemplates.id)),
    getDb().select({ id: user.id, name: user.name }).from(workspaceMembers).innerJoin(user, eq(user.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspaceId)).orderBy(asc(user.name), asc(user.id)),
  ]);
  return { templates, members };
}

async function capturePage(tx: Tx, node: TemplateNode) {
  const ydoc = await loadStoredDocument(tx, node.id);
  if (!ydoc) throw missing();
  try {
    node.content = jsonDocument(ydoc);
    if (node.skillFormat) {
      const file = await projectedFile(tx,node.id,readDocument(ydoc).revision,SKILL_CODEC_VERSION);
      if (!file) throw new AppError('projection_unavailable','No se pudo capturar el archivo.',503);
      node.fileBytes = file.bytes.toString('base64');
    }
    const ids = getDocumentBlockIds(ydoc);
    if (node.content.content?.some(block => block.type === 'heading' && !block.attrs?.sectionId)) {
      const sections = readDocument(ydoc).sections.filter(section => section.id !== 'preamble');
      node.content.content.filter(block => block.type === 'heading').forEach((block, index) => {
        block.attrs = { ...block.attrs, sectionId: sections[index].id };
      });
    }
    for (const [index, block] of (node.content.content ?? []).entries()) {
      block.attrs = { ...block.attrs, blockId: ids[index] ?? randomUUID() };
      if (block.type !== 'applicationBlock') continue;
      const ref = decodeAppRef(block.attrs.reference);
      if (!ref.applicationId) continue;
      const [current] = await tx.select({ source: applicationSources.source }).from(documentApplications)
        .leftJoin(applicationVersions, and(eq(applicationVersions.applicationId, documentApplications.id), eq(applicationVersions.id, ref.versionId ?? '')))
        .innerJoin(applicationSources, and(eq(applicationSources.id, ref.versionId ? applicationVersions.sourceId : documentApplications.draftId),
          eq(applicationSources.applicationId, documentApplications.id)))
        .where(and(eq(documentApplications.id, ref.applicationId), eq(documentApplications.documentId, node.id)));
      if (!current) { block.attrs.reference = JSON.stringify({ ...ref, applicationId: null, versionId: null }); continue; }
      node.apps[block.attrs.blockId] = { source: storedAppSource.parse(current.source) };
    }
    const rows = await tx.select().from(documentTasks).where(and(eq(documentTasks.documentId, node.id), isNull(documentTasks.deletedAt))).orderBy(asc(documentTasks.sequence));
    node.tasks = rows.map(({ id, title, blockId, detailDocumentId, tagIds, priority, priorityOption, dueAt, remindAt }) => ({
      id, title, blockId, detailDocumentId, tagIds, priority, priorityOption, dueAt: dueAt?.toISOString() ?? null, remindAt: remindAt?.toISOString() ?? null,
    }));
  } finally { ydoc.destroy(); }
}

function signature(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
async function previous(tx: Tx, actor: Actor, workspaceId: string, operationId: string, kind: string, fingerprint: string) {
  const [prior] = await tx.select().from(operations).where(eq(operations.id, operationId));
  if (!prior) return;
  if (prior.userId !== actor.userId || prior.kind !== kind || prior.fingerprint !== fingerprint) conflict('El identificador de operación ya fue utilizado con otros datos.');
  const { document } = await documentAccess(actor, prior.documentId, 'editor', tx);
  if (document.workspaceId !== workspaceId) throw missing();
  return JSON.parse(prior.result) as { id: string };
}

type TemplateInput = { sourceId: string; name: string; operationId: string };

export async function saveTemplate(actor: Actor, workspaceId: string, input: TemplateInput) {
  // A concurrent replay can take its read snapshot before the first writer releases the workspace lock.
  // Reopen the transaction so the completed receipt and its authorization are read together.
  for (let attempt = 0; ; attempt++) {
    try { return await captureTemplate(actor, workspaceId, input); }
    catch (error) {
      const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
      const retry = cause?.code === '40001' || (cause?.code === '23505' && cause.constraint === 'operations_pkey');
      if (!retry || attempt >= 2) throw error;
    }
  }
}

async function captureTemplate(actor: Actor, workspaceId: string, input: TemplateInput) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    await access(actor, workspaceId, 'editor', tx);
    const fingerprint = signature([workspaceId, input.sourceId, input.name]);
    const replay = await previous(tx, actor, workspaceId, input.operationId, 'save-template', fingerprint);
    if (replay) return replay;
    const rows = (await tx.execute<Pick<TemplateNode, 'id' | 'title' | 'kind' | 'parentId' | 'navigationLabel' | 'private' | 'mediaOrigins'>>(sql`
      with recursive branch as (
        select d.id, 0 as depth from documents d where id = ${input.sourceId} and workspace_id = ${workspaceId}
          and deleted_at is null and purged_at is null and scriba_memory_owner is null
        union all select d.id, b.depth + 1 from documents d join branch b on b.id = d.parent_id
          where d.workspace_id = ${workspaceId} and d.deleted_at is null and d.purged_at is null and d.scriba_memory_owner is null
      ) select d.id, d.title, d.kind, d.parent_id as "parentId", d.navigation_label as "navigationLabel", d.skill_format as "skillFormat", d.skill_enabled as "skillEnabled", d.skill_origin as "skillOrigin", d.media_origins as "mediaOrigins", (d.publication = 'private' or exists (
        select 1 from community_releases r where r.document_id=d.id and r.hidden
      )) as private
        from branch b join documents d on d.id = b.id order by b.depth, d.created_at, d.id for share of d`)).rows;
    if (!rows.length) throw missing();
    const nodes: TemplateNode[] = [];
    for (const row of rows) {
      const node: TemplateNode = { ...row, apps: {}, tasks: [] };
      if (node.kind === 'page') await capturePage(tx, node);
      nodes.push(node);
    }
    const result = { id: randomUUID() };
    await tx.insert(workspaceTemplates).values({ ...result, workspaceId, name: input.name, snapshot: { savedAt: new Date().toISOString(), nodes } satisfies Snapshot });
    await tx.insert(operations).values({ id: input.operationId, userId: actor.userId, documentId: input.sourceId, kind: 'save-template', fingerprint, result: JSON.stringify(result) });
    return result;
  }, { isolationLevel: 'repeatable read' });
}

type CopyIds = ReturnType<typeof allocateIds>;
function allocateIds(nodes: TemplateNode[]) {
  const pages = new Map<string, string>(), blocks = new Map<string, string>(), tasks = new Map<string, string>();
  for (const node of nodes) {
    pages.set(node.id, randomUUID());
    for (const block of node.content?.content ?? []) blocks.set(node.id + '/' + block.attrs?.blockId, randomUUID());
    for (const task of node.tasks) tasks.set(task.id, randomUUID());
  }
  return { pages, blocks, tasks };
}

function remapDatabaseTarget(target: DatabaseTarget | undefined, ids: CopyIds) {
  if (!target) return;
  const page = ids.pages.get(target.documentId), block = ids.blocks.get(target.documentId + '/' + target.blockId);
  if (page && block) { target.documentId = page; target.blockId = block; }
}

function remapLinks(node: Content, ids: CopyIds) {
  for (const mark of node.marks ?? []) {
    if (mark.type !== 'link' || typeof mark.attrs?.href !== 'string') continue;
    const link = URL.parse(mark.attrs.href, appUrl);
    if (!link || link.origin !== new URL(appUrl).origin || link.pathname !== '/app') continue;
    const original = link.searchParams.get('document') ?? '';
    const target = ids.pages.get(original);
    if (target) {
      link.searchParams.set('document', target);
      const db = ids.blocks.get(original + '/' + link.searchParams.get('db'));
      if (db) link.searchParams.set('db', db);
      const task = ids.tasks.get(link.searchParams.get('task') ?? '');
      if (task) link.searchParams.set('task', task);
      mark.attrs.href = link.pathname + link.search + link.hash;
    }
  }
  for (const child of node.content ?? []) remapLinks(child, ids);
}

function copyMedia(block: Content, source: TemplateNode, destination: string, origins: Record<string, string>) {
  for (const { node, documentId, file, voice } of documentMedia(block)) {
    if (documentId !== source.id) continue;
    origins[file] = source.mediaOrigins?.[file] ?? source.id;
    if (voice) node.attrs!.voice = JSON.stringify({ ...voice, source: { ...voice.source, documentId: destination } });
    else node.attrs!.src = '/api/documents/' + destination + '/images/' + file;
  }
}

async function insertApp(tx: Tx, actor: Actor, page: string, blockId: string, source: Source, applicationId: string, versionId: string) {
  const sourceId = randomUUID();
  await tx.insert(documentApplications).values({ id: applicationId, documentId: page, blockId, draftId: sourceId });
  await tx.insert(applicationSources).values({ id: sourceId, applicationId, source,
    hash: signature([applicationId, source.engine, source.manifest]), createdBy: actor.userId });
  await tx.insert(applicationVersions).values({ id: versionId, applicationId, number: 1, sourceId, publishedBy: actor.userId });
}

export async function instantiateTemplate(actor: Actor, workspaceId: string, input: Instance) {
  if (input.visibility === 'public') throw new AppError('review', 'Revisa la copia en Compartir → Publicar antes de publicarla.', 400);
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    await access(actor, workspaceId, 'editor', tx);
    const fingerprint = signature([workspaceId, input.templateId, input.name, input.parentId, input.visibility, [...input.assigneeIds].sort()]);
    const replay = await previous(tx, actor, workspaceId, input.operationId, 'use-template', fingerprint);
    if (replay) return { ...replay, workspaceId };
    const [template] = await tx.select().from(workspaceTemplates).where(and(eq(workspaceTemplates.id, input.templateId), eq(workspaceTemplates.workspaceId, workspaceId)));
    if (!template) throw missing();
    const members = await tx.select({ id: workspaceMembers.userId }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    const allowed = new Set(members.map(member => member.id));
    if (input.assigneeIds.some(member => !allowed.has(member))) throw new AppError('invalid_assignee', 'Selecciona miembros de este espacio.', 400);
    const snapshot = template.snapshot as Snapshot;
    const ids = allocateIds(snapshot.nodes);
    const shift = Date.now() - Date.parse(snapshot.savedAt);
    const date = (source: string | null) => source ? new Date(Date.parse(source) + shift) : null;
    const root = snapshot.nodes[0];
    for (const node of snapshot.nodes) {
      const id = ids.pages.get(node.id)!;
      const mediaOrigins: Record<string, string> = {};
      const apps: { id: string; blockId: string; source: Source; versionId: string }[] = [];
      for (const block of node.content?.content ?? []) {
        const oldBlock = block.attrs!.blockId;
        const blockId = ids.blocks.get(node.id + '/' + oldBlock)!;
        block.attrs = { ...block.attrs, blockId };
        if (block.type === 'databaseBlock') {
          const db = decodeDatabase(block.attrs.spec);
          remapDatabaseTarget(db.link, ids);
          for (const property of db.properties) remapDatabaseTarget(property.relation, ids);
          for (const row of [...db.rows, ...(db.templates ?? [])]) {
            for (const property of db.properties) {
              const value = row.values[property.id];
              if (property.type === 'task' && typeof value === 'string' && ids.tasks.has(value)) row.values[property.id] = ids.tasks.get(value)!;
            }
          }
          block.attrs = databaseBlock(db, blockId).attrs;
        }
        if (block.type === 'applicationBlock' && node.apps[oldBlock]) {
          const saved = node.apps[oldBlock];
          const source = storedAppSource.parse('source' in saved ? saved.source : saved.draft);
          const ref = { ...decodeAppRef(block.attrs.reference), applicationId: randomUUID(), versionId: randomUUID(), title: source.manifest.title };
          block.attrs = { ...applicationBlock(ref).attrs, blockId };
          apps.push({ id: ref.applicationId, blockId, source, versionId: ref.versionId });
        }
        remapLinks(block, ids);
        copyMedia(block, node, id, mediaOrigins);
      }
      await service.createDocument(actor, { workspaceId, title: node === root ? input.name : node.title, kind: node.kind,
        navigationLabel: node.navigationLabel, parentId: node === root ? input.parentId : ids.pages.get(node.parentId!)! }, undefined,
      { transaction: tx, skill: node.skillFormat && node.fileBytes !== undefined ? { format:node.skillFormat, original:Buffer.from(node.fileBytes,'base64') } : undefined, template: { id, content: node.content, mediaOrigins: Object.keys(mediaOrigins).length ? mediaOrigins : undefined, publication: node === root ? input.visibility : node.private ? 'private' : 'inherit' } });
      if (node.skillEnabled != null) await tx.update(documents).set({ skillEnabled:node.skillEnabled,skillOrigin:node.skillOrigin }).where(eq(documents.id,id));
      for (const app of apps) await insertApp(tx, actor, id, app.blockId, app.source, app.id, app.versionId);
    }
    const assignees = [...new Set(input.assigneeIds)].map(id => 'user:' + id);
    for (const node of snapshot.nodes) {
      for (const task of node.tasks) {
        await createTemplateTask(tx, actor, { workspaceId, id: ids.pages.get(node.id)! }, { ...task, id: ids.tasks.get(task.id)!,
          blockId: task.blockId ? ids.blocks.get(node.id + '/' + task.blockId) ?? null : null,
          detailDocumentId: task.detailDocumentId ? ids.pages.get(task.detailDocumentId) ?? null : null,
          dueAt: date(task.dueAt), remindAt: date(task.remindAt) }, assignees);
      }
    }
    const result = { id: ids.pages.get(root.id)!, workspaceId };
    await tx.insert(operations).values({ id: input.operationId, userId: actor.userId, documentId: result.id, kind: 'use-template', fingerprint, result: JSON.stringify(result) });
    return result;
  });
}
