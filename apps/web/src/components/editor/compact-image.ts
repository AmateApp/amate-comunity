// Skip animations and small assets. Never upload a larger re-encoded file.
export async function compactImage(file: File) {
  if (file.size < 256 * 1024 || !['image/jpeg', 'image/png'].includes(file.type) ||
      typeof createImageBitmap === 'undefined') return file;
  let bitmap: ImageBitmap | undefined;
  try {
    if (file.type === 'image/png') {
      // acTL must precede IDAT in APNG. Leave unfamiliar chunk layouts untouched.
      const header = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
      const chunks = new DataView(header.buffer);
      for (let i = 8; ; ) {
        if (i + 8 > header.length) return file;
        const tag = chunks.getUint32(i + 4);
        if (tag === 0x6163544c) return file;
        if (tag === 0x49444154) break;
        i += 12 + chunks.getUint32(i);
      }
    }
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .88));
    if (!blob?.size || blob.type !== 'image/webp' || blob.size >= file.size * .9) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.webp', { type: blob.type });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}
