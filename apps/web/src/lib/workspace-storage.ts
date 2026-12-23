import { and, eq, isNull, sql } from 'drizzle-orm';
import { companionProfiles, getDb, storageQueue, workspaceStorage, workspaces, type CompanionSetup } from '@amate/db';
import { cloudFiles, type CloudTarget } from '@amate/storage/cloud';
import { z } from 'zod';
import { access, workspaceLock, type Actor } from './service';
import { AppError } from './errors';
import type { Reader, Tx } from './usage/resources';
import { seal, unseal } from './private-credentials';

const key = z.string().trim().min(8).max(256).regex(/^[!-~]+$/);
const credentials = z.strictObject({ accessKeyId: key, secretAccessKey: key });
const destination = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('local') }),
  z.strictObject({ kind: z.literal('s3'),
    bucket: z.string().trim().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/)
      .refine(v => !v.includes('..') && !/^\d+(\.\d+){3}$/.test(v)),
    region: z.string().trim().max(40).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    credentials: credentials.optional(),
  }),
]);

const context = (target: CloudTarget) => JSON.stringify(['workspace-storage', target.workspaceId,
  target.bucket, target.region, process.env.AMATE_CLOUD_S3_ENDPOINT || 'aws']);
export async function openCloud(target: typeof workspaceStorage.$inferSelect) {
  return cloudFiles(target, await unseal(target.credentials, context(target), credentials));
}

async function owner(actor: Actor, id: string, db: Reader) {
  await access(actor, id, 'admin', db);
  const [space] = await db.select({ owner: workspaces.createdBy }).from(workspaces).where(eq(workspaces.id, id));
  return space?.owner === actor.userId && !actor.allowedWorkspaceIds && !actor.agentClientId;
}
export async function storageStatus(actor: Actor, id: string) {
  const db = getDb();
  const canManage = await owner(actor, id, db);
  const [target] = await db.select({ bucket: workspaceStorage.bucket, region: workspaceStorage.region,
    syncedAt: workspaceStorage.syncedAt, failedAt: workspaceStorage.failedAt }).from(workspaceStorage)
    .where(eq(workspaceStorage.workspaceId, id));
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(storageQueue)
    .where(eq(storageQueue.workspaceId, id));
  return { canManage, target: target ?? null, pending: row.count };
}
export type StorageStatus = Awaited<ReturnType<typeof storageStatus>>;

export async function saveSetupStep(tx: Tx, actor: Actor, id: string, change: CompanionSetup) {
  const [profile] = await tx.select().from(companionProfiles)
    .where(and(eq(companionProfiles.userId, actor.userId), eq(companionProfiles.setupWorkspaceId, id))).for('update');
  if (!profile?.name || (change.connect && !profile.setup?.storage))
    throw new AppError('companion_setup', 'Vuelve a abrir tu espacio para retomar la configuración.', 409);
  const setup = { ...profile.setup, ...change };
  await tx.update(companionProfiles).set({ setup }).where(eq(companionProfiles.userId, actor.userId));
  return setup;
}

export async function configureStorage(actor: Actor, id: string, raw: unknown, welcome: boolean) {
  if (!await owner(actor, id, getDb())) throw new AppError('forbidden', 'Solo el propietario puede cambiar el almacenamiento.', 403);
  const parsed = destination.safeParse(raw);
  if (!parsed.success) throw new AppError('storage_config', 'Revisa el bucket, la región y las claves de S3.');
  const input = parsed.data;
  const storage = input.kind === 'local' ? input : { kind: input.kind, bucket: input.bucket, region: input.region };
  let encrypted: string | undefined;
  if (input.kind === 's3' && input.credentials) {
    const target = { workspaceId: id, bucket: input.bucket, region: input.region };
    const cloud = cloudFiles(target, input.credentials);
    try { await cloud.verify(); }
    catch { throw new AppError('storage_check', 'No se pudo verificar S3. Revisa la región, el acceso privado y los permisos del bucket.', 422); }
    finally { cloud.close(); }
    encrypted = await seal(input.credentials, context(target));
  }

  return getDb().transaction(async tx => {
    await workspaceLock(tx, id);
    if (!await owner(actor, id, tx)) throw new AppError('forbidden', 'Solo el propietario puede cambiar el almacenamiento.', 403);
    if (storage.kind === 'local') {
      await tx.delete(workspaceStorage).where(eq(workspaceStorage.workspaceId, id));
    } else if (encrypted) {
      const target = { userId: actor.userId, bucket: storage.bucket, region: storage.region, credentials: encrypted };
      await tx.insert(workspaceStorage).values({ workspaceId: id, ...target }).onConflictDoUpdate({
        target: workspaceStorage.workspaceId, set: { ...target, failedAt: null, syncedAt: null },
      });
      await tx.execute(sql`insert into storage_queue(workspace_id, document_id)
        select workspace_id, id from documents where workspace_id = ${id} and scriba_memory_owner is null and purged_at is null
        on conflict(workspace_id, document_id) do update set generation = storage_queue.generation + 1, due = now()`);
    } else {
      const [saved] = await tx.select({ bucket: workspaceStorage.bucket, region: workspaceStorage.region })
        .from(workspaceStorage).where(and(eq(workspaceStorage.workspaceId, id), eq(workspaceStorage.userId, actor.userId), isNull(workspaceStorage.failedAt)));
      if (saved?.bucket !== storage.bucket || saved.region !== storage.region)
        throw new AppError('storage_config', 'Escribe las claves para verificar este bucket.', 422);
    }
    return welcome ? saveSetupStep(tx, actor, id, { storage }) : { storage };
  });
}
