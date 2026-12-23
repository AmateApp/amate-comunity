import { appName } from '../app-name';
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getDb, scribaPreferences } from '@amate/db';
import { defaultLocale, type Locale } from '../../i18n/locale';
import { memberCompanionName } from './companion-profile';
import { z } from 'zod';
import { appUrl } from '../app-url';
import { scribaSubscriptionsEnabled } from '../development-features';
import { AppError } from '../errors';
import { access } from '../service';
import { personalCatalog } from './personal-models';
import {
  credentialScope,
  editPreference,
  memberFilter,
  oauthToken,
  replacePreference,
  requireSubscriptions,
  seal,
  unseal,
  type Identity,
  type OAuthToken,
  type Preference,
} from './preferences';

export const oauthProvider = z.enum(['openai', 'google']);
type OAuthProvider = z.infer<typeof oauthProvider>;
export const googleProject = z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
const opaque = () => randomBytes(32).toString('base64url');
const resource = 'https://api.openai.com/v1';
const googleRetrieverScope = 'https://www.googleapis.com/auth/generative-language.retriever';
const googleReadScope = `${googleRetrieverScope}.readonly`;
const config = {
  openai: {
    authorize: 'https://auth.openai.com/api/accounts/authorize',
    token: 'https://auth.openai.com/api/accounts/oauth/token',
    jwks: createRemoteJWKSet(new URL('https://auth.openai.com/.well-known/jwks.json')),
    issuer: 'https://auth.openai.com',
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  },
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    jwks: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    scope: `openid email ${googleReadScope}`,
  },
};
const googleClient = () => process.env.SCRIBA_GOOGLE_CLIENT_ID;
const googleSecret = () => process.env.SCRIBA_GOOGLE_CLIENT_SECRET;
const partnerClient = () => process.env.SCRIBA_CHATGPT_CLIENT_ID;
function localRegistration() {
  const origin = new URL(appUrl);
  return (
    !process.env.VERCEL && origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)
  );
}
export function oauthAvailability() {
  if (!scribaSubscriptionsEnabled()) return { openai: false, google: false };
  return {
    openai: Boolean(partnerClient() || localRegistration()),
    google: Boolean(googleClient() && googleSecret()),
  };
}
export function oauthPath(provider: OAuthProvider) {
  return '/api/scriba/oauth/' + provider;
}
function callback(provider: OAuthProvider) {
  const url = new URL(oauthPath(provider), appUrl);
  if (provider === 'openai' && !partnerClient() && localRegistration()) url.hostname = '127.0.0.1';
  return url.href;
}
export const attemptSchema = z.object({
  workspaceId: z.uuid(),
  hostId: z.uuid(),
  userId: z.string(),
  sessionId: z.string(),
  revision: z.number(),
  expires: z.number(),
  provider: oauthProvider,
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  clientId: z.string(),
  project: googleProject.nullable(),
  subject: z.string().nullable(),
  redirect: z.url(),
  returnTo: z.string().optional(),
});
type Attempt = z.infer<typeof attemptSchema>;
export async function beginOAuth(
  id: Identity,
  provider: OAuthProvider,
  revision: number,
  sessionId: string,
  project: string | null,
  locale: Locale = defaultLocale,
) {
  const row = await editPreference(id, revision, async (_tx, current) => {
    requireSubscriptions();
    if (!oauthAvailability()[provider])
      throw new AppError('scriba_oauth_config', 'Esta instalación aún no admite esa conexión.', 503);
    if (provider === 'google') googleProject.parse(project);
    return current;
  });
  const saved =
    row.mode === 'subscription' && row.provider === provider && row.credentials
      ? await unseal(row.credentials, credentialScope(id, 'subscription', provider), oauthToken)
      : null;
  const clientId =
    provider === 'google' ? googleClient()! : partnerClient() || saved?.clientId || 'dynamic_agent_client';
  const attempt: Attempt = {
    ...id,
    hostId: row.hostId,
    sessionId,
    provider,
    revision,
    project,
    state: opaque(),
    nonce: opaque(),
    verifier: opaque(),
    clientId,
    subject: saved?.subject ?? null,
    redirect: callback(provider),
    expires: Date.now() + 2100000,
  };
  const url = new URL(config[provider].authorize);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: attempt.redirect,
    scope: config[provider].scope,
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    ...(provider === 'openai'
      ? {
          resource,
          ...(!partnerClient() && { ext_agent_host_id: 'urn:uuid:' + row.hostId }),
          ...(clientId === 'dynamic_agent_client' && { agent_name_hint: appName + ' ' + await memberCompanionName(id.userId, locale) }),
          ...(saved && { id_token_hint: saved.idToken }),
        }
      : { access_type: 'offline', prompt: 'consent' }),
  }).toString();
  return { url: url.href, attempt };
}

const tokenResult = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().positive(),
  id_token: z.string().optional(),
  scope: z.string().optional(),
});
async function exchange(provider: OAuthProvider, clientId: string, params: Record<string, string>) {
  const body = new URLSearchParams({ ...params, client_id: clientId });
  const headers = new Headers();
  if (provider === 'openai') {
    body.set('resource', resource);
    if (process.env.SCRIBA_CHATGPT_CLIENT_SECRET && partnerClient() === clientId) {
      headers.set(
        'authorization',
        'Basic ' + Buffer.from(clientId + ':' + process.env.SCRIBA_CHATGPT_CLIENT_SECRET).toString('base64'),
      );
    }
  } else body.set('client_secret', googleSecret() ?? '');
  const response = await fetch(config[provider].token, {
    method: 'POST',
    body,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    cache: 'no-store',
  });
  if (!response.ok)
    throw new AppError('scriba_oauth', 'Vuelve a autorizar tu cuenta en Configuración → Ambar.', 409);
  const result = tokenResult.parse(await response.json());
  if (params.grant_type === 'authorization_code' || result.scope !== undefined) {
    const granted = new Set(result.scope?.split(' '));
    const hasModelAccess =
      provider === 'openai'
        ? granted.has('resource.invoke') && granted.has('chatgpt.tokens.use.direct')
        : granted.has(googleReadScope) || granted.has(googleRetrieverScope);
    if (!hasModelAccess)
      throw new AppError('scriba_consent', 'La cuenta no autorizó el uso del modelo.', 403);
  }
  return result;
}

export async function finishOAuth(attempt: Attempt, params: URLSearchParams) {
  requireSubscriptions();
  const { provider, revision } = attempt;
  const clientId = params.get('client_id') || attempt.clientId;
  if (
    clientId === 'dynamic_agent_client' ||
    clientId.length > 255 ||
    (attempt.clientId !== 'dynamic_agent_client' && clientId !== attempt.clientId)
  )
    throw new AppError('scriba_oauth', 'La autorización del proveedor no es válida.');
  await access(attempt, attempt.workspaceId);
  const code = z.string().min(1).max(4096).parse(params.get('code'));
  const result = await exchange(provider, clientId, {
    grant_type: 'authorization_code',
    code,
    code_verifier: attempt.verifier,
    redirect_uri: attempt.redirect,
  });
  if (!result.id_token || !result.refresh_token)
    throw new AppError('scriba_oauth', 'El proveedor no completó la conexión.');
  const { payload } = await jwtVerify(result.id_token, config[provider].jwks, {
    issuer: config[provider].issuer,
    audience: clientId,
    algorithms: ['RS256'],
    requiredClaims: ['exp', 'sub', 'nonce'],
  });
  if (payload.nonce !== attempt.nonce || !payload.sub || (attempt.subject && attempt.subject !== payload.sub))
    throw new AppError('scriba_oauth', 'La identidad autorizada cambió. Desconecta la cuenta anterior.');
  const credentials: OAuthToken = {
    subject: payload.sub,
    clientId,
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    expiresAt: Date.now() + result.expires_in * 1000,
    idToken: result.id_token,
  };
  const choices = await personalCatalog(provider, { token: credentials.accessToken, project: attempt.project });
  if (!choices.length) throw new AppError('scriba_models', 'La cuenta no ofrece modelos disponibles.', 422);
  const previous = await editPreference(attempt, revision, async (tx, row) => {
    if (row.hostId !== attempt.hostId)
      throw new AppError('scriba_changed', 'Cambió la configuración de Ambar. Vuelve a cargarla.', 409);
    await replacePreference(tx, row, {
      mode: 'subscription',
      provider,
      model: choices.find((m) => m.id === row.model)?.id ?? choices[0].id,
      project: attempt.project,
      accountLabel:
        typeof payload.email === 'string' ? payload.email : provider === 'openai' ? 'ChatGPT' : 'Google',
      credentials: await seal(credentials, credentialScope(row, 'subscription', provider)),
    });
    return row;
  });
  return provider !== 'openai' &&
    !(await revokeChatgpt(previous).then(
      () => true,
      () => false,
    ))
    ? 'connected_revoke_pending'
    : 'connected';
}

export async function memberAccessToken(row: Preference) {
  requireSubscriptions();
  const provider = oauthProvider.parse(row.provider);
  const scope = credentialScope(row, 'subscription', provider);
  if (row.mode !== 'subscription' || !row.credentials)
    throw new AppError('scriba_credential', 'Vuelve a conectar el proveedor de Ambar.', 409);
  const initial = await unseal(row.credentials, scope, oauthToken);
  if (initial.expiresAt > Date.now() + 210000) return initial.accessToken;
  // Lock only this member's credential while rotating a one-use refresh token.
  return getDb().transaction(async (tx) => {
    await access(row, row.workspaceId, 'viewer', tx);
    const [current] = await tx.select().from(scribaPreferences).where(memberFilter(row)).for('update');
    if (!current?.credentials || current.revision !== row.revision)
      throw new AppError('scriba_changed', 'Cambió la configuración de Ambar. Vuelve a cargarla.', 409);
    const token = await unseal(current.credentials, scope, oauthToken);
    if (token.expiresAt > Date.now() + 210000) return token.accessToken;
    const renewed = await exchange(provider, token.clientId, {
      grant_type: 'refresh_token',
      refresh_token: token.refreshToken,
    });
    const credentials = await seal(
      {
        ...token,
        accessToken: renewed.access_token,
        refreshToken: renewed.refresh_token ?? token.refreshToken,
        expiresAt: Date.now() + renewed.expires_in * 1000,
      },
      scope,
    );
    await tx.update(scribaPreferences).set({ credentials }).where(memberFilter(row));
    return renewed.access_token;
  });
}

// A Google grant can also back other spaces under the same OAuth client. Disconnect that credential locally.
export async function revokeChatgpt(row: Preference) {
  if (row.mode !== 'subscription' || row.provider !== 'openai' || !row.credentials) return;
  const token = await unseal(row.credentials, credentialScope(row, 'subscription', 'openai'), oauthToken);
  const body = new URLSearchParams({
    token: token.refreshToken,
    token_type_hint: 'refresh_token',
    client_id: token.clientId,
  });
  const headers = new Headers();
  if (process.env.SCRIBA_CHATGPT_CLIENT_SECRET && partnerClient() === token.clientId)
    headers.set(
      'authorization',
      'Basic ' +
        Buffer.from(token.clientId + ':' + process.env.SCRIBA_CHATGPT_CLIENT_SECRET).toString('base64'),
    );
  const response = await fetch('https://auth.openai.com/api/accounts/oauth/revoke', {
    method: 'POST',
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok)
    throw new AppError('scriba_revoke', 'Revisa la conexión de Amate en la configuración de ChatGPT.', 502);
}
