import { appName } from './app-name';
import { createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';
import { appUrl } from './app-url';
import { socialChallengePath } from './auth-destination';

export function accountMfa() {
  const plugin = twoFactor({ issuer: appName, allowPasswordless: true });
  const [challenge] = plugin.hooks.after;
  // The installed plugin covers password sign-in. Reuse its challenge for both
  // OAuth callback and ID-token sign-in before the MCP authorization hook runs.
  return {
    ...plugin,
    hooks: { after: [
      {
        ...challenge,
        matcher: (ctx: Parameters<typeof challenge.matcher>[0]) =>
          challenge.matcher(ctx) || ctx.path === '/callback/:id' || ctx.path === '/sign-in/social',
      },
      {
        matcher: (ctx: Parameters<typeof challenge.matcher>[0]) => ctx.path === '/callback/:id',
        handler: createAuthMiddleware(async ctx => {
          const result = ctx.context.returned;
          if (!result || typeof result !== 'object' || !('twoFactorRedirect' in result) || !result.twoFactorRedirect) return;
          const location = ctx.context.responseHeaders?.get('location') ?? null;
          throw ctx.redirect(socialChallengePath(location, new URL(appUrl).origin));
        }),
      },
    ] },
  };
}
