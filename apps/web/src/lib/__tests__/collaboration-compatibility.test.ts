import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EDITOR_PROTOCOL_VERSION } from '@amate/editor';
import { assertCollaborationCompatible } from '../collaboration';

const fetchHealth = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchHealth.mockReset();
  vi.stubGlobal('fetch', fetchHealth);
  vi.stubEnv('COLLABORATION_HTTP_URL', 'http://127.0.0.1:1234/');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('collaboration version preflight', () => {
  it('accepts the shared protocol without sending user tokens or document contents', async () => {
    fetchHealth.mockResolvedValueOnce(Response.json({ status: 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION }));
    await expect(assertCollaborationCompatible()).resolves.toBeUndefined();
    expect(fetchHealth).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:1234/health', {
      method: 'GET', signal: expect.any(AbortSignal), cache: 'no-store',
    });
  });

  it.each([
    { status: 'ok' },
    { status: 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION + 1 },
    { status: 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION - 1 },
  ])('rejects a legacy or incompatible server before creating a session: %j', async health => {
    fetchHealth.mockResolvedValueOnce(Response.json(health));
    await expect(assertCollaborationCompatible()).rejects.toMatchObject({ code: 'collaboration_version_mismatch', status: 503, message: expect.stringContaining('Tus cambios locales se conservan') });
  });

  it.each([
    Response.json({ status: 'unavailable', editorProtocol: EDITOR_PROTOCOL_VERSION }, { status: 503 }),
    Response.json({ status: 'ok' }, { status: 503 }),
    Response.json({ status: 'ok' }, { status: 202 }),
    new Response(null, { status: 204 }),
    Response.json({ status: 'unavailable' }),
    Response.json({}),
    Response.json(null),
    new Response('<html>Gateway error</html>', { headers: { 'content-type': 'text/html' } }),
    new Response('{"status":', { headers: { 'content-type': 'application/json' } }),
  ])('does not mistake an unhealthy or malformed response for an old server', async response => {
    fetchHealth.mockResolvedValueOnce(response);
    await expect(assertCollaborationCompatible()).rejects.toMatchObject({ code: 'collaboration_unavailable', status: 503 });
  });

  it.each([
    [new TypeError('fetch failed: private infrastructure detail'), 503],
    [new DOMException('Timed out', 'TimeoutError'), 504],
  ] as const)('keeps transport failures separate and does not expose their internal messages', async (error, status) => {
    fetchHealth.mockRejectedValueOnce(error);
    await expect(assertCollaborationCompatible()).rejects.toMatchObject({ code: 'collaboration_unavailable', status, message: 'No se pudo conectar con el servicio de colaboración. Vuelve a intentarlo.' });
  });

  it.each([408, 504])('recognizes an upstream HTTP %i as a collaboration timeout', async status => {
    fetchHealth.mockResolvedValueOnce(new Response(null, { status }));
    await expect(assertCollaborationCompatible()).rejects.toMatchObject({ code: 'collaboration_unavailable', status: 504 });
  });

  it('fails a missing HTTP endpoint without attempting a request', async () => {
    vi.stubEnv('COLLABORATION_HTTP_URL', '');
    await expect(assertCollaborationCompatible()).rejects.toMatchObject({ code: 'configuration', status: 503 });
    expect(fetchHealth).not.toHaveBeenCalled();
  });
});
