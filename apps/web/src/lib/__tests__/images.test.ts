import { describe, expect, it } from 'vitest';
import { imageFormat, MAX_IMAGE_BYTES } from '../image-policy';
import { readImageUpload } from '../image-http';

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1cAAAAASUVORK5CYII=', 'base64'));

describe('private image upload boundary', () => {
  it('recognizes the allowed binary formats and rejects SVG/HTML and empty data', () => {
    expect(imageFormat(png)).toEqual({ contentType: 'image/png', extension: 'png' });
    expect(imageFormat(Uint8Array.from([255, 216, 255, 224]))?.contentType).toBe('image/jpeg');
    expect(imageFormat(new TextEncoder().encode('GIF89a1234'))?.contentType).toBe('image/gif');
    expect(imageFormat(new TextEncoder().encode('RIFF1234WEBP1234'))?.contentType).toBe('image/webp');
    for (const value of ['', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', '<img onerror="alert(1)">', 'PNG']) {
      expect(imageFormat(new TextEncoder().encode(value))).toBe(null);
    }
  });

  it('reads a real multipart file without trusting the original file name', async () => {
    const form = new FormData(); form.set('file', new File([png], '../../wrong.svg', { type: 'image/png' }));
    const file = await readImageUpload(new Request('http://localhost/upload', { method: 'POST', body: form }));
    expect(file.type).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(png);
  });

  it('rejects missing files, duplicate files and empty images', async () => {
    for (const mode of ['missing', 'duplicate', 'empty']) {
      const form = new FormData();
      if (mode === 'empty') form.set('file', new File([], 'empty.png', { type: 'image/png' }));
      if (mode === 'duplicate') { form.append('file', new File([png], 'one.png')); form.append('file', new File([png], 'two.png')); }
      await expect(readImageUpload(new Request('http://localhost/upload', { method: 'POST', body: form }))).rejects.toMatchObject({ status: mode === 'empty' ? 413 : 400 });
    }
  });

  it('bounds uploads with and without a Content-Length header', async () => {
    const maximum = MAX_IMAGE_BYTES + 64 * 1024;
    const headers = { 'Content-Type': 'multipart/form-data; boundary=test' };
    await expect(readImageUpload(new Request('http://localhost/upload', { method: 'POST', headers: { ...headers, 'Content-Length': String(maximum + 1) }, body: 'x' }))).rejects.toMatchObject({ status: 413 });
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(maximum)); controller.enqueue(new Uint8Array(1)); controller.close(); } });
    const request = new Request('http://localhost/upload', { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit);
    await expect(readImageUpload(request)).rejects.toMatchObject({ status: 413 });
  });
});
