export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
export const IMAGE_FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/i;

/** Inspect the bytes as well as the declared MIME type. SVG/HTML are never served. */
export function imageFormat(bytes: Uint8Array): { contentType: string; extension: string } | null {
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (bytes.length >= 24 && starts(137, 80, 78, 71, 13, 10, 26, 10)) return { contentType: 'image/png', extension: 'png' };
  if (bytes.length >= 4 && starts(255, 216, 255)) return { contentType: 'image/jpeg', extension: 'jpg' };
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (bytes.length >= 10 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return { contentType: 'image/gif', extension: 'gif' };
  if (bytes.length >= 16 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { contentType: 'image/webp', extension: 'webp' };
  return null;
}
