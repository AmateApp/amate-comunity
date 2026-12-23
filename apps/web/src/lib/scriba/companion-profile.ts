import { companionProfiles, getDb, workspaceMembers } from '@amate/db';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Locale } from '../../i18n/locale';
import type { Reader, Tx } from '../usage/resources';
import { access, workspaceLock, type Actor } from '../service';
import { validConnectOrigin } from '../connect-origin';
import { saveSetupStep } from '../workspace-storage';
import { AppError } from '../errors';
import { companionNameLimit, defaultCompanionName, displayCompanionName } from './companion-name';

const fields = { setup: companionProfiles.setup, name: companionProfiles.name, setupWorkspaceId: companionProfiles.setupWorkspaceId };
export async function companionProfile(userId: string, db: Reader = getDb()) {
  const [row] = await db.select({ ...fields, setupWorkspaceId: workspaceMembers.workspaceId })
    .from(companionProfiles).leftJoin(workspaceMembers, and(
      eq(workspaceMembers.workspaceId, companionProfiles.setupWorkspaceId), eq(workspaceMembers.userId, companionProfiles.userId),
    )).where(eq(companionProfiles.userId, userId));
  return row ?? { name: null, setupWorkspaceId: null, setup: null };
}
export type CompanionProfile = Awaited<ReturnType<typeof companionProfile>>;

export async function memberCompanionName(userId: string, locale: Locale, db: Reader = getDb()) {
  const [row] = await db.select({ name: companionProfiles.name }).from(companionProfiles).where(eq(companionProfiles.userId, userId));
  return displayCompanionName(row?.name ?? null, locale);
}

export async function renameCompanion(userId: string, raw: unknown) {
  const { name: input } = z.strictObject({ name: z.string().trim().max(companionNameLimit).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u) }).parse(raw);
  const name = input || defaultCompanionName;
  const [profile] = await getDb().insert(companionProfiles).values({ userId, name })
    .onConflictDoUpdate({ target: companionProfiles.userId, set: { name } }).returning(fields);
  return profile;
}

export async function finishCompanionSetup(tx: Tx, userId: string, workspace: string) {
  const [updated] = await tx.update(companionProfiles).set({ setupWorkspaceId: null })
    .where(and(eq(companionProfiles.userId, userId), eq(companionProfiles.setupWorkspaceId, workspace), isNotNull(companionProfiles.name),
      sql`${companionProfiles.setup} -> 'storage' is not null and ${companionProfiles.setup} -> 'connect' is not null`))
    .returning({ id: companionProfiles.userId });
  if (!updated) throw new AppError('companion_setup', 'Vuelve a abrir tu espacio para retomar la configuración.', 409);
}

const connection = z.union([
  z.strictObject({ provider: z.literal('local') }),
  z.strictObject({ provider: z.enum(['lan', 'tailscale', 'cloudflare', 'proxy']), origin: z.string().max(261) })
    .refine(value => validConnectOrigin(value.provider, value.origin)),
]);

export async function configureConnect(actor: Actor, id: string, raw: unknown, source: 'welcome' | 'settings' = 'welcome') {
  if (actor.allowedWorkspaceIds || actor.agentClientId) throw new AppError('forbidden', 'Acceso denegado.', 403);
  const parsed = connection.safeParse(raw);
  if (!parsed.success) throw new AppError('connect_origin', 'Escribe un origen HTTPS válido sin ruta ni puerto.');
  return getDb().transaction(async tx => {
    await workspaceLock(tx, id);
    await access(actor, id, 'admin', tx);
    const change = { connect: parsed.data };
    if (source === 'welcome') return saveSetupStep(tx, actor, id, change);

    // Older accounts can lack a profile. Merge just the preference and leave
    // unfinished onboarding to the ordered wizard, even across competing tabs.
    const [saved] = await tx.insert(companionProfiles).values({ userId: actor.userId, setup: change })
      .onConflictDoUpdate({
        target: companionProfiles.userId,
        set: { setup: sql`coalesce(${companionProfiles.setup}, '{}'::jsonb) || ${JSON.stringify(change)}::jsonb` },
        setWhere: isNull(companionProfiles.setupWorkspaceId),
      }).returning({ setup: companionProfiles.setup });
    if (!saved?.setup) throw new AppError('companion_setup', 'Vuelve a abrir tu espacio para retomar la configuración.', 409);
    return saved.setup;
  });
}
