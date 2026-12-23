import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors';

const state = vi.hoisted(() => ({
  session: { user: { id: 'current-user' } } as { user: { id: string } } | null,
  leaveWorkspace: vi.fn().mockResolvedValue({ success: true }),
  deleteWorkspace: vi.fn().mockResolvedValue({ success: true }),
  deleteAccount: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/lib/auth', () => ({ appUrl: 'http://localhost:3000', getAuth: () => ({ api: { getSession: async () => state.session } }) }));
vi.mock('@/lib/service', () => ({ service: state }));
vi.mock('@/lib/account-emails', () => ({ listInvitations: vi.fn(), cancelInvitation: vi.fn() }));
import { POST, DELETE, GET } from '../../app/api/[...path]/route';

const workspaceId = '12345678-1234-4234-8234-123456789abc';
const paths = [
  { path: ['workspaces', workspaceId, 'leave'], method: 'POST', handler: POST, call: state.leaveWorkspace },
  { path: ['workspaces', workspaceId], method: 'DELETE', handler: DELETE, call: state.deleteWorkspace },
  { path: ['account'], method: 'DELETE', handler: DELETE, call: state.deleteAccount },
];
function request(path: string[], method: string, body: unknown = { confirmation: 'Mi espacio' }, origin = 'http://localhost:3000') {
  return new Request(`http://localhost:3000/api/${path.join('/')}`, { method, headers: { origin, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
}
beforeEach(() => { vi.clearAllMocks(); state.session = { user: { id: 'current-user' } }; });

describe('account lifecycle REST boundary', () => {
  it('requires same-origin JSON and a real auth session before every destructive action', async () => {
    for (const entry of paths) {
      const context = { params: Promise.resolve({ path: entry.path }) };
      expect((await entry.handler(request(entry.path, entry.method, {}, 'https://untrusted.test'), context)).status).toBe(403);
      state.session = null;
      expect((await entry.handler(request(entry.path, entry.method), context)).status).toBe(401);
      state.session = { user: { id: 'current-user' } };
      const withoutJson = new Request(`http://localhost:3000/api/${entry.path.join('/')}`, { method: entry.method, headers: { origin: 'http://localhost:3000' } });
      expect((await entry.handler(withoutJson, context)).status).toBe(415);
      expect(entry.call).not.toHaveBeenCalled();
    }
  });

  it('validates written confirmation and forwards only the session actor', async () => {
    for (const entry of paths) {
      const context = { params: Promise.resolve({ path: entry.path }) };
      expect((await entry.handler(request(entry.path, entry.method, {}), context)).status).toBe(400);
      expect((await entry.handler(request(entry.path, entry.method, { confirmation: 'Mi espacio', userId: 'another-user' }), context)).status).toBe(400);
      expect(entry.call).not.toHaveBeenCalled();
      const response = await entry.handler(request(entry.path, entry.method), context);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(entry.call).toHaveBeenCalledWith({ userId: 'current-user' }, ...(entry.path[0] === 'account' ? [] : [workspaceId]), 'Mi espacio');
    }
  });

  it('preserves permission and name-conflict errors, and rejects unexpected methods', async () => {
    state.deleteWorkspace.mockRejectedValueOnce(new AppError('forbidden', 'Solo un administrador puede eliminar este espacio.', 403));
    const context = { params: Promise.resolve({ path: ['workspaces', workspaceId] }) };
    expect((await DELETE(request(['workspaces', workspaceId], 'DELETE'), context)).status).toBe(403);
    state.deleteAccount.mockRejectedValueOnce(new AppError('confirmation_mismatch', 'El nombre cambió.', 400));
    const response = await DELETE(request(['account'], 'DELETE'), { params: Promise.resolve({ path: ['account'] }) });
    expect(await response.json()).toMatchObject({ error: { code: 'confirmation_mismatch' } });
    expect((await GET(request(['account'], 'GET'), { params: Promise.resolve({ path: ['account'] }) })).status).toBe(405);
  });
});
