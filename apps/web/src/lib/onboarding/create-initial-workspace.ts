import { appName } from '../app-name';
import { randomUUID } from 'node:crypto';
import { type Database, workspaces, workspaceMembers, documents, documentSnapshots, companionProfiles } from '@amate/db';
import { createDocument, readDocument } from '@amate/editor';
import * as Y from 'yjs';
import spanishGuides from './guides.json';
import englishGuides from './guides.en.json';
import communityGuides from './community-guides.json';
import type { Locale } from '../../i18n/locale';
import { seedMemoryFolder } from '../scriba/memory-seed';
import { defaultCompanionName } from '../scriba/companion-name';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Guide = { key: string; parentKey: string | null; kind: string; title: string; markdown?: string };

// Creates the personal space, membership and canonical Yjs snapshots together.
export async function createInitialWorkspace(tx: Tx, userId: string, locale: Locale = 'es') {
  const guides: Guide[] = [...(locale === 'en' ? englishGuides : spanishGuides)];
  {
    const parentKey = 'community-advanced';
    guides.push({
      key: parentKey, kind: 'folder', parentKey: guides[0].key,
      title: locale === 'en' ? 'Advanced configuration' : 'Configuración avanzada',
    }, ...communityGuides.map(page => ({ key: page.key, kind: 'page', parentKey, ...page[locale] })));
  }
  const workspaceId = randomUUID();
  await tx.insert(workspaces).values({ id: workspaceId, name: locale === 'en' ? 'My workspace' : 'Mi espacio', createdBy: userId });
  await tx.insert(workspaceMembers).values({ workspaceId, userId, role: 'admin' });
  await tx.insert(companionProfiles).values({ userId, setupWorkspaceId: workspaceId });
  const ids = new Map(guides.map(guide => [guide.key, randomUUID()]));
  const snapshots: (typeof documentSnapshots.$inferInsert)[] = [];
  const rows: (typeof documents.$inferInsert)[] = [];
  // now() is identical throughout a PostgreSQL transaction. Give nodes explicit
  // ordering so the automatic start page always opens the first guide.
  const start = Date.now() - guides.length;
  await seedMemoryFolder(tx, userId, workspaceId, locale, new Date(start - 1), defaultCompanionName);
  for (const [index, guide] of guides.entries()) {
    const id = ids.get(guide.key)!;
    const kind = guide.kind === 'folder' ? 'folder' : 'page';
    let markdown = '';
    if (kind === 'page') {
      const doc = createDocument(guide.markdown!.replaceAll('{{appName}}', appName));
      try {
        const content = readDocument(doc);
        markdown = content.markdown;
        snapshots.push({ id: randomUUID(), documentId: id, state: Buffer.from(Y.encodeStateAsUpdate(doc)), revision: content.revision, markdown, createdBy: userId, reason: 'created' });
      } finally { doc.destroy(); }
    }
    rows.push({ id, workspaceId, parentId: guide.parentKey ? ids.get(guide.parentKey)! : null, title: guide.title.replaceAll('{{appName}}', appName), kind, starterFolder: kind === 'folder' && !guide.parentKey, createdBy: userId, searchText: markdown, createdAt: new Date(start + index) });
  }
  await tx.insert(documents).values(rows);
  await tx.insert(documentSnapshots).values(snapshots);
  return workspaceId;
}
