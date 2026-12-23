import { eq, inArray, sql } from 'drizzle-orm';
import { type z } from 'zod';
import {
  containingSkill,
  documents,
  fileHash,
  getDb,
  operations,
  packageTree,
  resolveBlockEditorActor,
  textFormat,
  workspaceLock,
  type SkillTx,
} from '@amate/db';
import { decodeSkillText, inspectSkill, type DocumentView } from '@amate/editor';
import { AppError, conflict } from '../errors';
import { callCollaboration } from '../collaboration';
import { assertContainer, documentAccess, service, type Actor } from '../service';
import { appUrl } from '../app-url';
import { pagePath } from '../workspace-links';
import { consistent, current, packageView } from './catalog';
import { describeFile, fileBytes, importSources } from './importer';
import { skillInputs, type SkillImport } from './input';

type Receipt = {
  skillId: string;
  workspaceId: string;
  documentId?: string;
  folderUrl: string;
  url: string;
  fileCount?: number;
  revision?: string;
  created?: { id: string; path: string }[];
};
function receipt(workspaceId: string, skillId: string, documentId?: string): Receipt {
  return {
    skillId,
    workspaceId,
    documentId,
    folderUrl: new URL(pagePath(workspaceId, skillId), appUrl).href,
    url: new URL(pagePath(workspaceId, documentId ?? skillId), appUrl).href,
  };
}
function fingerprint(actor: Actor, input: unknown) {
  return fileHash(JSON.stringify([actor.agentClientId ?? null, input]));
}
async function replay(tx: SkillTx, actor: Actor, operationId: string, kind: string, signature: string) {
  const [row] = await tx.select().from(operations).where(eq(operations.id, operationId));
  if (!row) return;
  if (row.userId !== actor.userId || row.kind !== kind || row.fingerprint !== signature) conflict();
  const result = JSON.parse(row.result) as Receipt;
  await documentAccess(actor, result.skillId, 'editor', tx);
  if (result.documentId) await documentAccess(actor, result.documentId, 'editor', tx);
  if (result.created) {
    const tree = await packageTree(tx, result.workspaceId, result.skillId);
    const visible = new Map(tree.map((n) => [n.id, n.path]));
    result.created = result.created
      .filter((f) => visible.has(f.id))
      .map((f) => ({ id: f.id, path: visible.get(f.id)! }));
  }
  return result;
}
async function remember(
  tx: SkillTx,
  actor: Actor,
  operationId: string,
  kind: string,
  signature: string,
  result: Receipt,
) {
  await tx
    .insert(operations)
    .values({
      id: operationId,
      documentId: result.skillId,
      userId: actor.userId,
      kind,
      fingerprint: signature,
      result: JSON.stringify(result),
    });
  return result;
}
async function writer(tx: SkillTx, actor: Actor, workspaceId: string) {
  if (!(await resolveBlockEditorActor(tx, actor, workspaceId)))
    throw new AppError('forbidden', 'La autorización del editor ya no es válida.', 403);
}
export async function importSkill(actor: Actor, input: SkillImport) {
  const signature = fingerprint(actor, input);
  await assertContainer(actor, input.workspaceId, input.parentId);
  const prior = await consistent((tx) => replay(tx, actor, input.operationId, 'import-skill', signature));
  if (prior) return prior;
  const sources = await importSources(input);
  if (!sources.entries) {
    const start = input.candidateOffset ?? 0;
    const candidates: string[] = [];
    let size = 0;
    for (const candidate of sources.candidates!.slice(start)) {
      size += JSON.stringify(candidate).length + 1;
      if (size > 12000) break;
      candidates.push(candidate);
    }
    const end = start + candidates.length;
    return { candidates, nextCandidateOffset: end < sources.candidates!.length ? end : null };
  }
  const { entries, origin } = sources;
  const entry = entries.find((f) => f.path === 'SKILL.md')!;
  const { metadata } = inspectSkill(decodeSkillText(entry.markdown!, 'markdown'), true);
  return getDb().transaction(async (tx) => {
    const ws = input.workspaceId;
    await workspaceLock(tx, ws);
    await writer(tx, actor, ws);
    await assertContainer(actor, ws, input.parentId, tx);
    const saved = await replay(tx, actor, input.operationId, 'import-skill', signature);
    if (saved) return saved;
    if (input.parentId) {
      const { document: parent } = await documentAccess(actor, input.parentId, 'editor', tx);
      if (parent.kind !== 'folder') throw new AppError('invalid_parent', 'Elige una carpeta como destino.');
      if (input.expectedParentRevision !== undefined && parent.revision !== input.expectedParentRevision) conflict();
    }
    if (await containingSkill(tx, ws, input.parentId))
      throw new AppError('nested_skill', 'Elige una carpeta fuera de otra habilidad.');
    const create = (parentId: string | null, title: string, kind: 'folder' | 'page', file?: typeof entry) =>
      service.createDocument(actor, { workspaceId: ws, parentId, title, kind, markdown: file?.markdown }, undefined, {
        transaction: tx,
        privatePage: true,
        skill: file && { format: file.format, original: file.bytes },
      });
    const folder = await create(
      input.parentId,
      metadata.name && /^[a-z0-9-]{1,64}$/.test(metadata.name) ? metadata.name : 'Agent Skill',
      'folder',
    );
    const parents = new Map([['', folder.id]]);
    const created = [];
    for (const file of entries) {
      const parts = file.path.split('/'),
        title = parts.pop()!;
      let parent = '',
        parentId = folder.id;
      for (const segment of parts) {
        parent = parent ? parent + '/' + segment : segment;
        if (!parents.has(parent)) parents.set(parent, (await create(parentId, segment, 'folder')).id);
        parentId = parents.get(parent)!;
      }
      created.push({ id: (await create(parentId, title, 'page', file)).id, path: file.path });
    }
    await tx
      .update(documents)
      .set({ skillEnabled: input.enabled, skillOrigin: origin })
      .where(eq(documents.id, folder.id));
    let receiptSize = 0;
    const visible = created.filter((f) => {
      receiptSize += JSON.stringify(f).length + 1;
      return receiptSize <= 15000;
    });
    const result = {
      ...receipt(ws, folder.id, created.find((f) => f.path === 'SKILL.md')!.id),
      fileCount: created.length,
      created: visible,
      complete: visible.length === created.length,
    };
    return remember(tx, actor, input.operationId, 'import-skill', signature, result);
  });
}

type Register = z.infer<typeof skillInputs.register_skill>;
export async function registerSkill(actor: Actor, input: Register) {
  const { document: folder } = await documentAccess(actor, input.folderId, 'editor');
  const payload = skillInputs.register_skill.parse(input);
  const signature = fingerprint(actor, payload),
    ws = folder.workspaceId;
  const prior = await consistent((tx) => replay(tx, actor, input.operationId, 'register-skill', signature));
  if (prior) return receipt(prior.workspaceId, prior.skillId, prior.documentId);
  if (folder.kind !== 'folder' || folder.scribaMemoryOwner || folder.revision !== input.expectedRevision) conflict();
  const entry = (await packageTree(getDb(), ws, folder.id)).find((n) => n.path === 'SKILL.md' && n.kind === 'page');
  if (!entry) throw new AppError('invalid_tree', 'La carpeta necesita SKILL.md.');
  const { identity } = await documentAccess(actor, entry.id, 'editor');
  const saved = await callCollaboration<Pick<Receipt, 'workspaceId' | 'skillId' | 'documentId'>>(
    identity,
    'register-skill',
    payload,
  );
  return receipt(saved.workspaceId, saved.skillId, saved.documentId);
}

type Update = z.infer<typeof skillInputs.update_skill_file>;
type Enable = z.infer<typeof skillInputs.set_skill_enabled>;
async function lockPackage(tx: SkillTx, actor: Actor, id: string) {
  const { document } = await documentAccess(actor, id, 'editor', tx);
  await workspaceLock(tx, document.workspaceId);
  await writer(tx, actor, document.workspaceId);
  const tree = await packageTree(tx, document.workspaceId, id);
  if (!tree.length) conflict();
  await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      inArray(
        documents.id,
        tree.map((f) => f.id),
      ),
    )
    .orderBy(documents.id)
    .for('update');
}
export async function setSkillEnabled(actor: Actor, input: Enable) {
  const signature = fingerprint(actor, input);
  return getDb().transaction(async (tx) => {
    await lockPackage(tx, actor, input.skillId);
    const saved = await replay(tx, actor, input.operationId, 'enable-skill', signature);
    if (saved) return saved;
    const { summary } = await packageView(tx, actor, input.skillId, input.expectedPackageRevision, 'editor');
    await tx
      .update(documents)
      .set({ skillEnabled: input.enabled, revision: sql`${documents.revision}+1` })
      .where(eq(documents.id, input.skillId));
    return remember(
      tx,
      actor,
      input.operationId,
      'enable-skill',
      signature,
      receipt(summary.workspaceId, input.skillId, summary.documentId),
    );
  });
}

export async function updateSkillFile(actor: Actor, input: Update) {
  const bytes = fileBytes(input.file);
  const info = describeFile(input.file.path, bytes);
  if (input.expectedRevision === null) {
    const signature = fingerprint(actor, input);
    return getDb().transaction(async (tx) => {
      await lockPackage(tx, actor, input.skillId);
      const saved = await replay(tx, actor, input.operationId, 'add-skill-file', signature);
      if (saved) return saved;
      const pack = await packageView(tx, actor, input.skillId, input.expectedPackageRevision, 'editor');
      const parts = input.file.path.split('/'),
        title = parts.pop()!;
      const parent = pack.tree.find((n) => n.path === parts.join('/') && n.kind === 'folder');
      if (!parent) throw new AppError('missing_parent', 'Crea primero la carpeta de destino.');
      const file = await service.createDocument(
        actor,
        { workspaceId: pack.summary.workspaceId, parentId: parent.id, title, markdown: info.markdown },
        undefined,
        {
          transaction: tx,
          privatePage: true,
          skill: { format: info.format, bytes: info.format === 'binary' ? bytes : undefined },
        },
      );
      return remember(tx, actor, input.operationId, 'add-skill-file', signature, {
        ...receipt(pack.summary.workspaceId, input.skillId, file.id),
        revision: file.revision,
      });
    });
  }
  const pack = await current(actor, (tx) => packageView(tx, actor, input.skillId, undefined, 'editor'));
  const file = pack.files.find((f) => f.path === input.file.path);
  if (!file) conflict();
  const { identity } = await documentAccess(actor, file.id, 'editor');
  const format = file.format ?? textFormat(file.path);
  if ((format === 'binary') !== (info.format === 'binary'))
    throw new AppError('file_format', 'El formato no corresponde al archivo.');
  const updated = await callCollaboration<DocumentView>(identity, format === 'binary' ? 'replace-binary' : 'edit', {
    operationId: input.operationId,
    expectedRevision: input.expectedRevision,
    skillGuard: { folderId: input.skillId, path: file.path, packageRevision: input.expectedPackageRevision },
    ...(format === 'binary' ? { base64: bytes.toString('base64') } : { markdown: info.markdown }),
  });
  return { ...receipt(pack.summary.workspaceId, input.skillId, file.id), revision: updated.revision };
}
