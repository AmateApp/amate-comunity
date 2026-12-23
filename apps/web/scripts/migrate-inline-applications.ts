import { randomUUID } from 'node:crypto';
import { and, eq, isNull, notExists, or } from 'drizzle-orm';
import { applicationVersions, closeDb, documentApplications, documents, getDb } from '@amate/db';
import { decodeAppRef, parseMarkdown } from '@amate/editor';
import type { AppDescription, AppReceipt } from '@amate/editor/application';
import { access, service } from '../src/lib/service';

// Run against the workspace's active collaboration service. It owns the Y.Doc,
// validates the revision and commits the version with the block in one transaction.
const [workspaceId, userId, flag] = process.argv.slice(2);
if (!workspaceId || !userId || (flag && flag !== '--apply')) {
  throw new Error('Usage: migrate-inline-applications.ts <workspaceId> <adminId> [--apply]');
}
const actor = { userId };
try {
  await access(actor, workspaceId, 'admin');
  const db = getDb();
  const pending = await db.select({ id: documentApplications.id, documentId: documents.id, sourceId: documentApplications.draftId })
    .from(documentApplications).innerJoin(documents, eq(documents.id, documentApplications.documentId))
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt), isNull(documents.purgedAt),
      or(isNull(documents.scribaMemoryOwner), eq(documents.scribaMemoryOwner, userId)),
      notExists(db.select({ id: applicationVersions.id }).from(applicationVersions).where(and(
        eq(applicationVersions.applicationId, documentApplications.id), eq(applicationVersions.sourceId, documentApplications.draftId))))));
  let attached = 0, migrated = 0;
  for (const app of pending) {
    const page = await service.readDocument(actor, app.documentId);
    const present = parseMarkdown(page.markdown).content?.some(node => node.type === 'applicationBlock' &&
      decodeAppRef(node.attrs?.reference).applicationId === app.id);
    if (!present) continue; // Deleted blocks and historical snapshots are not live content.
    attached++;
    if (flag !== '--apply') continue;
    const saved = await service.application<AppReceipt>(actor, app.documentId, { action: 'publish', applicationId: app.id,
      expectedDraft: app.sourceId, expectedRevision: page.revision, operationId: randomUUID() });
    const current = await service.application<AppDescription>(actor, app.documentId, { action: 'describe', applicationId: app.id });
    if (!saved.versionId || saved.versionId !== current.versionId || current.draftId !== app.sourceId) {
      throw new Error('Application changed during verification for ID ' + app.id);
    }
    migrated++;
  }
  console.log(JSON.stringify({ pending: pending.length, attached, migrated }));
} finally {
  await closeDb();
}
