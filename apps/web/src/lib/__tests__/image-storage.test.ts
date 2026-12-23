import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const blob = vi.hoisted(() => ({ put: vi.fn().mockResolvedValue({}), get: vi.fn().mockResolvedValue(null), list: vi.fn(), del: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@vercel/blob', async importActual => ({ ...await importActual<typeof import('@vercel/blob')>(), ...blob }));
import { BlobNotFoundError } from '@vercel/blob';
import { loadImage, storeImage, listImageAssets, deleteImageAssets } from '../image-storage';
import { MAX_IMAGE_BYTES } from '../image-policy';

const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1cAAAAASUVORK5CYII=', 'base64'));
const documentId = '12345678-1234-1234-1234-123456789abc';
const directory = `images/12345678-1234-1234-1234-123456789def/${documentId}`;
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'test-only-transport-is-mocked'); });
afterEach(() => vi.unstubAllEnvs());

describe('private Blob integration', () => {
  it('uses a server-generated scoped name and private access without exposing Blob URLs or tokens', async () => {
    const result = await storeImage(directory, documentId, bytes, 'image/png');
    expect(result.src).toMatch(new RegExp(`^/api/documents/${documentId}/images/[0-9a-f-]{36}\\.png$`));
    expect(blob.put).toHaveBeenCalledWith(`${directory}/${result.src.split('/').at(-1)}`, Buffer.from(bytes), expect.objectContaining({ access: 'private', contentType: 'image/png', addRandomSuffix: false, allowOverwrite: false }));
    expect(Object.keys(result)).toEqual(['src']);
  });

  it('rejects MIME mismatches, arbitrary content and oversized images before storage', async () => {
    await expect(storeImage(directory, documentId, bytes, 'image/jpeg')).rejects.toMatchObject({ status: 415 });
    await expect(storeImage(directory, documentId, new TextEncoder().encode('<svg></svg>'), 'image/png')).rejects.toMatchObject({ status: 415 });
    await expect(storeImage(directory, documentId, new Uint8Array(MAX_IMAGE_BYTES + 1), 'image/png')).rejects.toMatchObject({ status: 413 });
    expect(blob.put).not.toHaveBeenCalled();
  });

  it('reports missing configuration and requests private objects by scoped pathname', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', ''); vi.stubEnv('BLOB_STORE_ID', '');
    await expect(storeImage(directory, documentId, bytes, 'image/png')).rejects.toMatchObject({ status: 503 });
    expect(blob.put).not.toHaveBeenCalled();
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'test-only');
    await loadImage(`${directory}/photo.png`);
    expect(blob.get).toHaveBeenCalledWith(`${directory}/photo.png`, { access: 'private' });
  });

  it('passes the page size, continuation and timeout to Blob', async () => {
    const signal = AbortSignal.timeout(1000);
    await listImageAssets(directory + '/', 'next-page', 128, signal);
    expect(blob.list).toHaveBeenCalledWith({ prefix: directory + '/', cursor: 'next-page', limit: 128, abortSignal: signal });
  });

  it('accepts a confirmed missing object and propagates an uncertain delete', async () => {
    const paths = [directory + '/photo.png'];
    blob.del.mockRejectedValueOnce(new BlobNotFoundError());
    await expect(deleteImageAssets(paths)).resolves.toBeUndefined();
    blob.del.mockRejectedValueOnce(new Error('timeout'));
    await expect(deleteImageAssets(paths)).rejects.toThrow('timeout');
  });
});
