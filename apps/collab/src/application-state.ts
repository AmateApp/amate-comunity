import { and, eq, isNotNull, or } from 'drizzle-orm';
import { applicationParticipants as participants, applicationSharedState as rooms } from '@amate/db';
import { utf8Bytes, type AppLimits, type AppRequest, type SharedCell, type SharedSnapshot } from '@amate/editor/application';
import { ServiceError } from './auth';
import type { AppTransaction } from './persistence';

type Change = Extract<AppRequest, { action: 'write-shared' }>['change'];

function tooLarge(): never {
  throw new ServiceError('too_large', 'El estado compartido supera el límite de la aplicación.', 413);
}

function parseValue(json: string, limit: number) {
  if (utf8Bytes(json) > limit) tooLarge();
  // Bound nesting before serializing a participant's data into other readers' snapshots.
  function validate(value: unknown, depth: number) {
    if (depth > 48 || (typeof value === 'number' && !Number.isFinite(value))) throw new Error();
    if (value && typeof value === 'object') for (const child of Object.values(value)) validate(child, depth + 1);
  }
  try {
    const value: unknown = JSON.parse(json);
    validate(value, 0);
    return value;
  } catch { throw new ServiceError('invalid_state', 'El estado debe ser JSON válido.'); }
}

const cell = (text?: string | null): SharedCell => text ? JSON.parse(text) : { revision: 0, value: null };

// Called under the live document mutex, after verifying the block, version, capability and
// effective role. State changes do not create page edits or put private data into the Y.Doc.
export async function applicationState(tx: AppTransaction, versionId: string, userId: string, canManage: boolean,
  limits: AppLimits, change?: Change) {
  if (change && !canManage && (change.scope === 'managed' || change.scope === 'delivery'))
    throw new ServiceError('forbidden', 'No tienes permiso para esta operación.', 403);
  const version = eq(participants.versionId, versionId);
  const [existing] = await tx.select({ id: participants.id }).from(participants).where(and(version, eq(participants.userId, userId)));
  const me = existing?.id ?? (await tx.insert(participants).values({ versionId, userId }).returning({ id: participants.id }))[0].id;
  const room = eq(rooms.versionId, versionId);
  const [state] = await tx.select().from(rooms).where(room);
  const shared = cell(state?.shared), managed = cell(state?.managed);

  async function snapshot(includeAll: boolean): Promise<SharedSnapshot> {
    const result: SharedSnapshot = { me, canManage, shared, managed, entries: {}, submissions: {}, deliveries: {} };
    const rows = await tx.select({ id: participants.id, entry: participants.entry,
      submission: participants.submission, delivery: participants.delivery }).from(participants)
      .where(and(version, or(isNotNull(participants.entry), includeAll
        ? or(isNotNull(participants.submission), isNotNull(participants.delivery)) : eq(participants.id, me))));
    for (const { id, entry, submission, delivery } of rows) {
      if (entry) result.entries[id] = cell(entry);
      if (!includeAll && id !== me) continue;
      if (submission) result.submissions[id] = cell(submission);
      if (delivery) result.deliveries[id] = cell(delivery);
    }
    return result;
  }

  if (!change) return snapshot(canManage);
  const { scope, recipient, expectedRevision, managedRevision } = change;
  if (managedRevision !== undefined && managedRevision !== managed.revision) return { applied: false };
  let privateUserId: string | undefined;
  const global = scope === 'shared' || scope === 'managed';
  const value = parseValue(change.value, global ? limits.stateBytes : Math.min(1024, limits.stateBytes));
  const next = JSON.stringify({ revision: expectedRevision + 1, value });
  if (global) {
    const target = scope === 'shared' ? shared : managed;
    if (expectedRevision !== target.revision) return { applied: false };
    await tx.insert(rooms).values({ versionId, [scope]: next }).onConflictDoUpdate({ target: rooms.versionId, set: { [scope]: next } });
    Object.assign(target, cell(next));
  } else {
    const owner = and(version, eq(participants.id, scope === 'delivery' ? recipient! : me));
    const [target] = await tx.select({ current: participants[scope], userId: participants.userId }).from(participants).where(owner);
    if (!target) throw new ServiceError('not_found', 'Participante no disponible.', 404);
    if (expectedRevision !== cell(target.current).revision) return { applied: false };
    if (scope !== 'entry') privateUserId = target.userId;
    await tx.update(participants).set({ [scope]: next }).where(owner);
  }
  // Even the largest authorized view must still fit through the bridge. Roll back the
  // mutation if it would leave the room unreadable. Allow for JSON string escaping.
  const reply = { type: 'result', id: Number.MAX_SAFE_INTEGER, ok: true, value: JSON.stringify(await snapshot(true)) };
  if (utf8Bytes(JSON.stringify(reply)) + 1 > limits.messageBytes) tooLarge();
  return { applied: true, privateUserId };
}
