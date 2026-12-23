import { relativeTarget } from './project-path';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import {
  getDb,
  documents,
  fileHash,
  packageRevision,
  packageTree,
  projectedFile,
  skillProjections,
  validPackageTree,
  type PackageNode,
  type SkillIssue,
  type SkillTx,
} from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { SKILL_CODEC_VERSION } from '@amate/editor';
import { zipSync, type Zippable } from 'fflate';
import { AppError, conflict } from '../errors';
import { documentAccess, reachableNodes, type Actor } from '../service';
import { callCollaboration } from '../collaboration';
import { appUrl } from '../app-url';
import { pagePath } from '../workspace-links';
import { maxArchive } from './input';

const documentPath = (workspace: string, id: string) => new URL(pagePath(workspace, id), appUrl).href;
export const consistent = <T>(work: (tx: SkillTx) => Promise<T>) =>
  getDb().transaction(work, { isolationLevel: 'repeatable read', accessMode: 'read only' });
export class ProjectionUnavailable extends AppError {
  constructor(readonly documentIds: string[]) {
    super('projection_unavailable', 'La representación de esta revisión aún no está disponible.', 503);
  }
}
/** Ask the document owner to rebuild outdated projections. It re-checks access and works under the document mutex. */
async function rebuild(actor: Actor, ids: string[]) {
  for (let start = 0; start < ids.length; start += 8)
    await Promise.all(
      ids.slice(start, start + 8).map(async (id) => {
        const { identity } = await documentAccess(actor, id, 'reader');
        await callCollaboration(identity, 'read');
      }),
    );
}
/** A consistent read that repairs missing projections once. It never falls back to another revision. */
export async function current<T>(actor: Actor, work: (tx: SkillTx) => Promise<T>) {
  try {
    return await consistent(work);
  } catch (error) {
    if (!(error instanceof ProjectionUnavailable)) throw error;
    await rebuild(actor, error.documentIds).catch(() => {
      throw error;
    });
    return consistent(work);
  }
}
const missing = () => new AppError('not_found', 'No se encontró la habilidad o el recurso.', 404);
type Summary = Pick<typeof skillProjections.$inferSelect, 'hash' | 'metadata' | 'diagnostics' | 'links'>;
export type ManifestFile = PackageNode & Summary;

export async function packageView(
  tx: SkillTx,
  actor: Actor,
  id: string,
  expected?: string,
  role: 'reader' | 'editor' | 'viewer' = 'reader',
) {
  const { document } = await documentAccess(actor, id, role, tx);
  if (document.skillEnabled === null) throw missing();
  const tree = await packageTree(tx, document.workspaceId, id);
  if (!tree.length || !validPackageTree(tree))
    throw new AppError('invalid_tree', 'Revisa los nombres, las colisiones y el tamaño de la carpeta.');
  const revision = packageRevision(tree);
  if (expected && revision !== expected) conflict('El paquete cambió. Vuelve a leer la habilidad.');
  const pages = tree.filter((n) => n.kind === 'page');
  const rows = pages.length
    ? await tx
        .select({
          id: skillProjections.documentId,
          revision: skillProjections.sourceRevision,
          codec: skillProjections.codecVersion,
          hash: skillProjections.hash,
          metadata: skillProjections.metadata,
          diagnostics: skillProjections.diagnostics,
          links: skillProjections.links,
        })
        .from(skillProjections)
        .where(
          inArray(
            skillProjections.documentId,
            pages.map((n) => n.id),
          ),
        )
    : [];
  const projections = new Map(rows.map((row) => [row.id, row]));
  const files: ManifestFile[] = [];
  const outdated: string[] = [];
  for (const page of pages) {
    const row = projections.get(page.id);
    if (!page.format || !row || row.revision !== page.contentRevision || row.codec !== SKILL_CODEC_VERSION) {
      outdated.push(page.id);
      continue;
    }
    files.push({ ...page, hash: row.hash, metadata: row.metadata, diagnostics: row.diagnostics, links: row.links });
  }
  if (outdated.length) throw new ProjectionUnavailable(outdated);
  const entry = files.find((f) => f.path === 'SKILL.md');
  const diagnostics: (SkillIssue & { path: string })[] = [];
  if (!entry) diagnostics.push({ path: 'SKILL.md', part: 'file', severity: 'error', message: 'SKILL.md' });
  const paths = new Set(tree.map((n) => n.path));
  for (const file of files) {
    for (const issue of file.diagnostics)
      if (file === entry || issue.part !== 'frontmatter') diagnostics.push({ path: file.path, ...issue });
    for (const href of file.links) {
      const target = relativeTarget(file.path, href);
      if (!target || !paths.has(target))
        diagnostics.push({
          path: file.path,
          part: 'link',
          severity: file.path.startsWith('assets/templates/') || /[{}]/.test(href) ? 'info' : 'error',
          message: href,
        });
    }
  }
  const metadata = entry?.metadata ?? {};
  return {
    tree,
    files,
    entry,
    diagnostics,
    summary: {
      skillId: id,
      documentId: entry?.id,
      folderTitle: document.title,
      url: documentPath(document.workspaceId, entry?.id ?? id),
      folderUrl: documentPath(document.workspaceId, id),
      enabled: document.skillEnabled,
      valid: !diagnostics.some((d) => d.severity === 'error'),
      ...metadata,
      origin: document.skillOrigin,
      packageRevision: revision,
      revision: entry?.contentRevision,
      workspaceId: document.workspaceId,
    },
  };
}

async function currentBytes(tx: SkillTx, file: ManifestFile) {
  const stored = await projectedFile(tx, file.id, file.contentRevision!, SKILL_CODEC_VERSION);
  if (!stored || stored.hash !== file.hash) throw new ProjectionUnavailable([file.id]);
  return stored.bytes;
}

function page<T>(items: T[], offset: number, budget: number) {
  const values: T[] = [];
  let size = 2;
  for (const item of items.slice(offset)) {
    size += JSON.stringify(item).length + 1;
    if (size > budget) break;
    values.push(item);
  }
  const end = offset + values.length;
  return { values, next: end < items.length ? end : null };
}
function chunk(bytes: Buffer, binary: boolean, offset: number) {
  const length = binary ? bytes.length : undefined;
  const text = binary ? '' : bytes.toString('utf8');
  const total = length ?? text.length;
  if (offset > total) throw new AppError('invalid_offset', 'La posición excede el tamaño del archivo.');
  if (!binary && offset > 0 && offset < total && /[\uDC00-\uDFFF]/.test(text[offset]!))
    throw new AppError('invalid_offset', 'La posición divide un carácter Unicode.');
  let end = Math.min(total, offset + (binary ? 6300 : 8400));
  if (!binary) {
    while (JSON.stringify(text.slice(offset, end)).length > 8500) end = offset + Math.floor((end - offset) / 2);
    if (end < total && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  }
  return {
    content: binary ? bytes.subarray(offset, end).toString('base64') : text.slice(offset, end),
    encoding: binary ? 'base64' : 'utf8',
    offset,
    total,
    nextOffset: end < total ? end : null,
  };
}
type ReadInput = {
  skillId: string;
  offset: number;
  expectedPackageRevision?: string;
  manifestOffset?: number;
  forUse?: boolean;
};
function checkCursor(input: ReadInput) {
  if ((input.offset || input.manifestOffset) && !input.expectedPackageRevision)
    throw new AppError('revision_required', 'Continúa con la revisión del paquete que acabas de leer.', 409);
}

export async function listSkills(
  actor: Actor,
  input: { workspaceId: string; includeInactive: boolean; offset: number },
) {
  const outdated = new Set<string>();
  const list = () => consistent(async (tx) => {
    const { roles } = await reachableNodes(actor, input.workspaceId, tx);
    const roots = await tx
      .select({ id: documents.id, enabled: documents.skillEnabled })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, input.workspaceId),
          isNotNull(documents.skillEnabled),
          isNull(documents.deletedAt),
        ),
      )
      .orderBy(documents.id);
    const visible = roots.filter((root) => hasRole(roles.get(root.id), 'reader'));
    type Brief = {
      skillId: string;
      name?: string;
      description?: string;
      enabled: boolean;
      valid: boolean;
      revision?: string | null;
      packageRevision?: string;
      status?: string;
    };
    const skills: Brief[] = [];
    let cursor = input.offset,
      size = 0;
    for (; cursor < visible.length; cursor++) {
      const id = visible[cursor]!.id;
      let brief: Brief;
      try {
        const { summary } = await packageView(tx, actor, id);
        brief = {
          skillId: id,
          name: summary.name,
          description: summary.description,
          enabled: summary.enabled,
          valid: summary.valid,
          revision: summary.revision,
          packageRevision: summary.packageRevision,
        };
      } catch (error) {
        if (!(error instanceof AppError) || !['projection_unavailable', 'invalid_tree'].includes(error.code))
          throw error;
        if (error instanceof ProjectionUnavailable) error.documentIds.forEach((document) => outdated.add(document));
        brief = { skillId: id, enabled: visible[cursor]!.enabled!, valid: false, status: error.code };
      }
      if (!input.includeInactive && !(brief.enabled && brief.valid)) continue;
      size += JSON.stringify(brief).length;
      if (skills.length && (size > 18000 || skills.length === 20)) break;
      skills.push(brief);
    }
    return { skills, nextOffset: cursor < visible.length ? cursor : null };
  });
  const first = await list();
  if (!outdated.size) return first;
  // A skill stays discoverable after a codec change. Its status is explicit if it cannot be rebuilt.
  return rebuild(actor, [...outdated]).then(list, () => first);
}

export async function readSkill(actor: Actor, input: ReadInput, path?: string) {
  checkCursor(input);
  return current(actor, async (tx) => {
    const pack = await packageView(tx, actor, input.skillId, input.expectedPackageRevision);
    if (input.forUse && !(pack.summary.enabled && pack.summary.valid))
      throw new AppError('skill_ineligible', 'La habilidad está deshabilitada o tiene errores.', 409);
    const file = path === undefined ? pack.entry : pack.files.find((f) => f.path === path);
    if (!file) throw missing();
    const data = chunk(await currentBytes(tx, file), file.format === 'binary', input.offset);
    const manifest = page(
      path === undefined
        ? pack.files.map((f) => ({
            path: f.path,
            documentId: f.id,
            format: f.format ?? 'markdown',
            revision: f.contentRevision,
            hash: f.hash,
          }))
        : [],
      input.manifestOffset ?? 0,
      4800,
    );
    return {
      packageRevision: pack.summary.packageRevision,
      enabled: pack.summary.enabled,
      valid: pack.summary.valid,
      skillId: input.skillId,
      documentId: file.id,
      url: documentPath(pack.summary.workspaceId, file.id),
      path: file.path,
      revision: file.contentRevision,
      hash: file.hash,
      ...data,
      ...(path === undefined && {
        manifest: manifest.values,
        manifestOffset: input.manifestOffset ?? 0,
        nextManifestOffset: manifest.next,
        fileCount: pack.files.length,
      }),
      complete: data.nextOffset === null && manifest.next === null,
    };
  });
}

export async function validateSkill(actor: Actor, input: ReadInput) {
  checkCursor(input);
  return current(actor, async (tx) => {
    const { summary, diagnostics } = await packageView(tx, actor, input.skillId, input.expectedPackageRevision);
    const entries = page(diagnostics, input.offset, Math.min(8000, 22000 - JSON.stringify(summary).length));
    return { ...summary, diagnostics: entries.values, nextOffset: entries.next, total: diagnostics.length };
  });
}

export async function captureSkill(actor: Actor, id: string, expected?: string) {
  return current(actor, async (tx) => {
    const { files, summary } = await packageView(tx, actor, id, expected);
    if (!summary.name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(summary.name) || summary.name.length > 64)
      throw new AppError('invalid_name', 'Corrige name antes de exportar la carpeta.');
    const entries: Zippable = Object.create(null);
    let total = 0;
    for (const file of files) {
      const bytes = await currentBytes(tx, file);
      total += bytes.length;
      if (total > maxArchive) throw new AppError('file_limit', 'El paquete supera el límite de exportación.', 413);
      entries[summary.name + '/' + file.path] = bytes;
    }
    return {
      name: summary.name,
      revision: summary.packageRevision,
      bytes: Buffer.from(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) })),
    };
  });
}

export async function exportSkill(actor: Actor, input: ReadInput) {
  checkCursor(input);
  const capture = await captureSkill(actor, input.skillId, input.expectedPackageRevision);
  const data = chunk(capture.bytes, true, input.offset);
  return {
    name: capture.name + '.zip',
    packageRevision: capture.revision,
    hash: fileHash(capture.bytes),
    ...data,
    complete: data.nextOffset === null,
  };
}
