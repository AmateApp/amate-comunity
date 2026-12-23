import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import { getDb, documents, documentApplications, applicationSources, applicationVersions } from '@amate/db';
import { decodeAppRef, decodeVoiceNote, parseMarkdown, storedAppSource } from '@amate/editor';
import { AppError } from '../errors';
import { communityReleases as copies } from '@amate/db';
import { copiedMarkdown, visitorFilter } from './site-access';

export function containsVoiceAsset(markdown: string, documentId: string, assetId: string) {
  return parseMarkdown(markdown).content?.some(node => {
    if (node.type !== 'voiceNote') return false;
    const source = decodeVoiceNote(node.attrs?.voice).source;
    return source?.documentId === documentId && source.assetId === assetId;
  });
}

export async function publicApplicationSource(workspaceId: string, documentId: string, sourceKey: string) {
  // Only a live public page can resolve a legacy block that has no pinned version.
  const gate = await visitorFilter(workspaceId);
  if (!gate) throw new AppError('not_found', 'No se encontró la página.', 404);
  const [row] = await getDb().select({ markdown: copiedMarkdown, applicationId: documentApplications.id, versionId: applicationVersions.id, source: applicationSources.source })
    .from(documents)
    .leftJoin(copies, and(eq(copies.documentId, documents.id), eq(copies.siteId, gate?.siteId ?? '')))
    .innerJoin(documentApplications, eq(documentApplications.documentId, documents.id))
    .leftJoin(applicationVersions, and(eq(applicationVersions.applicationId, documentApplications.id), eq(applicationVersions.id, sourceKey)))
    .innerJoin(applicationSources, and(eq(applicationSources.applicationId, documentApplications.id),
      eq(applicationSources.id, sql`coalesce(${applicationVersions.sourceId}, ${documentApplications.draftId})`)))
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId), gate.condition,
      or(isNotNull(applicationVersions.id), and(eq(documentApplications.id, sourceKey), eq(copies.version, 0)))));
  if (!row || !parseMarkdown(row.markdown).content?.some(node => {
    if (node.type !== 'applicationBlock') return false;
    const ref = decodeAppRef(node.attrs?.reference);
    return ref.applicationId === row.applicationId && ref.versionId === row.versionId;
  })) throw new AppError('not_found', 'La referencia de aplicación no está disponible en esta página.', 404);
  const stored = storedAppSource.safeParse(row.source);
  if (!stored.success) throw new AppError('unsupported_engine', 'Esta versión del motor no está disponible.', 409);
  return stored.data.manifest;
}
