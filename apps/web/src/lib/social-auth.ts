import { importPKCS8, SignJWT } from 'jose';
import type { BetterAuthOptions } from 'better-auth';
import { appUrl } from './app-url';
import { appleSignInEnabled } from './development-features';

export type SignInProvider = 'google' | 'apple';

export function socialProviders() {
  const googleId = process.env.AUTH_GOOGLE_CLIENT_ID;
  const googleSecret = process.env.AUTH_GOOGLE_CLIENT_SECRET;
  const appleId = process.env.AUTH_APPLE_CLIENT_ID;
  const teamId = process.env.AUTH_APPLE_TEAM_ID;
  const keyId = process.env.AUTH_APPLE_KEY_ID;
  const privateKey = process.env.AUTH_APPLE_PRIVATE_KEY;
  const options: NonNullable<BetterAuthOptions['socialProviders']> = {};
  if (googleId && googleSecret) {
    options.google = { clientId: googleId, clientSecret: googleSecret, requireEmailVerification: true };
  }
  if (appleSignInEnabled() && appleId && teamId && keyId && privateKey && new URL(appUrl).protocol === 'https:') {
    options.apple = async () => {
      try {
        const key = await importPKCS8(privateKey.replaceAll('\\n', '\n'), 'ES256');
        const clientSecret = await new SignJWT({})
          .setProtectedHeader({ alg: 'ES256', kid: keyId })
          .setIssuer(teamId).setSubject(appleId).setAudience('https://appleid.apple.com')
          .setIssuedAt().setExpirationTime('90d')
          .sign(key);
        return { clientId: appleId, clientSecret, requireEmailVerification: true };
      } catch {
        console.error('Sign in with Apple could not load the configured signing key.');
        return { clientId: appleId, enabled: false };
      }
    };
  }
  return options;
}

export function signInProviders(): Partial<Record<SignInProvider, boolean>> {
  const options = socialProviders();
  return { google: Boolean(options.google), ...(appleSignInEnabled() && { apple: Boolean(options.apple) }) };
}
