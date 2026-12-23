import { createHash } from 'node:crypto';

/** A UUIDv8 for the same first-party action across transport retries. */
export function stableOperationId(parts: readonly unknown[]) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16), 'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}
