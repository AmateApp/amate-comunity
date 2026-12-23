import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validConnectOrigin } from '../connect-origin';
import { communitySettings } from '../community';
import { gatewayModels } from '../scriba/model';
import { gatewayReady } from '../scriba/preferences';

describe('Amate Community', () => {
  beforeEach(() => {
    vi.stubEnv('AMATE_EDITION', 'community');
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3180');
    vi.stubEnv('AMATE_MAIL_PORT', '9125');
    vi.stubEnv('AMATE_MODE', 'development');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('shows only the local inbox and keeps registration open on localhost', () => {
    expect(communitySettings()).toEqual({ database: 'postgres', provider: 'local', inviteOnly: false, mailbox: 'http://127.0.0.1:9125' });
    vi.stubEnv('AMATE_MODE', 'production');
    vi.stubEnv('SMTP_URL', 'smtp://mail:1025');
    expect(communitySettings()?.mailbox).toBeNull();
    vi.stubEnv('AMATE_EDITION', 'cloud');
    expect(communitySettings()?.provider).toBe('local');
  });

  it.each(['lan', 'cloudflare', 'tailscale', 'proxy'])('requires an invitation and hides Mailpit with %s', provider => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://docs.example.org');
    vi.stubEnv('AMATE_CONNECT_PROVIDER', provider);
    expect(communitySettings()).toEqual({ database: 'postgres', provider, inviteOnly: true, mailbox: null });
  });

  it('only constructs commands for a canonical HTTPS origin and a supported provider', () => {
    expect(validConnectOrigin('lan', 'https://192.168.1.50')).toBe(true);
    for (const address of ['8.8.8.8', '10.0.1.1:443', '192.168.1.300', '192.168.0.1/evil', '127.0.0.1', '10.1.2.03', '10.0.0.1;echo']) {
      expect(validConnectOrigin('lan', 'https://' + address)).toBe(false);
    }
    expect(validConnectOrigin('tailscale', 'https://amate.private.ts.net')).toBe(true);
    expect(validConnectOrigin('cloudflare', 'https://docs.example.org')).toBe(true);
    expect(validConnectOrigin('tailscale', 'https://docs.example.org')).toBe(false);
    expect(validConnectOrigin('proxy && echo', 'https://docs.example.org')).toBe(false);
    for (const origin of ['http://docs.example.org', 'https://a.localhost', 'https://127.0.0.1', 'https://example.org:443',
      'https://user@example.org', 'https://docs.example.org/abc', 'https://docs.example.org?x=1', 'https://docs.example.org;echo x']) {
      expect(validConnectOrigin('proxy', origin)).toBe(false);
    }
  });

  it('keeps managed inference disabled even with inherited keys', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'unused');
    vi.stubEnv('AMBER_MONTHLY_BUDGET_USD', '10');
    expect(gatewayReady()).toBe(false);
    expect(await gatewayModels()).toEqual([]);
  });
});
