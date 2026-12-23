import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { verifyToken, verifyPermissionInvalidationToken } from '../src/auth';

const secret = crypto.randomUUID();
async function token(overrides: Record<string, unknown> = {}, audience = 'amate-collab', lifetime = '60s') {
  return new SignJWT({ documentId: 'document-a', workspaceId: 'workspace-a', role: 'editor', name: 'Ana', ...overrides })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('user-a').setAudience(audience)
    .setIssuedAt().setExpirationTime(lifetime).sign(new TextEncoder().encode(secret));
}
async function permissionsToken(audience = 'amate-permissions', issuer = 'amate-web', lifetime = '60s') {
  return new SignJWT({ workspaceId: 'workspace-a' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('user-a').setAudience(audience).setIssuer(issuer)
    .setIssuedAt().setExpirationTime(lifetime).sign(new TextEncoder().encode(secret));
}

afterEach(() => vi.unstubAllEnvs());
describe('collaboration token boundaries', () => {
  it('accepts only the addressed document and extracts the authenticated identity', async () => {
    vi.stubEnv('COLLABORATION_SECRET', secret);
    const identity = await verifyToken(await token(), 'document-a');
    expect(identity).toMatchObject({ userId: 'user-a', workspaceId: 'workspace-a', documentId: 'document-a', role: 'editor', name: 'Ana' });
    await expect(verifyToken(await token(), 'document-b')).rejects.toMatchObject({ status: 401 });
  });
  it('rejects wrong audiences, expired or long-lived tokens and malformed roles', async () => {
    vi.stubEnv('COLLABORATION_SECRET', secret);
    await expect(verifyToken(await token({}, 'another-service'), 'document-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyToken(await token({}, 'amate-collab', '-1s'), 'document-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyToken(await token({}, 'amate-collab', '1h'), 'document-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyToken(await token({ role: 'owner' }), 'document-a')).rejects.toMatchObject({ status: 401 });
  });
  it('rejects a token signed with another secret', async () => {
    const signed = await token();
    vi.stubEnv('COLLABORATION_SECRET', 'a-different-secret-with-more-than-32-characters');
    await expect(verifyToken(signed, 'document-a')).rejects.toMatchObject({ status: 401 });
  });
  it('accepts a signed MCP client claim while rejecting malformed agent identities', async () => {
    vi.stubEnv('COLLABORATION_SECRET', secret);
    const identity = await verifyToken(await token({ agentClientId: 'registered-codex-client' }), 'document-a');
    expect(identity).toMatchObject({ userId: 'user-a', agentClientId: 'registered-codex-client' });
    const human = await verifyToken(await token(), 'document-a');
    expect(human.agentClientId).toBeUndefined();
    for (const agentClientId of ['', 123, null]) {
      await expect(verifyToken(await token({ agentClientId }), 'document-a')).rejects.toMatchObject({ status: 401 });
    }
  });
});

describe('server-to-server permission invalidation', () => {
  it('limits the dedicated capability to its workspace and does not require a current membership', async () => {
    vi.stubEnv('COLLABORATION_SECRET', secret);
    const signed = await permissionsToken();
    await expect(verifyPermissionInvalidationToken(signed, 'workspace-a')).resolves.toEqual({ userId: 'user-a' });
    await expect(verifyPermissionInvalidationToken(signed, 'workspace-b')).rejects.toMatchObject({ status: 401 });
    await expect(verifyToken(signed, 'document-a')).rejects.toMatchObject({ status: 401 });
  });
  it('rejects document-session tokens, other issuers and excessive lifetimes', async () => {
    vi.stubEnv('COLLABORATION_SECRET', secret);
    await expect(verifyPermissionInvalidationToken(await token(), 'workspace-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyPermissionInvalidationToken(await permissionsToken('another-service'), 'workspace-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyPermissionInvalidationToken(await permissionsToken('amate-permissions', 'another-issuer'), 'workspace-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyPermissionInvalidationToken(await permissionsToken('amate-permissions', 'amate-web', '61s'), 'workspace-a')).rejects.toMatchObject({ status: 401 });
    await expect(verifyPermissionInvalidationToken(await permissionsToken('amate-permissions', 'amate-web', '-1s'), 'workspace-a')).rejects.toMatchObject({ status: 401 });
  });
});
