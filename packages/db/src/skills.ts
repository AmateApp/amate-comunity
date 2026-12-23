import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from './index';
import { skillBlobs, skillProjections, type documents } from './schema';

export type SkillTx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Db = Database | SkillTx;
export type FileFormat = NonNullable<typeof documents.$inferSelect.skillFormat>;
export const fileHash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const textFormat = (name: string): 'markdown' | 'code' =>
  /\.md(?:own)?$|\.markdown$/i.test(name) ? 'markdown' : 'code';

export async function containingSkill(db: Db, workspaceId: string, documentId: string | null) {
  if (!documentId) return null;
  const result = await db.execute<{ id: string }>(sql`with recursive parents as (
    select id, parent_id, skill_enabled, 0 depth from documents where id = ${documentId} and workspace_id = ${workspaceId} and deleted_at is null
    union all select d.id, d.parent_id, d.skill_enabled, p.depth+1 from parents p join documents d on d.id=p.parent_id
    where d.workspace_id = ${workspaceId} and d.deleted_at is null
  ) select id from parents where skill_enabled is not null order by depth limit 1`);
  return result.rows[0]?.id ?? null;
}

export type PackageNode = {
  id: string;
  title: string;
  path: string;
  kind: 'page' | 'folder';
  revision: number;
  contentRevision: string | null;
  format: FileFormat | null;
  enabled: boolean | null;
};
export async function packageTree(db: Db, workspaceId: string, folderId: string) {
  const { rows } = await db.execute<PackageNode>(sql`with recursive tree as (
    select id, title, ''::text path, kind, revision, content_revision, skill_format, skill_enabled from documents
    where id=${folderId} and workspace_id=${workspaceId} and kind='folder' and deleted_at is null and scriba_memory_owner is null
    union all select d.id, d.title, case when t.path='' then d.title else t.path || '/' || d.title end,
      d.kind, d.revision, d.content_revision, d.skill_format, d.skill_enabled from tree t join documents d on d.parent_id=t.id
    where d.workspace_id=${workspaceId} and d.deleted_at is null and d.scriba_memory_owner is null
  ) select id,title,path,kind,revision,content_revision as "contentRevision",skill_format as format,skill_enabled as enabled from tree order by path collate "C",id limit 514`);
  return rows;
}

export const packageRevision = (nodes: PackageNode[]) =>
  fileHash(JSON.stringify(nodes.map((n) => [n.path, n.id, n.revision, n.contentRevision, n.format, n.enabled])));
export function pathKey(path: string) {
  return path.normalize('NFC').toLowerCase();
}
export function validSkillPath(path: string) {
  return (
    path.length <= 512 &&
    path.split('/').length <= 16 &&
    path
      .split('/')
      .every(
        (p) =>
          p.length > 0 &&
          p.length <= 200 &&
          p !== '.' &&
          p !== '..' &&
          !/[\\:]/.test(p) &&
          !Array.from(p).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
      )
  );
}
export function validPackageTree(nodes: PackageNode[]) {
  const folders = new Set(nodes.filter((n) => n.kind === 'folder').map((n) => n.path));
  return (
    nodes.every((n) => folders.has(n.path.split('/').slice(0, -1).join('/'))) &&
    nodes.length <= 513 &&
    nodes.slice(1).every((n) => !n.title.includes('/') && validSkillPath(n.path) && n.enabled === null) &&
    new Set(nodes.map((n) => pathKey(n.path))).size === nodes.length
  );
}

type Inspection = Pick<typeof skillProjections.$inferInsert, 'metadata' | 'diagnostics' | 'links'>;
export async function materializeSkill(
  tx: SkillTx,
  documentId: string,
  revision: string,
  codecVersion: number,
  canonical: string,
  inspection: Inspection,
  input: {
    binaryHash?: string;
    bytes?: Buffer;
    original?: Buffer;
    /** Text that this codec derives from the imported bytes. */
    canonicalize?: (original: Buffer) => string;
  } = {},
) {
  const [prior] = await tx
    .select({
      originalHash: skillProjections.originalHash,
      originalCanonical: skillProjections.originalCanonical,
      codecVersion: skillProjections.codecVersion,
    })
    .from(skillProjections)
    .where(eq(skillProjections.documentId, documentId));
  const canonicalHash = input.binaryHash ?? fileHash(canonical);
  const originalHash = prior?.originalHash ?? (input.original ? fileHash(input.original) : null);
  let originalCanonical = prior?.originalCanonical ?? (input.original ? canonicalHash : null);
  if (prior?.originalHash && prior.codecVersion !== codecVersion && input.canonicalize) {
    // An untouched import keeps its exact bytes after a codec change.
    const [stored] = await tx
      .select({ bytes: skillBlobs.bytes })
      .from(skillBlobs)
      .where(and(eq(skillBlobs.documentId, documentId), eq(skillBlobs.hash, prior.originalHash)));
    if (stored) originalCanonical = fileHash(input.canonicalize(stored.bytes));
  }
  const hash = canonicalHash === originalCanonical ? originalHash! : canonicalHash;
  const bytes = input.bytes ?? input.original;
  if (bytes)
    await tx
      .insert(skillBlobs)
      .values({ documentId, hash: fileHash(bytes), bytes })
      .onConflictDoNothing();
  if (input.binaryHash) {
    const [stored] = await tx
      .select({ hash: skillBlobs.hash })
      .from(skillBlobs)
      .where(and(eq(skillBlobs.documentId, documentId), eq(skillBlobs.hash, input.binaryHash)));
    if (!stored) throw new Error('El recurso no pertenece al documento.');
  }
  const raw = input.binaryHash || hash === originalHash ? null : Buffer.from(canonical);
  const values = { sourceRevision: revision, codecVersion, hash, raw, ...inspection };
  await tx
    .insert(skillProjections)
    .values({ documentId, originalHash, originalCanonical, ...values })
    .onConflictDoUpdate({
      target: skillProjections.documentId,
      set: { ...values, originalCanonical },
    });
}

/** A stale mirror never supplies bytes. The caller reads in a consistent transaction or holds the collaboration mutex. */
export async function projectedFile(db: Db, id: string, revision: string, codec: number) {
  const [file] = await db
    .select({ bytes: sql<Buffer>`coalesce(${skillProjections.raw}, ${skillBlobs.bytes})`, hash: skillProjections.hash })
    .from(skillProjections)
    .leftJoin(
      skillBlobs,
      and(eq(skillBlobs.documentId, skillProjections.documentId), eq(skillBlobs.hash, skillProjections.hash)),
    )
    .where(
      and(
        eq(skillProjections.documentId, id),
        eq(skillProjections.sourceRevision, revision),
        eq(skillProjections.codecVersion, codec),
      ),
    );
  return file?.bytes ? file : null;
}
