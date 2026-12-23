import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors';
const state = vi.hoisted(() => ({
  session: { user: { id: 'session-user' } } as { user: { id: string } } | null,
  list: vi.fn(), read: vi.fn(), create: vi.fn(), edit: vi.fn(), remove: vi.fn(), react: vi.fn(), mentionTargets: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ appUrl: 'http://localhost:3000', getAuth: () => ({ api: { getSession: async () => state.session } }) }));
vi.mock('@/lib/comments', () => ({ comments: state }));
import { GET, POST, PATCH, DELETE } from '../../app/api/[...path]/route';
const documentId = '12345678-1234-4234-8234-123456789abc';
const commentId = '22345678-1234-4234-8234-123456789abc';
const actor = { userId: 'session-user' };
function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', tail: string[], data?: unknown, query = '', origin = 'http://localhost:3000') {
  const path = ['documents', documentId, 'comments', ...tail];
  return { GET, POST, PATCH, DELETE }[method](new Request(`http://localhost:3000/api/${path.join('/')}${query}`, {
    method, ...(method === 'GET' ? {} : { headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) }),
  }), { params: Promise.resolve({ path }) });
}
beforeEach(() => { vi.resetAllMocks(); state.session = { user: { id: 'session-user' } }; state.list.mockResolvedValue({ items: [], nextCursor: null, total: 0 }); state.create.mockResolvedValue({ id: commentId }); });
describe('comment REST authentication boundary', () => {
  it('requires a session before reading, mentioning or mutating', async () => {
    state.session = null;
    for (const response of [await call('GET', []), await call('GET', ['mentions']), await call('POST', [], { id: commentId, body: 'Hola' }), await call('DELETE', [commentId])]) expect(response.status).toBe(401);
    expect(state.list).not.toHaveBeenCalled(); expect(state.create).not.toHaveBeenCalled();
  });
  it('uses only the session actor and prevents caching, including mention directories', async () => {
    const list = await call('GET', [], undefined, `?rootId=${commentId}&cursor=23&limit=10&agentClientId=forged`);
    expect(list.status).toBe(200); expect(list.headers.get('cache-control')).toBe('private, no-store');
    expect(state.list).toHaveBeenCalledWith(actor, documentId, { rootId: commentId, cursor: '23', limit: '10' });
    const input = { id: commentId, body: 'Hola', mentions: [] };
    expect((await call('POST', [], input, '?userId=forged')).status).toBe(200);
    expect(state.create).toHaveBeenCalledWith(actor, documentId, input);
    const directory = await call('GET', ['mentions'], undefined, '?q=Codex');
    expect(directory.headers.get('cache-control')).toBe('private, no-store');
    expect(state.mentionTargets).toHaveBeenCalledWith(actor, documentId, 'Codex');
  });
  it('checks origin on every mutation, validates IDs and preserves authorization failures', async () => {
    for (const method of ['POST', 'PATCH', 'DELETE'] as const) expect((await call(method, [commentId], {}, '', 'https://other.example')).status).toBe(403);
    expect((await call('GET', ['not-a-uuid'])).status).toBe(400);
    state.read.mockRejectedValueOnce(new AppError('not_found', 'No se encontró el comentario.', 404));
    const response = await call('GET', [commentId]);
    expect(response.status).toBe(404); expect(await response.json()).toMatchObject({ error: { code: 'not_found' } });
  });
});
