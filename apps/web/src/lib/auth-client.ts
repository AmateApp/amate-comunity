'use client';
import { createAuthClient } from 'better-auth/react';
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { inferAdditionalFields, twoFactorClient } from 'better-auth/client/plugins';
export const authClient = createAuthClient({
  plugins: [
    inferAdditionalFields({ user: { pixelAvatar: { type: 'string', required: false } } }),
    oauthProviderClient(),
    twoFactorClient({ onTwoFactorRedirect() {
      window.location.assign(`/two-factor${window.location.search}`);
    } }),
  ],
});
