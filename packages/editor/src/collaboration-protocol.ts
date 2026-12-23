import { z } from 'zod';

/** Only the signed companion connection can publish this transient awareness field. */
export const companionWriting = z.object({
  sectionId: z.string().min(1).max(200),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  markdown: z.string().min(1).max(1_000_000),
}).strict();
export type CompanionWriting = z.infer<typeof companionWriting>;

/**
 * Web and collaboration must agree before opening a writable Yjs connection.
 * Bump this version when the shared schema or sync contract changes in a way
 * that an older collaboration server cannot safely validate or persist.
 */
export const EDITOR_PROTOCOL_VERSION = 10;
