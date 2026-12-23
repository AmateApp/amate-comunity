import { build, version } from 'esbuild';
import { createRequire } from 'node:module';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { APP_ENGINE, APP_ASSETS, APP_LAYOUT_UTILITIES, APP_UI_MODULES } from '@amate/editor/application';

const require = createRequire(import.meta.url);
const dir = resolve('public/.' + APP_ASSETS);
await mkdir(dir, { recursive: true });
for (const [pkg, pin] of Object.entries({ ...APP_ENGINE.catalog, 'esbuild-wasm': version })) {
  if (require(pkg + '/package.json').version !== pin || 'esbuild@' + version !== APP_ENGINE.compiler) throw new Error('Versión del motor incompatible: ' + pkg);
}
const reactEntry = 'export * as react from "react"; export * as jsx from "react/jsx-runtime"; export * as dom from "react-dom/client";';
const uiPath = 'src/lib/applications/shadcn/v1';
const components = Object.keys(APP_UI_MODULES);
const uiEntry = components.map((name, index) => `import * as part${index} from "./${uiPath}/${name}";`).join('\n') +
  'export const ui = {' + components.map((name, index) => JSON.stringify(name) + ':part' + index).join(',') + '};';
function libraries(file: string, contents: string) {
  return build({ stdin: { contents, resolveDir: resolve('.') }, globalName: 'AmateLibraries', outfile: dir + '/' + file,
    format: 'iife', bundle: true, minify: true, metafile: true, define: { 'process.env.NODE_ENV': '"production"' } });
}
const [uiBuild] = await Promise.all([
  libraries('shadcn-v1.js', reactEntry + uiEntry),
  libraries('react.js', reactEntry),
  build({ entryPoints: ['src/lib/applications/compiler-worker.ts'], outfile: dir + '/worker.js', bundle: true, minify: true, platform: 'browser' }),
  copyFile(require.resolve('esbuild-wasm/esbuild.wasm'), dir + '/esbuild.wasm'),
]);
const theme = resolve(uiPath, 'theme.css');
// Only registry sources and the public utility list contribute classes to the distributed sheet.
const themeSource = await readFile(theme, 'utf8') + '\n@source inline("' + APP_LAYOUT_UTILITIES.join(' ') + '");';
const sheet = await postcss([tailwind({ base: resolve(uiPath), optimize: true })]).process(themeSource, { from: theme });
await writeFile(dir + '/shadcn-v1.css', sheet.css);
const runtimeRequire = createRequire(require.resolve('@amate/app-runtime/origins'));
const licenses = await Promise.all(['esbuild-wasm','@babel/parser','react','react-dom','scheduler','zod','tldts','tldts-core'].map(async pkg => {
  const resolver = pkg === 'scheduler' ? createRequire(require.resolve('react-dom')) : pkg.startsWith('tldts') ? runtimeRequire : require;
  const packageRequire = pkg === 'tldts-core' ? createRequire(resolver.resolve('tldts')) : resolver;
  return pkg + '\n' + await readFile(resolve(dirname(packageRequire.resolve(pkg + '/package.json')), pkg === 'esbuild-wasm' ? 'LICENSE.md' : 'LICENSE'), 'utf8');
}));
licenses.push('Go\n' + await readFile(new URL('./licenses/Go-BSD.txt', import.meta.url), 'utf8'));
licenses.push('shadcn/ui\n' + await readFile(resolve(uiPath, 'LICENSE.txt'), 'utf8'));
// Include each actual bundled primitive and its transitive notices, including separate pnpm versions.
const packageRoots = new Set<string>([dirname(require.resolve('tailwindcss/package.json'))]);
for (const file of Object.keys(uiBuild.metafile.inputs)) {
  const root = resolve(file).match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
  if (root) packageRoots.add(root);
}
for (const root of [...packageRoots].sort()) {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const notices = (await readdir(root)).filter(name => /^(?:licen[sc]e|notice)(?:$|[.-])/i.test(name));
  if (!notices.length) throw new Error('Falta el aviso de licencia de ' + pkg.name);
  for (const name of notices) licenses.push(pkg.name + '@' + pkg.version + '\n' + await readFile(resolve(root, name), 'utf8'));
}
await writeFile(dir + '/LICENSES.txt', licenses.join('\n\n'));
