import { randomUUID } from 'node:crypto';
import { documents, documentSnapshots, type Database } from '@amate/db';
import { createDocument, readDocument } from '@amate/editor';
import { encodeStateAsUpdate } from 'yjs';
import { format } from '../../i18n/messages';
import type { Locale } from '../../i18n/locale';
import { scribaMemoryPages } from '../workspace-links';
import { memberCompanionName } from './companion-profile';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const guide = [
  'Esta carpeta es tuya dentro de este espacio. Cada miembro tiene su propia memoria y sus propias conversaciones.',
  'Cada chat empieza con la memoria activada. En el menú ⋯ de la cabecera puedes desactivar «Usar memoria en este chat». Los mensajes que envíes en privado solo se podrán retomar dentro de ese chat.',
  'Tu compañero lee «Mis recuerdos» cuando la memoria está activada. Puede anotar preferencias, decisiones y objetivos que le cuentes. Para guardar algo concreto, pídele «Recuerda que…».',
  'Abre «Mis recuerdos» para añadir, corregir o borrar una nota. Los cambios se aplican en tu siguiente consulta. La guía explica la función. Las notas son el documento que recibe tu modelo.',
  'Si preguntas por una conversación anterior, tu compañero puede buscar en tus preguntas. Para responder sobre el espacio consulta el motor de conocimiento y enlaza las páginas que puedes leer. El historial de chat y tus notas se guardan por separado.',
];

export const memoryPageInfo = { id: documents.id, entry: documents.scribaMemoryEntry, title: documents.title };

/** Create the private notebook and its Yjs snapshots inside the membership transaction. */
export async function seedMemoryFolder(tx: Tx, userId: string, workspace: string, locale: Locale, createdAt?: Date, name?: string) {
  const companion = name ?? await memberCompanionName(userId, locale, tx);
  const base = { workspaceId: workspace, createdBy: userId, scribaMemoryOwner: userId, createdAt,
    publication: 'private' as const };
  const [folder] = await tx.insert(documents).values({ ...base, id: randomUUID(), kind: 'folder',
    scribaMemoryEntry: 'folder', title: format(locale, 'Memoria Ambar', { companion }) }).returning(memoryPageInfo);
  const pages = [folder];
  for (const { entry, title } of scribaMemoryPages) {
    const doc = createDocument(entry === 'guide' ? guide.map(line => format(locale, line)).join('\n\n') : '');
    try {
      const { markdown, revision } = readDocument(doc);
      const [page] = await tx.insert(documents).values({ ...base, id: randomUUID(), parentId: folder.id,
        scribaMemoryEntry: entry, title: format(locale, title), searchText: markdown }).returning(memoryPageInfo);
      await tx.insert(documentSnapshots).values({ id: randomUUID(), documentId: page.id,
        state: Buffer.from(encodeStateAsUpdate(doc)), revision, markdown, createdBy: userId, reason: 'created' });
      pages.push(page);
    } finally { doc.destroy(); }
  }
  return pages;
}
