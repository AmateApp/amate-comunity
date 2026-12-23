import { and, asc, eq, gt, inArray, isNull, isNotNull, lt, ne, or, sql } from 'drizzle-orm';
import { getDb, scribaDevices as devices, scribaKeyPackages as packets, user, workspaceMembers } from '@amate/db';
import { z } from 'zod';
import { access, workspaceLock, type Actor } from '../../service';
import { AppError } from '../../errors';
import { inspectPacket, packetReference } from './mls';
import { device, from64, identityLabel, packet, type Target } from './protocol';

export const registration = z.strictObject({ device, proof: z.string().length(88), packets: z.array(packet).max(32) });
const descriptor = { id: devices.id, userId: devices.userId, signatureKey: devices.signatureKey };
export const missing = () => new AppError('not_found', 'No se encontró el intercambio.', 404);

export async function members(actor: Actor, w: string) {
  await access(actor, w);
  return getDb().select({ id: user.id, name: user.name }).from(workspaceMembers).innerJoin(user, eq(user.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, w), ne(user.id, actor.userId))).orderBy(asc(user.name), asc(user.id));
}
const revoked = () => new AppError('device_revoked', 'Este dispositivo fue desvinculado de los mensajes del espacio.', 403);
export async function assertMessagingSession(actor: Actor, w: string, sessionKey: string, forDevice?: string, db: Parameters<typeof access>[3] = getDb()) {
  const rows = await db.select({ id: devices.id, revoked: devices.revokedAt }).from(devices)
    .where(and(eq(devices.workspaceId, w), eq(devices.userId, actor.userId),
      or(and(eq(devices.sessionKey, sessionKey), isNotNull(devices.revokedAt)), forDevice ? eq(devices.id, forDevice) : undefined)));
  if (rows.some(row => row.revoked)) throw revoked();
  if (forDevice && !rows.some(row => row.id === forDevice)) throw missing();
}
export async function linkedDevices(actor: Actor, w: string) {
  await access(actor, w);
  return getDb().select({ id: devices.id, label: devices.label, createdAt: devices.createdAt }).from(devices)
    .where(and(eq(devices.workspaceId, w), eq(devices.userId, actor.userId), isNull(devices.revokedAt))).orderBy(asc(devices.createdAt));
}
export async function unlinkDevice(actor: Actor, w: string, id: string) {
  await getDb().transaction(async tx => {
    await workspaceLock(tx, w);
    await access(actor, w, 'viewer', tx);
    const [own] = await tx.update(devices).set({ revokedAt: new Date() }).where(and(eq(devices.id, id), eq(devices.workspaceId, w), eq(devices.userId, actor.userId))).returning({ id: devices.id });
    if (!own) throw missing();
    await tx.delete(packets).where(eq(packets.deviceId, id));
  });
}
export async function stock(actor: Actor, w: string, id: string, sessionKey?: string) {
  await access(actor, w);
  const [own] = await getDb().select({ revoked: devices.revokedAt, sessionKey: devices.sessionKey }).from(devices)
    .where(and(eq(devices.id, id), eq(devices.workspaceId, w), eq(devices.userId, actor.userId)));
  if (own?.revoked) throw revoked();
  if (!own || (sessionKey && sessionKey !== own.sessionKey)) return 0;
  const [row] = await getDb().select({ count: sql<number>`count(*)::int` }).from(packets).innerJoin(devices, eq(devices.id, packets.deviceId))
    .where(and(eq(devices.id, id), eq(devices.userId, actor.userId), eq(devices.workspaceId, w), ne(packets.data, ''), gt(packets.expiresAt, new Date())));
  return row.count;
}
export async function enroll(actor: Actor, w: string, raw: unknown, sessionKey?: string, label = 'Navegador') {
  await access(actor, w);
  const { device: own, packets: upload, proof } = registration.parse(raw);
  if (own.userId !== actor.userId) throw missing();
  const pub = await crypto.subtle.importKey('raw', from64(own.signatureKey), 'Ed25519', false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', pub, from64(proof), new TextEncoder().encode(identityLabel(w, own)))) throw missing();
  const rows = await Promise.all(upload.map(async p => {
    let kp: ReturnType<typeof inspectPacket>;
    try { kp = inspectPacket(w, own, p); } catch { throw new AppError('integrity', 'No se pudo verificar el mensaje seguro.', 400); }
    if (p.id !== await packetReference(kp)) throw new AppError('integrity', 'No se pudo verificar el mensaje seguro.', 400);
    const expiresAt = new Date(Number(kp.leafNode.lifetime.notAfter) * 1000);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date() || +expiresAt > Date.now() + 120 * 86400000) throw missing();
    return { ...p, deviceId: own.id, expiresAt };
  }));
  await getDb().transaction(async tx => {
    await workspaceLock(tx, w);
    await access(actor, w, 'viewer', tx);
    if (sessionKey) await assertMessagingSession(actor, w, sessionKey, undefined, tx);
    await tx.insert(devices).values({ ...own, workspaceId: w, label, sessionKey }).onConflictDoNothing();
    const [registered] = await tx.select({ ...descriptor, revoked: devices.revokedAt }).from(devices).where(and(eq(devices.id, own.id), eq(devices.workspaceId, w)));
    if (registered?.userId !== actor.userId || registered.signatureKey !== own.signatureKey) throw missing();
    if (registered.revoked) throw revoked();
    if (sessionKey) await tx.update(devices).set({ sessionKey }).where(eq(devices.id, own.id));
    await tx.delete(packets).where(and(eq(packets.deviceId, own.id), lt(packets.expiresAt, new Date())));
    const [remaining] = await tx.select({ n: sql<number>`count(*)::int` }).from(packets).where(and(eq(packets.deviceId, own.id), ne(packets.data, '')));
    const available = rows.slice(0, Math.max(0, 32 - remaining.n));
    if (available.length) await tx.insert(packets).values(available).onConflictDoNothing();
  });
}
export async function targets(actor: Actor, w: string, peerId: string, own: string): Promise<Target[]> {
  await access(actor, w);
  await access({ userId: peerId }, w);
  const db = getDb();
  const rows = await db.selectDistinctOn([devices.id], { ...descriptor, packetId: packets.id, data: packets.data }).from(devices)
    .innerJoin(packets, and(eq(packets.deviceId, devices.id), ne(packets.data, ''), gt(packets.expiresAt, new Date())))
    .where(and(eq(devices.workspaceId, w), inArray(devices.userId, [actor.userId, peerId]), ne(devices.id, own), isNull(devices.revokedAt)))
    .orderBy(devices.id, packets.expiresAt, packets.id);
  return rows.map(({ packetId, data, ...d }) => ({ ...d, packet: { id: packetId, data } }));
}
