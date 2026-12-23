import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors';

const state = vi.hoisted(() => ({
  session: { user: { id: 'session-user' } } as { user: { id: string } } | null,
  listBlockEditors: vi.fn(),
  readBlockEdit: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ appUrl: 'http://localhost:3000', getAuth: () => ({ api: { getSession: async () => state.session } }) }));
vi.mock('@/lib/service', () => ({ service: state }));
vi.mock('@/lib/account-emails', () => ({ listInvitations: vi.fn(), cancelInvitation: vi.fn() }));
import { GET } from '../../app/api/[...path]/route';

const documentId = '12345678-1234-4234-8234-123456789abc';
const changeId = '22345678-1234-4234-8234-123456789abc';
function read(path: string[], query = '') {
  return GET(new Request(`http://localhost:3000/api/${path.join('/')}${query}`), { params: Promise.resolve({ path }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  state.session = { user: { id: 'session-user' } };
  state.listBlockEditors.mockResolvedValue({ blocks: [] });
  state.readBlockEdit.mockResolvedValue({ id: changeId, blockId: 'block-a', beforeMarkdown: 'Antes', afterMarkdown: 'Después' });
});

describe('block editor REST boundary', () => {
  it('requires a session for both summaries and change previews', async () => {
    state.session = null;
    expect((await read(['documents', documentId, 'block-editors'])).status).toBe(401);
    expect((await read(['documents', documentId, 'block-edits', changeId])).status).toBe(401);
    expect(state.listBlockEditors).not.toHaveBeenCalled();
    expect(state.readBlockEdit).not.toHaveBeenCalled();
  });

  it('uses only the session identity and prevents caching of author names and content', async () => {
    const summary = await read(['documents', documentId, 'block-editors'], '?userId=forged-user&agentClientId=forged-agent');
    expect(summary.status).toBe(200);
    expect(summary.headers.get('cache-control')).toBe('private, no-store');
    expect(await summary.json()).toEqual({ blocks: [] });
    expect(state.listBlockEditors).toHaveBeenCalledExactlyOnceWith({ userId: 'session-user' }, documentId);

    const detail = await read(['documents', documentId, 'block-edits', changeId]);
    expect(detail.status).toBe(200);
    expect(detail.headers.get('cache-control')).toBe('private, no-store');
    expect(state.readBlockEdit).toHaveBeenCalledExactlyOnceWith({ userId: 'session-user' }, documentId, changeId);
  });

  it('validates resource IDs and preserves current-access errors from the service', async () => {
    expect((await read(['documents', 'invalid', 'block-editors'])).status).toBe(400);
    expect((await read(['documents', documentId, 'block-edits', 'invalid'])).status).toBe(400);
    expect(state.listBlockEditors).not.toHaveBeenCalled();
    expect(state.readBlockEdit).not.toHaveBeenCalled();

    state.listBlockEditors.mockRejectedValueOnce(new AppError('not_found', 'No se encontró el documento.', 404));
    expect((await read(['documents', documentId, 'block-editors'])).status).toBe(404);
    state.readBlockEdit.mockRejectedValueOnce(new AppError('not_found', 'No se encontró el cambio.', 404));
    const response = await read(['documents', documentId, 'block-edits', changeId]);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'not_found' } });
  });
});
