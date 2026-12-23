import { type PackageNode, textFormat } from '@amate/db';
import { type DocumentView } from '@amate/editor';
import { callCollaboration } from '../collaboration';
import { documentAccess, type Actor } from '../service';
import { stableOperationId } from '../scriba/operation-id';

/** Convert existing, potentially open documents with the collaboration owner. Each retry uses its original revision. */
export async function adoptFiles(actor: Actor, files: PackageNode[], operationId: string, registeredFolder?: string) {
  const adopted = new Map<string, string>();
  for (const file of files) {
    if (file.kind !== 'page' || file.format === 'binary') continue;
    const format = textFormat(file.title);
    if (file.format === format || (file.format && !file.title.includes('.'))) continue;
    const { identity } = await documentAccess(actor, file.id, 'editor');
    const current = await callCollaboration<DocumentView>(identity, 'read');
    const next = await callCollaboration<DocumentView>(identity, 'adopt-file', {
      expectedRevision: current.revision,
      format,
      title: file.title,
      registeredFolder,
      operationId: stableOperationId([operationId, file.id, current.revision]),
    });
    adopted.set(file.id, next.revision);
  }
  return adopted;
}
