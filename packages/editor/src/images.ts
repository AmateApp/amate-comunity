const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const storedImage = new RegExp(`^/api/documents/${uuid}/images/${uuid}\\.(png|jpg|webp|gif)$`, 'i');

/** Managed images keep a stable, authenticated URL in Yjs and Markdown. */
export function isImageSource(value: string): boolean {
  if (value.length > 8192 || /[\s\\]/u.test(value) || Array.from(value).some(character => character.charCodeAt(0) <= 31 || character.charCodeAt(0) >= 127 && character.charCodeAt(0) <= 159)) return false;
  if (value === '/brand/icon-512.png' || storedImage.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && Boolean(url.hostname);
  } catch { return false; }
}
