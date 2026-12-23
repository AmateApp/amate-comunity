type ReadPage = {
  skillId: string;
  packageRevision: string;
  documentId: string;
  path: string;
  offset: number;
  total: number;
  nextOffset: number | null;
  manifestOffset?: number;
  nextManifestOffset?: number | null;
  fileCount?: number;
  complete: boolean;
  enabled: boolean;
  valid: boolean;
};

/** Same-turn activation only, after every byte and manifest entry was supplied in order. Caller always authorizes a fresh read first. */
export function skillContext(characterBudget: number) {
  const reads = new Map<string, { offset: number; manifestOffset: number; loaded: boolean }>();
  return (raw: string) => {
    const page = JSON.parse(raw) as ReadPage;
    const key = JSON.stringify([page.skillId, page.packageRevision, page.documentId]);
    const seen = reads.get(key) ?? { offset: 0, manifestOffset: 0, loaded: false };
    if (page.total > characterBudget)
      return JSON.stringify({
        code: 'skill_context_limit',
        skillId: page.skillId,
        packageRevision: page.packageRevision,
        path: page.path,
        total: page.total,
        limit: characterBudget,
        complete: false,
        loaded: false,
      });
    if (seen.loaded)
      return JSON.stringify({
        skillId: page.skillId,
        documentId: page.documentId,
        path: page.path,
        packageRevision: page.packageRevision,
        alreadyInContext: true,
        complete: true,
        loaded: true,
      });
    if (page.offset <= seen.offset) seen.offset = Math.max(seen.offset, page.nextOffset ?? page.total);
    if (page.manifestOffset !== undefined && page.manifestOffset <= seen.manifestOffset)
      seen.manifestOffset = Math.max(seen.manifestOffset, page.nextManifestOffset ?? page.fileCount!);
    seen.loaded = seen.offset === page.total && seen.manifestOffset === (page.fileCount ?? 0);
    reads.set(key, seen);
    return JSON.stringify({ ...page, loaded: seen.loaded });
  };
}
