import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors';

const state = vi.hoisted(() => ({
  session: { user: { id: 'person' } } as { user: { id: string } } | null,
  directory: vi.fn().mockResolvedValue('images/workspace/document'),
  upload: vi.fn().mockResolvedValue({ src: '/api/documents/image.png' }),
  load: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/auth', () => ({ appUrl: 'http://localhost:3000', getAuth: () => ({ api: { getSession: async () => state.session } }) }));
vi.mock('@/lib/service', () => ({ service: { imageDirectory: state.directory, uploadImage: state.upload } }));
vi.mock('@/lib/image-storage', () => ({ loadImage: state.load }));
import { POST } from '../../app/api/documents/[documentId]/images/route';
import { GET } from '../../app/api/documents/[documentId]/images/[file]/route';

const documentId = '12345678-1234-4234-8234-123456789abc';
const file = '12345678-1234-4234-8234-123456789def.png';
const params = { params: Promise.resolve({ documentId, file }) };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1cAAAAASUVORK5CYII=', 'base64');
function uploadRequest(origin = 'http://localhost:3000') {
  const body = new FormData(); body.set('file', new File([png], 'photo.png', { type: 'image/png' }));
  return new Request(`${origin}/api/documents/${documentId}/images`, { method: 'POST', headers: { Origin: origin }, body });
}
beforeEach(() => { vi.clearAllMocks(); state.session = { user: { id: 'person' } }; state.directory.mockResolvedValue('images/workspace/document'); state.load.mockResolvedValue(null); });

describe('authenticated image HTTP routes', () => {
  it('requires the same origin and a session before processing uploaded files', async () => {
    expect((await POST(uploadRequest('https://untrusted.test'), params)).status).toBe(403);
    state.session = null;
    expect((await POST(uploadRequest(), params)).status).toBe(401);
    expect(state.directory).not.toHaveBeenCalled(); expect(state.upload).not.toHaveBeenCalled();
  });

  it('checks editor access before reading multipart bodies and forwards only the file bytes', async () => {
    state.directory.mockRejectedValueOnce(new AppError('forbidden', 'Sin permiso.', 403));
    expect((await POST(uploadRequest(), params)).status).toBe(403);
    expect(state.upload).not.toHaveBeenCalled();
    const response = await POST(uploadRequest(), params);
    expect(response.status).toBe(201);
    expect(state.directory).toHaveBeenLastCalledWith({ userId: 'person' }, documentId, 'editor');
    expect(state.upload).toHaveBeenCalledWith({ userId: 'person' }, documentId, Uint8Array.from(png), 'image/png');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('requires current access on every image read and never publicly caches private content', async () => {
    const request = new Request('http://localhost:3000/image');
    state.session = null;
    expect((await GET(request, params)).status).toBe(401);
    expect(state.load).not.toHaveBeenCalled();
    state.session = { user: { id: 'person' } };
    state.directory.mockRejectedValueOnce(new AppError('not_found', 'No encontrado.', 404));
    expect((await GET(request, params)).status).toBe(404);
    expect(state.load).not.toHaveBeenCalled();
    state.load.mockResolvedValueOnce({ statusCode: 200, stream: new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.from(png)); controller.close(); } }), blob: { contentType: 'image/png' } });
    const response = await GET(request, params);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(state.load).toHaveBeenCalledWith(`images/workspace/document/${file}`);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  });

  it('rejects path traversal and returns a missing-image response', async () => {
    const request = new Request('http://localhost:3000/image');
    expect((await GET(request, { params: Promise.resolve({ documentId, file: '../secret' }) })).status).toBe(404);
    expect(state.load).not.toHaveBeenCalled();
    expect((await GET(request, params)).status).toBe(404);
  });
});
