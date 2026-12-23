import { avatarPalette, isPixelAvatar } from '@amate/db/avatar';

/** Self-contained, immutable image. It has no account identifier and reads no private data. */
export async function GET(_request: Request, { params }: { params: Promise<{ drawing: string }> }) {
  const { drawing } = await params;
  if (!isPixelAvatar(drawing)) return new Response(null, { status: 404 });
  const paths = avatarPalette.map(() => '');
  for (let i = 0; i < drawing.length; i++) {
    const color = parseInt(drawing[i], 16);
    if (color) paths[color] += `M${i % 16} ${Math.floor(i / 16)}h1v1h-1z`;
  }
  const art = paths.map((path, index) => path ? `<path fill="${avatarPalette[index]}" d="${path}"/>` : '').join('');
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">${art}</svg>`, {
    headers: {
      'Content-Type': 'image/svg+xml',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
