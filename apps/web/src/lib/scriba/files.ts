import { randomUUID } from 'node:crypto';
import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { getDb, scribaFiles as files, scribaTurns as turns, type ScribaAttachment } from '@amate/db';
import { boundedBytes } from '../http';
import { AppError } from '../errors';
import { access, workspaceLock, type Actor } from '../service';
import type { Tx } from '../usage/resources';
import { deleteImageAssets, loadImage, putPrivateAsset } from '../image-storage';
import { visibleTurns } from './conversations';
import { fileKind, fileLimit } from './file-policy';
import { prepareFile } from './file-content';

const path = (id: string) => 'images/scriba/' + id;
const unavailable = () => new AppError('file_missing', 'El adjunto caducó o ya no está disponible en esta conversación.', 404);
const owner = (actor: Actor, w: string) => and(eq(files.workspaceId, w), eq(files.userId, actor.userId));
const publicFields = { id: files.id, name: files.name, kind: files.kind, bytes: files.bytes };
const hour = 3600_000;

export async function stageFile(actor: Actor, w: string, conversation: string, name: string, raw: Buffer) {
  const kind = fileKind(name);
  if (!kind || !name.includes('.') || /[/\\\p{Cc}\p{Cf}]/u.test(name)) throw new AppError('file_format', 'Selecciona un archivo compatible.', 415);
  const id = randomUUID();
  await getDb().transaction(async tx => {
    await workspaceLock(tx, w);
    await access(actor, w, 'viewer', tx);
    const [usage] = await tx.select({
      count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${files.bytes}), 0)::float8`,
      drafts: sql<number>`count(*) filter (where ${files.turnId} is null and ${files.expiresAt} > now())::int`,
    }).from(files).where(owner(actor, w));
    if (usage.count >= 256 || usage.drafts >= 12 || usage.bytes + fileLimit > 64 * 1024 * 1024)
      throw new AppError('file_quota', 'Alcanzaste el límite de adjuntos privados de este espacio.', 429);
    await tx.insert(files).values({ id, workspaceId: w, userId: actor.userId, conversationId: conversation, name, kind,
      bytes: fileLimit, expiresAt: new Date(Date.now() + hour) });
  });
  let attemptedWrite = false;
  try {
    const prepared = await prepareFile(name, raw);
    attemptedWrite = true;
    await putPrivateAsset(path(id), prepared.bytes, prepared.mediaType);
    const [result] = await getDb().update(files).set({ ready: true, bytes: prepared.bytes.length })
      .where(and(eq(files.id, id), owner(actor, w), gt(files.expiresAt, new Date()))).returning(publicFields);
    if (!result) throw unavailable();
    return result;
  } catch (error) {
    // A failed PUT may already have reached the store. Keep the cleanup record until deletion succeeds.
    if (attemptedWrite && !(error instanceof AppError && error.code === 'storage_unavailable')) await retireFile(id);
    else await getDb().delete(files).where(eq(files.id, id));
    throw error;
  }
}

async function retireFile(id: string) {
  await getDb().update(files).set({ expiresAt: new Date() }).where(eq(files.id, id));
  try {
    await deleteImageAssets([path(id)]);
    await getDb().delete(files).where(eq(files.id, id));
  } catch { /* Maintenance retries from the durable expired row. */ }
}

export async function discardDraft(actor: Actor, w: string, conversation: string, id: string) {
  await access(actor, w);
  const [draft] = await getDb().update(files).set({ expiresAt: new Date() }).where(and(owner(actor, w), eq(files.id, id),
    eq(files.conversationId, conversation), eq(files.ready, true), isNull(files.turnId))).returning({ id: files.id });
  if (draft) await retireFile(draft.id);
}

export async function bindFiles(tx: Tx, actor: Actor, w: string, conversation: string, turn: string, ids: string[]): Promise<ScribaAttachment[]> {
  if (!ids.length) return [];
  const bound = await tx.update(files).set({ turnId: turn, expiresAt: new Date(Date.now() + 30 * 24 * hour) })
    .where(and(inArray(files.id, ids), owner(actor, w), eq(files.conversationId, conversation), isNull(files.turnId),
      eq(files.ready, true), gt(files.expiresAt, new Date()))).returning(publicFields);
  if (bound.length !== ids.length) throw unavailable();
  return ids.map(id => bound.find(row => row.id === id)!);
}

export async function readPrivateFile(actor: Actor, w: string, conversation: string, id: string) {
  const { role } = await access(actor, w);
  const [file] = await getDb().select(publicFields).from(files).innerJoin(turns, eq(files.turnId, turns.id))
    .where(and(owner(actor, w), eq(files.id, id), eq(files.conversationId, conversation), eq(turns.conversationId, conversation),
      eq(files.ready, true), gt(files.expiresAt, new Date()), visibleTurns(actor.userId, w, role)));
  if (!file) throw unavailable();
  const asset = await loadImage(path(id));
  if (!asset || asset.statusCode !== 200 || !asset.stream) throw unavailable();
  const bytes = await boundedBytes(new Response(asset.stream), file.bytes);
  if (bytes.length !== file.bytes) throw unavailable();
  return { file, bytes };
}

export async function pruneScribaFiles() {
  return getDb().transaction(async tx => {
    const expired = await tx.select({ id: files.id }).from(files).where(or(lt(files.expiresAt, new Date()),
      and(isNull(files.workspaceId), eq(files.ready, true)))).limit(500).for('update', { skipLocked: true });
    if (!expired.length) return 0;
    await deleteImageAssets(expired.map(row => path(row.id)));
    await tx.delete(files).where(inArray(files.id, expired.map(row => row.id)));
    return expired.length;
  });
}
