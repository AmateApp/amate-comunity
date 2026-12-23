import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Embedder } from './embeddings';

/**
 * Multilingual sentence embeddings computed inside the web function: no API
 * key, no quota and no document text leaving the deployment. This model was
 * chosen for cross-lingual retrieval: a Spanish question must find an English
 * page and vice versa, which language-biased models fail at. The quantized
 * ONNX model (~120 MB) is fetched at build time into `.models` (see
 * `scripts/fetch-embedding-model.ts`) and traced into the MCP route.
 */
export const EMBEDDING_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
export const EMBEDDING_REVISION = process.env.KNOWLEDGE_MODEL_REVISION || 'main';
const BATCH = 16;

type Extractor = (texts: string[], options: { pooling: 'mean'; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;
let loading: Promise<Extractor> | undefined;

export function modelDirectory(root = process.cwd()): string {
  return join(/* turbopackIgnore: true */ root, '.models');
}

async function load(): Promise<Extractor> {
  const { env, pipeline } = await import('@huggingface/transformers');
  const bundled = process.env.KNOWLEDGE_MODEL_DIR || modelDirectory();
  // Deployed functions have a read-only bundle; only a missing model falls back to a download in /tmp.
  env.cacheDir = existsSync(bundled) ? bundled : join(tmpdir(), 'amate-models');
  const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8', revision: EMBEDDING_REVISION });
  return extractor as unknown as Extractor;
}

export const localEmbedder: Embedder = {
  model: `${EMBEDDING_MODEL}@q8`,
  async embed(texts) {
    const extractor = await (loading ??= load().catch(error => { loading = undefined; throw error; }));
    const vectors: Float32Array[] = [];
    for (let start = 0; start < texts.length; start += BATCH) {
      const batch = texts.slice(start, start + BATCH);
      const output = await extractor(batch, { pooling: 'mean', normalize: true });
      const size = output.dims[output.dims.length - 1]!;
      for (let index = 0; index < batch.length; index += 1) vectors.push(output.data.slice(index * size, (index + 1) * size));
    }
    return vectors;
  },
};
