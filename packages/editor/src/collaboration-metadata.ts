import * as Y from 'yjs';

/** Private position-transfer map emitted by @tiptap/y-tiptap 3.0.10. */
export const POSITION_MIGRATIONS_FIELD = '__tiptap_position_migrations:root:default';

const invalid = (): never => { throw new Error('Los metadatos de posiciones del editor no son válidos.'); };
const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const clientId = (value: unknown): value is number => natural(value) && value <= 0xffffffff;

function record(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Y.AbstractType) return invalid();
  const input = value as Record<string, unknown>;
  if (required.some(key => !Object.hasOwn(input, key))) return invalid();
  if (Object.keys(input).some(key => !required.includes(key) && !optional.includes(key))) return invalid();
  return input;
}

function identity(value: unknown): void {
  const input = record(value, ['client', 'clock']);
  if (!clientId(input.client) || !natural(input.clock)) invalid();
}

function boundary(value: unknown): void {
  if (value !== undefined && value !== 'start' && value !== 'end') invalid();
}

function transfer(value: unknown): void {
  const input = record(value, ['source', 'target']);
  const source = record(input.source, ['client', 'clock', 'length'], ['boundary']);
  if (!clientId(source.client) || !natural(source.clock) || !natural(source.length) || source.length === 0) invalid();
  boundary(source.boundary);
  if (input.target === null) return;
  const target = record(input.target, ['client', 'clock', 'type'], ['tname', 'assoc', 'boundary']);
  if (!clientId(target.client) || !natural(target.clock)) invalid();
  if (target.type !== null) identity(target.type);
  if (target.tname !== undefined && target.tname !== 'default') invalid();
  if (target.assoc !== undefined && target.assoc !== -1 && target.assoc !== 0 && target.assoc !== 1) invalid();
  boundary(target.boundary);
}

export function validateCollaborationRoots(document: Y.Doc): void {
  const roots = [...document.share.keys()];
  if (roots.some(name => name !== 'default' && name !== POSITION_MIGRATIONS_FIELD)) {
    throw new Error('El documento contiene estructuras no permitidas.');
  }
  if (!document.share.has(POSITION_MIGRATIONS_FIELD)) return;
  const migrations = document.getMap(POSITION_MIGRATIONS_FIELD);
  // Decoded root types initially have no constructor. Resolve only this known map,
  // then reject sequence content that could otherwise be hidden behind a map view.
  if (migrations._start !== null || migrations.size > 10_000) invalid();
  const values = migrations.toJSON();
  if (new TextEncoder().encode(JSON.stringify(values)).length > 2 * 1024 * 1024) invalid();
  for (const [key, value] of Object.entries(values)) {
    const entry = record(value, ['version', 'client', 'clock', 'seen', 'transfers']);
    if (entry.version !== 1 || !clientId(entry.client) || !natural(entry.clock)) invalid();
    if (key !== `${entry.client}:${entry.clock}`) invalid();
    if (!Array.isArray(entry.seen) || entry.seen.length > 10_000) invalid();
    for (const pair of entry.seen as unknown[]) {
      if (!Array.isArray(pair) || pair.length !== 2 || !clientId(pair[0]) || !natural(pair[1])) invalid();
    }
    if (!Array.isArray(entry.transfers) || entry.transfers.length > 10_000) invalid();
    for (const value of entry.transfers as unknown[]) transfer(value);
  }
}
