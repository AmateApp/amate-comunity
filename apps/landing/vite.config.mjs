import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import copy from './copy.json' with { type: 'json' };

const template = fileURLToPath(new URL('./index.html', import.meta.url));
const english = fileURLToPath(new URL('./en/index.html', import.meta.url));
const projectPreview = new URL('./project-preview.html', import.meta.url);

function localize(html, locale) {
  return html.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const text = copy[key]?.[locale];
    if (!text) throw new Error(`Missing landing translation: ${locale}.${key}`);
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  });
}

export default defineConfig(() => {
  return {
    build: { rollupOptions: { input: { es: template, en: english } } },
    plugins: [{
      name: 'amate-landing-pages',
      configureServer(server) {
        server.watcher.add(fileURLToPath(projectPreview));
        server.watcher.on('change', file => {
          if (file === fileURLToPath(projectPreview)) server.ws.send({ type: 'full-reload' });
        });
      },
      transformIndexHtml: {
        order: 'pre',
        handler(html, context) {
          const en = context.filename === english;
          // Resolve the same relative assets from the nested entry before Vite hashes them.
          const source = (en ? readFileSync(template, 'utf8') : html)
            .replace('<!-- project-preview -->', readFileSync(projectPreview, 'utf8'));
          return localize(en ? source.replace(/(href|src|srcset)="(\.\.?\/)/g, '$1="../$2') : source, en ? 'en' : 'es');
        },
      },
    }],
  };
});
