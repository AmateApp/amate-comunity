import { getDb, user, workspaces } from '@amate/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { AppError } from '../errors';
import { scribaSubscriptionsEnabled } from '../development-features';
import { access, type Actor } from '../service';
import { allowInference } from '../installation-policy';
import { checkBedrockConnection, nativeCatalog } from './model-provider';
import { gatewayModels, workspaceModelCatalog } from './model';
import {
  apiKey,
  credentialScope,
  editPreference,
  memberIdentity,
  modelId,
  preference,
  providers,
  publicPreference,
  replacePreference,
  requireGateway,
  requireSubscriptions,
  seal,
  unseal,
  type Preference,
} from './preferences';
import { memberAccessToken, oauthAvailability, revokeChatgpt } from './oauth';
import { personalCatalog } from './personal-models';
import { discoverHostModels, usesHostOllama, verifyServerModel } from './server-ollama';
import { companionProfile, finishCompanionSetup } from './companion-profile';

const revision = z.number().int().nonnegative();
const keySelection = z.strictObject({ mode: z.literal('key'), provider: providers, key: apiKey.optional() });
const subscriptionSelection = z.strictObject({
  mode: z.literal('subscription'),
  provider: providers,
  key: apiKey.optional(),
});
const selection = z.discriminatedUnion('mode', [keySelection, subscriptionSelection]);
const update = z.discriminatedUnion('mode', [
  keySelection.extend({ model: modelId, revision }),
  subscriptionSelection.extend({ model: modelId, revision }),
  z.strictObject({ mode: z.literal('ollama'), model: modelId, revision }),
  z.strictObject({ mode: z.literal('gateway'), model: modelId.optional(), revision }),
  z.strictObject({ mode: z.literal('off'), revision }),
  z.strictObject({ mode: z.literal('workspace'), revision }),
]);
export async function personalSettings(actor: Actor, w: string, welcome = false) {
  const membership = await access(actor, w);
  const [row, [space]] = await Promise.all([
    preference(membership),
    getDb().select({ model: workspaces.scribaModel }).from(workspaces).where(eq(workspaces.id, w)),
  ]);
  const native = nativeCatalog();
  const serverOllama = process.env.AMATE_AI_PROVIDER === 'ollama';
  let hostModels: string[] = [];
  // Host inventory belongs to the installer, not every workspace administrator.
  if (welcome && serverOllama && membership.role === 'admin' &&
      (await companionProfile(actor.userId)).setupWorkspaceId === w) {
    const accounts = await getDb().select({ id: user.id }).from(user).limit(2);
    if (accounts.length === 1 && accounts[0].id === actor.userId) hostModels = await discoverHostModels();
  }
  return {
    active: row?.mode === 'gateway'
      ? { ...publicPreference(row), mode: 'off' as const, model: '' } : publicPreference(row),
    admin: membership.role === 'admin',
    workspaceModel: native ? space.model ?? native[0].id : '',
    native: Boolean(native),
    serverOllama,
    hostModels,
    usingHostOllama: serverOllama && usesHostOllama(),
    subscriptionsEnabled: scribaSubscriptionsEnabled(),
    oauth: oauthAvailability(),
  };
}
export async function checkModelConnection(actor: Actor, workspaceId: string, localCodex = false) {
  const settings = await personalSettings(actor, workspaceId);
  const { mode, model, provider } = settings.active;
  if (mode === 'off') throw new AppError('scriba_off', 'Elige una conexión en Configuración → Ambar para comenzar.', 409);
  if (mode === 'ollama') return { localModel: model };
  try {
    if (mode === 'workspace' && localCodex) {
      const { checkLocalCodex } = await import('./local-model');
      await checkLocalCodex();
    } else if ((mode === 'key' || mode === 'subscription') && provider) {
      const catalog = await listPersonalModels(actor, workspaceId, { mode, provider });
      if (!catalog.some(entry => entry.id === model)) throw modelError();
    } else if (mode === 'workspace' && process.env.AMATE_AI_PROVIDER === 'ollama') {
      const base = (process.env.OLLAMA_BASE_URL || 'http://ollama:11434/v1').replace(/\/$/, '');
      const response = await fetch(base + '/models', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error();
      const catalog = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await response.json());
      if (!catalog.data.some(entry => 'ollama/' + entry.id === settings.workspaceModel)) throw modelError();
    } else if (mode === 'workspace' && process.env.AMATE_AI_PROVIDER === 'bedrock') {
      const region = process.env.AWS_REGION;
      if (!region || !/^[a-z0-9-]+$/.test(region) || !nativeCatalog()?.some(entry => entry.id === settings.workspaceModel)) throw modelError();
      await checkBedrockConnection(region);
    } else {
      requireGateway();
    }
    return { localModel: null };
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw new AppError('scriba_connection', 'No se pudo conectar con el proveedor del modelo.', 503);
  }
}
export type PersonalSettings = Awaited<ReturnType<typeof personalSettings>>;
export async function gatewayCatalog(actor: Actor, w: string, country: string) {
  await memberIdentity(actor, w);
  requireGateway();
  return workspaceModelCatalog(w, country, 'gateway');
}
export async function savedCredential(row: Preference) {
  if (row.mode === 'subscription') requireSubscriptions();
  if (!row.provider || !row.credentials)
    throw new AppError('scriba_credential', 'Vuelve a conectar el proveedor de Ambar.', 409);
  if (row.mode === 'subscription' && row.provider !== 'anthropic') {
    return { token: await memberAccessToken(row), project: row.project };
  }
  return { key: await unseal(row.credentials, credentialScope(row, row.mode, row.provider), apiKey) };
}
async function selectCredential(input: z.infer<typeof selection>, row?: Preference) {
  if (input.mode === 'subscription') requireSubscriptions();
  if (input.key && (input.mode === 'key' || input.provider === 'anthropic')) return { key: input.key };
  if (!input.key && row?.mode === input.mode && row.provider === input.provider && row.credentials)
    return savedCredential(row);
  throw new AppError('scriba_credential', 'Conecta tu cuenta o introduce una clave de este proveedor.');
}
export async function listPersonalModels(actor: Actor, w: string, raw: unknown) {
  const id = await memberIdentity(actor, w);
  const input = selection.parse(raw);
  return personalCatalog(input.provider, await selectCredential(input, await preference(id)));
}
const modelError = () => new AppError('scriba_models', 'Elige un modelo disponible para esta conexión.', 422);
export async function savePersonalSettings(actor: Actor, w: string, raw: unknown, completingSetup = false) {
  const id = await memberIdentity(actor, w);
  const input = update.parse(raw);
  if (!allowInference(input.mode)) throw new AppError('forbidden', 'Acceso denegado.', 403);
  if (input.mode === 'subscription') requireSubscriptions();
  if (completingSetup && (input.mode === 'gateway' ||
      (input.mode === 'workspace' && process.env.AMATE_AI_PROVIDER !== 'ollama') ||
      (input.mode === 'subscription' && input.provider !== 'openai'))) {
    throw new AppError('setup_source', 'Elige Ollama, una clave de API o tu suscripción de ChatGPT.', 422);
  }
  if (completingSetup && input.mode === 'workspace') {
    const profile = await companionProfile(id.userId);
    if (profile.setupWorkspaceId !== w)
      throw new AppError('companion_setup', 'Vuelve a abrir tu espacio para retomar la configuración.', 409);
    const { workspaceModel } = await personalSettings(actor, w);
    if (!nativeCatalog().some(item => item.id === workspaceModel)) throw modelError();
    await verifyServerModel(workspaceModel.slice('ollama/'.length));
  }
  if (input.mode === 'gateway') {
    requireGateway();
    if (!(await gatewayModels()).some((m) => m.toolUse && m.id === input.model)) throw modelError();
  } else if (input.mode === 'key' || input.mode === 'subscription') {
    const auth = await selectCredential(input, await preference(id));
    if (!(await personalCatalog(input.provider, auth)).some((m) => m.id === input.model)) throw modelError();
  }
  const { saved, previous } = await editPreference(id, input.revision, async (tx, row) => {
    if (completingSetup) await finishCompanionSetup(tx, id.userId, w);
    if ((input.mode === 'gateway') || (input.mode === 'workspace' && !nativeCatalog()))
      requireGateway();
    if (input.mode === 'key' || input.mode === 'subscription') {
      const same = row.mode === input.mode && row.provider === input.provider;
      const credentials = input.key
        ? await seal(input.key, credentialScope(id, input.mode, input.provider))
        : same
          ? row.credentials
          : null;
      if (!credentials)
        throw new AppError('scriba_credential', 'Conecta tu cuenta o introduce una clave de este proveedor.');
      const saved = await replacePreference(tx, row, {
        mode: input.mode,
        model: input.model,
        provider: input.provider,
        credentials,
        project: same ? row.project : null,
        accountLabel: same ? row.accountLabel : null,
      });
      return { saved, previous: same ? null : row };
    }
    return {
      saved: await replacePreference(tx, row, {
        mode: input.mode,
        model: 'model' in input ? input.model : null,
      }),
      previous: row,
    };
  });
  // Local disconnect is effective even if the provider is unavailable.
  const revocationPending = previous
    ? await revokeChatgpt(previous).then(
        () => false,
        () => true,
      )
    : false;
  return { ...saved, revocationPending };
}
