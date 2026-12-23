import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const kit = new URL('../brand/amate/', import.meta.url);
const web = new URL('../apps/web/', import.meta.url);
const assets = new URL('public/brand/', web);
const master = (name: string) => new URL(name, kit);

for (const name of ['manrope_OFL.txt', 'jetbrains-mono_OFL.txt']) {
  await copyFile(master('LICENCIAS/' + name), new URL('fonts/' + name, assets));
}

const tokens = await readFile(master('amate_tokens.css'), 'utf8');
const darkRule = tokens.match(/\[data-theme="dark"\]\s*\{([^}]+)\}/)?.[1];
if (!darkRule) throw new Error('Falta la paleta oscura de Amate.');
function colors(rule: string) {
  return Object.fromEntries(Array.from(rule.matchAll(/--amate-([\w-]+):\s*(#[\da-f]{6});/gi), ([, key, value]) => [key, value]));
}
const light = colors(tokens.slice(0, tokens.indexOf('[data-theme')));
const dark = { ...light, ...colors(darkRule) };
await writeFile(new URL('src/lib/amate-colors.json', web), JSON.stringify({ light, dark }, null, 2) + '\n');
await writeFile(new URL('amate-tokens.css', assets), tokens +
  '\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {' + darkRule + '  }\n}\n');
const offline = new URL('public/offline.html', web);
const offlineHtml = await readFile(offline, 'utf8');
await writeFile(offline, offlineHtml.replace(
  /(<meta name="theme-color" media="\(prefers-color-scheme: (light|dark)\)" content=")#[\da-f]{6}/gi,
  (_, tag: string, mode: string) => tag + (mode === 'light' ? light.background : dark.background),
));

const horizontal = await readFile(master('SVG/amate_horizontal_carbon.svg'), 'utf8');
const groups = horizontal.match(/<g\b[^>]*>[\s\S]*?<\/g>/g);
if (groups?.length !== 2 || !groups.every(group => group.includes(`fill="${light.brand}"`))) {
  throw new Error('La firma maestra debe contener el símbolo y las letras en Carbón.');
}
const [symbol, lettering] = groups;
function svg(width: number, height: number, content: string, viewBox = `0 0 ${width} ${height}`) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}" role="img"><title>Amate</title>${content}</svg>\n`;
}
function ink(art: string, color: string) { return art.replaceAll(`fill="${light.brand}"`, `fill="${color}"`); }
function rasterize(art: string, width: number) {
  const originalWidth = Number(art.match(/<svg\b[^>]*\bwidth="([\d.]+)"/)?.[1]);
  return sharp(Buffer.from(art), { density: Math.ceil(72 * width / originalWidth) }).resize(width);
}
async function exportKit(name: string, art: string, width: number) {
  // Keep the supplied SVG byte-for-byte as the source for every export.
  if (name !== 'amate_horizontal_carbon') await writeFile(master(`SVG/${name}.svg`), art);
  await rasterize(art, width).png().toFile(fileURLToPath(master(`PNG/${name}.png`)));
}

// The vertical lockup uses the relative scale and spacing of the guide, page 2.
const vertical = svg(216, 216, `<g transform="translate(48 0)">${symbol}</g><g transform="translate(-76 145) scale(.625)">${lettering}</g>`);
const mark = svg(120, 120, symbol);
for (const [name, art, width] of [
  ['amate_horizontal', horizontal, 1820], ['amate_vertical', vertical, 864], ['amate_simbolo', mark, 960],
] as const) {
  for (const [suffix, color] of [['', light.brand], ['_carbon', light.brand], ['_blanco', light.surface], ['_oscuro', dark.brand]]) {
    await exportKit(name + suffix, ink(art, color), width);
  }
}
await exportKit('amate_logotipo', svg(320, 96, lettering, '134 12 320 96'), 1280);

// 27 units of clear space (half a circle diameter) around the visible 98-unit mark.
function tile(foreground: string, background: string) {
  return svg(152, 152, `<rect x="-16" y="-16" width="152" height="152" fill="${background}"/>${ink(symbol, foreground)}`, '-16 -16 152 152');
}
const appIcon = tile(light.brand, light.background);
await exportKit('amate_icono_app', appIcon, 1024);
await exportKit('amate_icono_app_oscuro', tile(dark.brand, dark.background), 1024);
await copyFile(master('SVG/amate_horizontal_carbon.svg'), new URL('amate_horizontal.svg', assets));
await copyFile(master('SVG/amate_horizontal_oscuro.svg'), new URL('amate_horizontal_oscuro.svg', assets));
await copyFile(master('SVG/amate_simbolo.svg'), new URL('logo.svg', assets));
for (const name of ['amate-agent-carbon.svg', 'amate-agent-papel.svg']) {
  await copyFile(master('SVG/' + name), new URL(name, assets));
}
await sharp({ create: { width: 1200, height: 630, channels: 3, background: light.background } })
  .composite([{ input: await rasterize(horizontal, 720).png().toBuffer(), gravity: 'centre' }])
  .png().toFile(fileURLToPath(new URL('invitation.png', assets)));
await rasterize(horizontal, 455).png().toFile(fileURLToPath(new URL('amate_horizontal.png', assets)));
await rasterize(ink(horizontal, dark.brand), 455).png().toFile(fileURLToPath(new URL('amate_horizontal_oscuro.png', assets)));
for (const size of [192, 512]) {
  await rasterize(appIcon, size).png().toFile(fileURLToPath(new URL(`icon-${size}.png`, assets)));
}
await copyFile(new URL('icon-512.png', assets), new URL('src/app/apple-icon.png', web));
// Older welcome documents link directly to this image.
await rasterize(appIcon, 512).jpeg().toFile(fileURLToPath(new URL('logo.jpg', assets)));

// The small optical cut keeps the ring and gap open on the 16 px pixel grid.
const smallMark = '<circle cx="5" cy="11" r="3.5"/><circle cx="11" cy="5" r="2.875" fill="none" stroke="currentColor" stroke-width="1.25"/>';
function favicon(color: string, adaptive = false) {
  const styles = `svg{color:${color}}` + (adaptive ? `@media(prefers-color-scheme:dark){svg{color:${dark.brand}}}` : '');
  return svg(16, 16, `<style>${styles}</style><g fill="currentColor">${smallMark}</g>`);
}
await writeFile(master('SVG/amate_favicon.svg'), favicon(light.brand));
await writeFile(master('SVG/amate_favicon_oscuro.svg'), favicon(dark.brand));
await writeFile(new URL('src/app/icon.svg', web), favicon(light.brand, true));

// ICO has no theme selector. An opaque Paper tile keeps each frame legible.
const sizes = [256, 48, 32, 16];
const frames = await Promise.all(sizes.map(async size => {
  const art = size === 16 ? favicon(light.brand) : mark;
  const png = await rasterize(art, size).png().toBuffer();
  if (size !== 256) await writeFile(master(`PNG/amate_favicon_${size}.png`), png);
  return sharp(png).flatten({ background: light.background }).ensureAlpha().png().toBuffer();
}));
const directory = Buffer.alloc(6 + frames.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(frames.length, 4);
let offset = directory.length;
for (const [index, frame] of frames.entries()) {
  const entry = 6 + index * 16;
  directory.writeUInt8(sizes[index] === 256 ? 0 : sizes[index], entry);
  directory.writeUInt8(sizes[index] === 256 ? 0 : sizes[index], entry + 1);
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(frame.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += frame.length;
}
await writeFile(new URL('src/app/favicon.ico', web), Buffer.concat([directory, ...frames]));
console.info('Identidad de Amate regenerada desde brand/amate.');
