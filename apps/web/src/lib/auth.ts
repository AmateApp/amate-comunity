import { appName } from './app-name';
import { z } from 'zod';
import { isPixelAvatar } from '@amate/db/avatar';
import { requestLocale } from '../i18n/locale';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError } from 'better-auth/api';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { jwt } from 'better-auth/plugins';
import { mcp } from '@better-auth/mcp';
import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { getDb, schema, user } from '@amate/db';
import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { appUrl, appLink } from './app-url';
import { sendEmail } from './email';
import { limitEmailAddress } from './email-rate-limit';
import { isLocalIdentity } from './local-identity';
import { communitySettings } from './community';
import { accountMfa } from './auth-mfa';
import { oauthScopes } from './mcp-policy';
import { socialProviders } from './social-auth';
import { createInitialWorkspace } from './onboarding/create-initial-workspace';

export { appUrl } from './app-url';
export const mcpResource = `${appUrl.replace(/\/$/, '')}/mcp`;

function createAuth() {
  const providers = socialProviders();
  return betterAuth({
  advanced: {
    cookiePrefix: 'amate',
    ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
  },
  appName, baseURL: appUrl, basePath: '/api/auth',
  secret: process.env.BETTER_AUTH_SECRET,
  database: (options: BetterAuthOptions) => drizzleAdapter(getDb(), { provider: 'pg', schema, transaction: true })(options),
  socialProviders: providers,
  account: { encryptOAuthTokens: true, accountLinking: { requireLocalEmailVerified: true } },
  user: { additionalFields: {
    pixelAvatar: { type: 'string', required: false, validator: { input: z.string().refine(value => value === '' || isPixelAvatar(value)).nullable() } },
    socialOnboardingPending: { type: 'boolean', defaultValue: false, input: false, returned: false },
  } },
  databaseHooks: {
    user: { create: { async before(identity) {
      if (communitySettings()?.inviteOnly) throw new APIError('FORBIDDEN', { code: 'INVITATION_REQUIRED' });
      if (isLocalIdentity(identity.email) || !identity.emailVerified) throw new APIError('FORBIDDEN', { code: 'EMAIL_NOT_VERIFIED' });
      return { data: { ...identity, name: identity.name.trim().slice(0, 100) || appName, socialOnboardingPending: true } };
    } } },
    session: { create: { async before(session, ctx) {
      // OAuth commits the user and provider account before creating the session.
      // Keep provisioning retryable if that first login is interrupted.
      if (!ctx || !['/callback/:id', '/sign-in/social', '/sign-in/email'].includes(ctx.path ?? '')) return;
      await getDb().transaction(async tx => {
        const [pending] = await tx.select({ id: user.id }).from(user)
          .where(and(eq(user.id, session.userId), eq(user.socialOnboardingPending, true))).for('update');
        if (!pending) return;
        await createInitialWorkspace(tx, session.userId, ctx.headers ? requestLocale(ctx.headers) : 'es');
        await tx.update(user).set({ socialOnboardingPending: false }).where(eq(user.id, session.userId));
      });
    } } },
  },
  emailAndPassword: {
    enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128, autoSignIn: false,
    resetPasswordTokenExpiresIn: 3600, revokeSessionsOnPasswordReset: true,
    async sendResetPassword({ user, token }, request) {
      if (isLocalIdentity(user.email)) return;
      const locale = request ? requestLocale(request.headers) : 'es';
      await limitEmailAddress('reset', user.email);
      await sendEmail({
        locale, to: user.email, subject: 'Restablece tu contraseña de Amate', title: 'Vuelve a tu espacio.',
        description: 'Recibimos una solicitud para cambiar tu contraseña de Amate. Elige una nueva con el siguiente enlace.',
        action: 'Restablecer contraseña', url: appLink(`/reset-password?token=${encodeURIComponent(token)}&lang=${locale}`),
        expiry: 'Este enlace vence en una hora y solo puede utilizarse una vez.',
        idempotencyKey: `password-reset/${createHash('sha256').update(token).digest('hex')}`,
      });
    },
  },
  verification: { storeIdentifier: { default: 'plain', overrides: { 'reset-password:': 'hashed' } } },
  session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  rateLimit: { enabled: true, storage: 'database', window: 60, max: 100, customRules: {
    '/request-password-reset': { window: 60, max: 3 }, '/reset-password': { window: 60, max: 5 },
  } },
  trustedOrigins: providers.apple ? [appUrl, 'https://appleid.apple.com'] : [appUrl],
  // The account endpoint checks an authenticator or recovery code before disabling MFA.
  disabledPaths: ['/two-factor/disable', '/two-factor/get-totp-uri', '/two-factor/generate-backup-codes'],
  plugins: [
    accountMfa(),
    jwt(),
    mcp({
      loginPage: '/sign-in', consentPage: '/consent', resource: mcpResource,
      scopes: oauthScopes,
      accessTokenExpiresIn: 300, refreshTokenExpiresIn: 60 * 60 * 24 * 30,
      refreshTokenReuseInterval: 0,
      allowDynamicClientRegistration: true, allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: 'infer',
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: 'mcp-2026-07-28' }),
  ],
});
}
let instance: ReturnType<typeof createAuth> | undefined;
export function getAuth() { return instance ??= createAuth(); }
