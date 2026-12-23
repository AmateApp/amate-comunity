import { readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { createHash } from 'node:crypto';

const source = new URL('../src/lib/offline/', import.meta.url);
const publicRoot = new URL('../public/', import.meta.url);
const target = new URL('offline/', publicRoot);
// Older local installations generated this archive in the public asset directory.
await rm(new URL('amate-source.tar.gz', publicRoot), { force: true });
await mkdir(target, { recursive: true });
for (const name of ['app-name', 'storage', 'reader']) {
  const code = await readFile(new URL(`${name}.ts`, name === 'app-name' ? new URL('../', source) : source), 'utf8');
  const { outputText } = transpileModule(code.replace('../app-name', './app-name.js'), { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ESNext, removeComments: true } });
  await writeFile(new URL(`${name}.js`, target), outputText);
}
const hash = createHash('sha256');
const core = [
  '/offline.html', '/offline/offline.css', '/offline/reader.js', '/offline/storage.js', '/offline/app-name.js',
  '/brand/amate.css', '/brand/amate-tokens.css', '/brand/amate_horizontal.svg', '/brand/amate_horizontal_oscuro.svg',
  '/brand/fonts/manrope.woff2', '/brand/fonts/jetbrains-mono-400.woff2', '/icon.svg',
];
for (const path of core) {
  const file = path === '/icon.svg' ? new URL('../src/app/icon.svg', import.meta.url) : new URL(path.slice(1), publicRoot);
  hash.update(path).update(await readFile(file));
}
const worker = (await readFile(new URL('service-worker.js', source), 'utf8'))
  .replace("'__OFFLINE_CORE__'", JSON.stringify(core))
  .replace('__OFFLINE_VERSION__', hash.digest('hex').slice(0, 16));
await writeFile(new URL('sw.js', publicRoot), worker);
