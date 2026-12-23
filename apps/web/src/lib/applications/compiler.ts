import type { build, Loader } from 'esbuild-wasm';
import { parse } from '@babel/parser';
import { APP_UI_MODULES, type AppSource } from '@amate/editor/application';

const modules = new Map([['react','react'], ['react/jsx-runtime','jsx'], ['react-dom/client','dom']]);
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.css'];

const uiModules = new Map(Object.entries(APP_UI_MODULES).map(([name, exports]) => ['@/components/ui/' + name, { name, exports }] as const));
function resolveModule(files: Map<string, string>, withUI: boolean, importer: string, name: string) {
  if (modules.has(name)) return { path: name, namespace: 'catalog' };
  if (withUI && uiModules.has(name)) return { path: name, namespace: 'shadcn' };
  if (!/^(?:\.\.?\/)+[A-Za-z0-9_./-]+$/.test(name)) throw new Error('Importación no permitida: ' + name.slice(0,120));
  const parts = importer.split('/').slice(0,-1);
  for (const part of name.split('/')) {
    if (part === '..') { if (!parts.length) throw new Error('La ruta sale del espacio de la aplicación.'); parts.pop(); }
    else if (part !== '.') parts.push(part);
  }
  const path = parts.join('/');
  const found = [path, ...extensions.map(ext => path + ext), ...extensions.map(ext => path + '/index' + ext)].find(p => files.has(p));
  if (!found) throw new Error('Módulo no disponible: ' + name.slice(0,120));
  return { path: found, namespace: 'app' };
}

// Inspect parsed JS and TS, including modules esbuild would tree-shake. Computed module
// loading is outside this format. The iframe remains the runtime security boundary.
function checkImports(path: string, code: string, resolve: (name: string) => unknown) {
  const ast = parse(code, { sourceFilename: path, sourceType: 'module', createImportExpressions: true,
    plugins: [...(/\.tsx?$/.test(path) ? ['typescript' as const] : []), ...(/x$/.test(path) ? ['jsx' as const] : [])] });
  const nodes: unknown[] = [ast];
  while (nodes.length) {
    const value = nodes.pop();
    if (!value || typeof value !== 'object') continue;
    const node = value as { type?: string; name?: string; source?: { value?: string }; argument?: { value?: string } };
    if (node.type === 'ImportExpression' || node.type === 'TSImportEqualsDeclaration' || (node.type === 'Identifier' && node.name === 'require'))
      throw new Error('Usa importaciones estáticas de módulos del catálogo o de archivos locales.');
    if (node.type === 'TSImportType' && typeof node.argument?.value === 'string') resolve(node.argument.value);
    if (typeof node.source?.value === 'string') resolve(node.source.value);
    nodes.push(...Object.values(value));
  }
}

export async function compileApplication(esbuild: { build: typeof build }, source: AppSource) {
  const files = new Map(source.files.map(file => [file.path, file.content]));
  const resolve = (importer: string, name: string) => resolveModule(files, !!source.dependencies['@amate/shadcn-ui'], importer, name);
  for (const [path, content] of files) {
    if (path.endsWith('.css')) continue;
    try { checkImports(path, content, name => resolve(path, name)); }
    catch (error) { throw new Error(path + ' · ' + (error instanceof Error ? error.message : 'Código no válido.')); }
  }
  const cssFiles = source.files.filter(file => file.path.endsWith('.css'));
  const plugin: import('esbuild-wasm').Plugin = { name: 'amate-virtual-files', setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.kind === 'url-token') throw new Error('Los recursos de URL no están permitidos.');
      return resolve(args.importer, args.path);
    });
    build.onLoad({ filter: /.*/, namespace: 'shadcn' }, args => {
      const item = uiModules.get(args.path)!;
      return { contents: item.exports.map(key => `export const ${key} = AmateLibraries.ui[${JSON.stringify(item.name)}].${key};`).join('\n'), loader: 'js' };
    });
    build.onLoad({ filter: /.*/, namespace: 'catalog' }, args => ({ contents: 'module.exports = AmateLibraries.' + modules.get(args.path), loader: 'js' }));
    build.onLoad({ filter: /.*/, namespace: 'app' }, args => ({ contents: files.get(args.path)!, loader: args.path.split('.').pop() as Loader }));
  } };
  // Validate CSS even when a stylesheet is not reachable from the entry.
  if (cssFiles.length) await esbuild.build({ entryPoints: cssFiles.map(f => './' + f.path), outdir: '/validate',
    bundle: true, write: false, logLevel: 'silent', plugins: [plugin] });
  const result = await esbuild.build({
    stdin: { contents: 'import App from "./' + source.entry + '"; import React from "react"; import { createRoot } from "react-dom/client"; createRoot(document.getElementById("app")).render(React.createElement(App));',
      sourcefile: 'mount', loader: 'js' },
    bundle: true, write: false, outfile: '/output/app.js', platform: 'browser', format: 'iife', target: 'es2022',
    logLevel: 'silent', legalComments: 'none', jsx: 'automatic', plugins: [plugin],
  });
  // Some external CSS imports (e.g. https:) are preserved by esbuild. Reject them too.
  const css = result.outputFiles!.find(f => f.path.endsWith('.css'))?.text ?? '';
  if (/@import\b/i.test(css)) throw new Error('No se permiten hojas de estilo externas.');
  return { js: result.outputFiles!.find(f => f.path.endsWith('.js'))!.text, css };
}
