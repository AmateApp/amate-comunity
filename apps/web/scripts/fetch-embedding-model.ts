import { mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { localEmbedder, modelDirectory } from '../src/lib/knowledge/local-embedder';

// Runs before `next build` so the model ships inside the deployment (see
// `outputFileTracingIncludes`). It is deliberately non-fatal: without the
// bundled files the function downloads the model on its first cold start, and
// if that also fails the knowledge tools answer with keywords and graph only.
if (process.env.KNOWLEDGE_EMBEDDINGS === 'off') process.exit(0);
// The ONNX runtime ships binaries for every OS (~290 MB) and the whole package
// is traced into the function. Vercel's checkout is disposable, so drop the
// ones this build cannot run; local installs are left untouched.
if (process.env.VERCEL) {
  try {
    const transformers = dirname(realpathSync(createRequire(import.meta.url).resolve('@huggingface/transformers')));
    const binaries = join(dirname(createRequire(join(transformers, 'index.js')).resolve('onnxruntime-node/package.json')), 'bin', 'napi-v6');
    for (const platform of readdirSync(binaries)) for (const arch of readdirSync(join(binaries, platform))) {
      if (platform !== process.platform || arch !== process.arch) rmSync(join(binaries, platform, arch), { recursive: true, force: true });
    }
  } catch (error) { console.warn('No se pudieron podar los binarios de ONNX.', error instanceof Error ? error.message : ''); }
}
try {
  mkdirSync(modelDirectory(), { recursive: true });
  const [vector] = await localEmbedder.embed(['Amate'], 'passage');
  console.info(`Modelo de embeddings listo (${localEmbedder.model}, ${vector!.length} dimensiones).`);
} catch (error) {
  if (process.env.AMATE_STANDALONE === '1') throw error;
  console.warn('No se pudo preparar el modelo de embeddings; se intentará al ejecutar.', error instanceof Error ? error.message : '');
}
