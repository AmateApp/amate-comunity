import { relativeTarget } from './project-path';
import { and, eq, isNull } from 'drizzle-orm';
import { documents, containingSkill, packageTree, projectedFile } from '@amate/db';
import { isPackageLink, SKILL_CODEC_VERSION } from '@amate/editor';
import { AppError } from '../errors';
import { documentAccess, type Actor } from '../service';
import { pagePath } from '../workspace-links';
import { captureSkill, current, ProjectionUnavailable, validateSkill } from './catalog';
import { skillInputs } from './input';
import { importSkill, registerSkill, setSkillEnabled, updateSkillFile } from './mutations';
import { imageFormat } from '../image-policy';

export async function skillAction(actor: Actor, action: string, input: unknown) {
  switch (action) {
    case 'import':
      return importSkill(actor, skillInputs.import_skill.parse(input));
    case 'register':
      return registerSkill(actor, skillInputs.register_skill.parse(input));
    case 'enable':
      return setSkillEnabled(actor, skillInputs.set_skill_enabled.parse(input));
    case 'update':
      return updateSkillFile(actor, skillInputs.update_skill_file.parse(input));
    case 'validate':
      return validateSkill(actor, skillInputs.validate_skill.parse(input));
    default:
      throw new AppError('not_found', 'No se encontró la operación.', 404);
  }
}

const resourceHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
};
const attachment = (name: string) => "attachment; filename*=UTF-8''" + encodeURIComponent(name);
export async function downloadPackage(actor: Actor, id: string, expected?: string) {
  const pack = await captureSkill(actor, id, expected);
  return new Response(new Uint8Array(pack.bytes), {
    headers: {
      ...resourceHeaders,
      'Content-Type': 'application/zip',
      'Content-Disposition': attachment(pack.name + '.zip'),
      ETag: '"' + pack.revision + '"',
    },
  });
}

export async function resourceResponse(actor: Actor, sourceId: string, url: URL) {
  return current(actor, async (tx) => {
    const download = url.searchParams.has('download');
    const role = download ? 'reader' : 'viewer';
    const { document: source } = await documentAccess(actor, sourceId, role, tx);
    let file = source;
    if (url.searchParams.has('revision')) {
      await documentAccess(actor, sourceId, 'editor', tx);
      return Response.json({ revision: source.contentRevision }, { headers: resourceHeaders });
    }
    const href = url.searchParams.get('target');
    const missing = () => new AppError('not_found', 'No se encontró el recurso.', 404);
    if (href !== null) {
      const root = await containingSkill(tx, source.workspaceId, source.id);
      if (!isPackageLink(href)) throw missing();
      if (root) {
        const tree = await packageTree(tx, source.workspaceId, root);
        const from = tree.find((n) => n.id === sourceId);
        const target = from && tree.find((n) => n.path === relativeTarget(from.path, href));
        if (!target) throw missing();
        file = (await documentAccess(actor, target.id, role, tx)).document;
      } else {
        // A portable project page outside a package follows its real parent/children.
        if (!source.skillFormat || !source.parentId) throw missing();
        let path: string;
        try {
          path = decodeURIComponent(href.split(/[?#]/)[0]!);
        } catch {
          throw missing();
        }
        if (!isPackageLink(path) || path.split('/').length > 16) throw missing();
        file = (await documentAccess(actor, source.parentId, role, tx)).document;
        for (const part of path.split('/')) {
          if (part === '.' || !part) continue;
          if (part === '..') {
            if (!file.parentId) throw missing();
            file = (await documentAccess(actor, file.parentId, role, tx)).document;
          } else {
            const choices = await tx
              .select({ id: documents.id })
              .from(documents)
              .where(
                and(
                  eq(documents.workspaceId, source.workspaceId),
                  eq(documents.parentId, file.id),
                  eq(documents.title, part),
                  isNull(documents.scribaMemoryOwner),
                  isNull(documents.deletedAt),
                ),
              )
              .limit(2);
            if (choices.length !== 1) throw missing();
            file = (await documentAccess(actor, choices[0]!.id, role, tx)).document;
          }
        }
      }
      if (url.searchParams.has('open'))
        return new Response(null, {
          status: 302,
          headers: { ...resourceHeaders, Location: pagePath(file.workspaceId, file.id) },
        });
    }
    const bytes = file.contentRevision && (await projectedFile(tx, file.id, file.contentRevision, SKILL_CODEC_VERSION));
    if (!bytes) throw new ProjectionUnavailable([file.id]);
    const expectedHash = url.searchParams.get('hash');
    if (expectedHash && expectedHash !== bytes.hash)
      throw new AppError('conflict', 'El recurso cambió. Vuelve a abrirlo.', 409);
    const mime = imageFormat(bytes.bytes)?.contentType;
    if (!download && !mime) throw new AppError('no_preview', 'Este recurso se puede descargar.', 415);
    return new Response(new Uint8Array(bytes.bytes), {
      headers: {
        ...resourceHeaders,
        'Content-Type': download ? 'application/octet-stream' : mime!,
        ...(download && { 'Content-Disposition': attachment(file.title) }),
      },
    });
  });
}
