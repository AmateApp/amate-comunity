import { relativeTarget } from './project-path';
import { packageRevision, packageTree } from '@amate/db';
import { inspectSkill, jsonDocument } from '@amate/editor';
import { z } from 'zod';
import { AppError, conflict } from '../errors';
import { documentAccess, type Actor } from '../service';
import { loadStoredDocument } from '../stored-document';
import { consistent } from './catalog';

export const projectLinkInput = z.object({
  folderId: z.string().min(1).max(200),
  expectedRevision: z.string().length(64).optional(),
  offset: z.number().int().min(0).max(513).default(0),
});

/** Scope relative destinations to the explicitly chosen project, including before an ICM restructure. */
export async function checkProjectLinks(actor: Actor, input: z.infer<typeof projectLinkInput>) {
  return consistent(async (tx) => {
    const { document } = await documentAccess(actor, input.folderId, 'reader', tx);
    if (document.kind !== 'folder' || document.scribaMemoryOwner)
      throw new AppError('invalid_folder', 'Elige una carpeta del proyecto.');
    const tree = await packageTree(tx, document.workspaceId, document.id);
    if (tree.length > 513) throw new AppError('file_limit', 'Selecciona una subcarpeta de hasta 512 elementos.', 413);
    const revision = packageRevision(tree);
    if ((input.offset || input.expectedRevision) && input.expectedRevision !== revision) conflict();
    const paths = new Map<string, string[]>();
    for (const node of tree) paths.set(node.path, [...(paths.get(node.path) ?? []), node.id]);
    const pages = tree.filter((n) => n.kind === 'page');
    const checks = [];
    for (const page of pages.slice(input.offset, input.offset + 4)) {
      const doc = await loadStoredDocument(tx, page.id);
      if (!doc) throw new AppError('unavailable', 'La página todavía no está disponible.', 503);
      try {
        const links = inspectSkill(jsonDocument(doc), false).links;
        const issues = [];
        let broken = 0;
        for (const href of links) {
          const ids = paths.get(relativeTarget(page.path, href) ?? '') ?? [];
          if (ids.length === 1 && relativeTarget(page.path, href) !== null) continue;
          broken++;
          if (issues.length < 3)
            issues.push({ href: href.slice(0, 240), reason: ids.length > 1 ? 'ambiguous' : 'missing' });
        }
        checks.push({ path: page.path, documentId: page.id, links: links.length, broken, issues });
      } finally {
        doc.destroy();
      }
    }
    const end = input.offset + checks.length;
    return {
      folderId: document.id,
      revision,
      pages: pages.length,
      checks,
      nextOffset: end < pages.length ? end : null,
      scope: 'relative Markdown destinations',
      scriptsExecuted: 0,
    };
  });
}
