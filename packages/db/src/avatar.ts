/** The index of each color is part of the saved 16 × 16 format. Zero erases a pixel. */
export const avatarPalette = [
  'transparent', '#20211f', '#f2f0e9', '#686a64', '#397354', '#9ed8b4', '#365e83', '#a9cfff',
  '#a33d36', '#ffb4a9', '#76492e', '#dc915b', '#f5cc6b', '#76528f', '#cab1ed', '#ffffff',
] as const;

export function isPixelAvatar(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{256}$/i.test(value) && /[^0]/.test(value);
}

export function avatarImage(pixels?: string | null, image?: string | null) {
  if (isPixelAvatar(pixels)) return '/api/avatars/' + pixels.toLowerCase();
  if (!image || image.length > 2048) return null;
  if (image.startsWith('/api/avatars/') && isPixelAvatar(image.slice('/api/avatars/'.length))) return image;
  try { return new URL(image).protocol === 'https:' ? image : null; } catch { return null; }
}
