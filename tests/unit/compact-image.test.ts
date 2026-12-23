import { afterEach, expect, it, vi } from 'vitest';
import { compactImage } from '../../apps/web/src/components/editor/compact-image';

afterEach(() => vi.unstubAllGlobals());

it('reduces large photos on the client, preserves the aspect ratio and keeps the smaller result', async () => {
  const close = vi.fn();
  const drawImage = vi.fn();
  const file = new File([new Uint8Array(300000)], 'photo.jpg', { type: 'image/jpeg' });
  let encoded = 150000;
  vi.stubGlobal('createImageBitmap', async () => ({ width: 5120, height: 2048, close }));
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage }),
    toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob([new Uint8Array(encoded)], { type })),
  }) });
  const optimized = await compactImage(file);
  expect(optimized).toMatchObject({ name: 'photo.webp', type: 'image/webp', size: encoded });
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2560, 1024);
  encoded = 299999;
  expect(await compactImage(file)).toBe(file);
  expect(close).toHaveBeenCalledTimes(2);
});

it('leaves animated images and small files untouched', async () => {
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  for (const type of ['image/gif', 'image/png', 'image/webp', 'image/jpeg']) {
    const bytes = new Uint8Array(type === 'image/jpeg' ? 1024 : 300000);
    bytes.set(new TextEncoder().encode('acTL'), 12);
    const file = new File([bytes], 'image', { type });
    expect(await compactImage(file)).toBe(file);
  }
  expect(decode).not.toHaveBeenCalled();
});
