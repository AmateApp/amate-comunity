export { seal, unseal } from '../private-credentials';
import { and, eq } from 'drizzle-orm';
import { getDb, scribaPreferences as prefs } from '@amate/db';
import { z } from 'zod';
import { AppError } from '../errors';
import { scribaSubscriptionsEnabled } from '../development-features';
import { access, workspaceLock, type Actor } from '../service';
import { type Reader, type Tx } from '../usage/resources';

export type Preference = typeof prefs.$inferSelect;
export type Provider = NonNullable<Preference['provider']>;
export type Identity = { userId: string; workspaceId: string };
export const providers = z.enum(['openai', 'anthropic', 'google']);
export const modelId = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:-]*$/);
export const apiKey = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .regex(/^[!-~]+$/);
export const oauthToken = z.object({
  clientId: z.string(),
  subject: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresAt: z.number(),
  idToken: z.string(),
});
export type OAuthToken = z.infer<typeof oauthToken>;

export const credentialScope = (id: Identity, mode: Preference['mode'], provider: Provider) =>
  JSON.stringify([id.workspaceId, id.userId, mode, provider]);
export const memberFilter = (id: Identity) =>
  and(eq(prefs.workspaceId, id.workspaceId), eq(prefs.userId, id.userId));
export async function preference(id: Identity, db: Reader = getDb()) {
  const [row] = await db.select().from(prefs).where(memberFilter(id));
  return row;
}
export function requireSubscriptions() {
  if (!scribaSubscriptionsEnabled())
    throw new AppError('scriba_subscriptions_disabled', 'Esta instalación aún no admite esa conexión.', 403);
}
export function publicPreference(row?: Preference) {
  const active: Partial<Preference> | undefined =
    row?.mode === 'subscription' && !scribaSubscriptionsEnabled() ? { mode: 'off' } : row;
  return {
    mode: active?.mode ?? 'workspace',
    provider: active?.provider ?? null,
    model: active?.model ?? '',
    accountLabel: active?.accountLabel ?? null,
    project: active?.project ?? null,
    revision: row?.revision ?? 0,
    hasCredential: Boolean(row?.credentials),
  };
}
export async function editPreference<T>(
  id: Identity,
  revision: number,
  change: (tx: Tx, row: Preference) => Promise<T>,
) {
  return getDb().transaction(async (tx) => {
    await workspaceLock(tx, id.workspaceId);
    await access(id, id.workspaceId, 'viewer', tx);
    await tx.insert(prefs).values({ workspaceId: id.workspaceId, userId: id.userId }).onConflictDoNothing();
    const [row] = await tx.select().from(prefs).where(memberFilter(id)).for('update');
    if (row.revision !== revision)
      throw new AppError('scriba_changed', 'Cambió la configuración de Ambar. Vuelve a cargarla.', 409);
    return change(tx, row);
  });
}
export async function replacePreference(
  tx: Tx,
  row: Preference,
  next: Pick<Preference, 'mode'> &
    Partial<Pick<Preference, 'provider' | 'model' | 'credentials' | 'accountLabel' | 'project'>>,
) {
  const [saved] = await tx
    .update(prefs)
    .set({
      provider: null,
      model: null,
      credentials: null,
      accountLabel: null,
      project: null,
      ...next,
      revision: row.revision + 1,
    })
    .where(memberFilter(row))
    .returning();
  return publicPreference(saved);
}
export function gatewayReady() {
  return false;
}
export function requireGateway() {
  if (!gatewayReady())
    throw new AppError('scriba_gateway', 'La IA de a·mate está en pausa. Puedes seguir trabajando con tus documentos.', 503);
}
export async function memberIdentity(actor: Actor, workspaceId: string) {
  await access(actor, workspaceId);
  return { userId: actor.userId, workspaceId };
}
