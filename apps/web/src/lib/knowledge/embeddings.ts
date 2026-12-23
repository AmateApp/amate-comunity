/**
 * Embedding provider contract plus the compact vector format stored in
 * `knowledge_chunks.embedding`: one signed byte per dimension of a unit vector.
 * At this size (384 bytes per chunk) a whole workspace is scored in memory, so
 * the engine needs no vector extension and runs on any PostgreSQL.
 */
export interface Embedder {
  /** Identifies the vector space; changing it re-embeds every page. */
  model: string;
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]>;
}

export function quantize(vector: Float32Array): Buffer {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  const bytes = new Int8Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) bytes[index] = Math.max(-127, Math.min(127, Math.round((vector[index]! / norm) * 127)));
  return Buffer.from(bytes.buffer);
}

export function dequantize(bytes: Uint8Array): Int8Array {
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Cosine similarity of two quantized vectors (they are unit length up to rounding). */
export function similarity(a: Int8Array, b: Int8Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let index = 0; index < a.length; index += 1) dot += a[index]! * b[index]!;
  return dot / (127 * 127);
}

let configured: Embedder | null | undefined;
let disabledUntil = 0;
/** Tests and alternative runtimes inject their provider here; `null` disables vectors. */
export function setEmbedder(embedder: Embedder | null | undefined): void { configured = embedder; disabledUntil = 0; }

/**
 * The active provider, or null while vectors are unavailable. A failure pauses
 * it briefly so a broken model never slows or breaks lexical and graph queries.
 */
export async function getEmbedder(): Promise<Embedder | null> {
  if (Date.now() < disabledUntil) return null;
  if (configured !== undefined) return configured;
  if (process.env.KNOWLEDGE_EMBEDDINGS === 'off') return configured = null;
  const { localEmbedder } = await import('./local-embedder');
  return configured = localEmbedder;
}

export async function embedSafely(texts: string[], kind: 'query' | 'passage'): Promise<{ model: string; vectors: Float32Array[] } | null> {
  if (!texts.length) return null;
  const embedder = await getEmbedder();
  if (!embedder) return null;
  try {
    const vectors = await embedder.embed(texts, kind);
    if (vectors.length !== texts.length) throw new Error('The embedding provider returned an unexpected number of vectors.');
    return { model: embedder.model, vectors };
  } catch (error) {
    disabledUntil = Date.now() + 5 * 60_000;
    console.error(JSON.stringify({ event: 'knowledge_embedding_failed', message: error instanceof Error ? error.message : 'unknown' }));
    return null;
  }
}
