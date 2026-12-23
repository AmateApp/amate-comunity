import * as esbuild from 'esbuild-wasm';
import { APP_ASSETS, appLimitsSchema, appSourceSchema, utf8Bytes, validateAppSize } from '@amate/editor/application';
import { compileApplication } from './compiler';

self.onmessage = async (event: MessageEvent) => {
  self.onmessage = null;
  try {
    const source = appSourceSchema.parse(event.data.source);
    validateAppSize(source, appLimitsSchema.parse(event.data.limits));
    const resource = (name: string) => fetch(APP_ASSETS + '/' + name, { credentials: 'omit', redirect: 'error' });
    const asset = async (name: string) => {
      const response = await resource(name);
      if (!response.ok) throw new Error('No se pudo cargar el catálogo de la aplicación.');
      return response.text();
    };
    const ui = !!source.dependencies['@amate/shadcn-ui'];
    const [, libraries, theme] = await Promise.all([
      WebAssembly.compileStreaming(resource('esbuild.wasm')).then(wasmModule => esbuild.initialize({ wasmModule, worker: false })),
      asset(ui ? 'shadcn-v1.js' : 'react.js'), ui ? asset('shadcn-v1.css') : '',
    ]);
    const { js, css } = await compileApplication(esbuild, source);
    const bundle = { js: libraries + '\n' + js, css: theme ? theme + '\n' + css : css };
    if (utf8Bytes(bundle.js) + utf8Bytes(bundle.css) > 1048576) throw new Error('La aplicación compilada supera el límite.');
    self.postMessage(bundle);
  } catch (error) {
    self.postMessage({ error: (error instanceof Error ? error.message : 'Error de compilación.').slice(0,600) });
  }
};
