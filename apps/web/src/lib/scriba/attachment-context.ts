import { tool, type ModelMessage, type FilePart, type UserModelMessage } from 'ai';
import { z } from 'zod';
import type { ScribaAttachment } from '@amate/db';
import type { Actor } from '../service';
import { imageFormat } from '../image-policy';
import { AppError } from '../errors';
import { filePage, unpackContent } from './file-content';
import { readPrivateFile } from './files';
import type { ScribaActivity } from './activity';

export async function attachmentContext(actor: Actor, workspace: string, conversation: string,
  current: ScribaAttachment[], previous: ScribaAttachment[], activity: ScribaActivity) {
  const available = new Map([...previous, ...current].map(f => [f.id, f]));
  const images = new Map<string, FilePart>();
  async function read(id: string, sheet: number, offset: number) {
    if (!available.has(id)) throw new AppError('file_missing', 'El adjunto no pertenece a esta conversación.', 404);
    const { file, bytes } = await readPrivateFile(actor, workspace, conversation, id);
    if (file.kind === 'archive') {
      const { unzipPackage } = await import('../skills/importer');
      const paths = [...(await unzipPackage(bytes)).keys()];
      return { paths: paths.slice(offset,offset+16), total: paths.length, nextOffset: offset+16 < paths.length ? offset+16 : null };
    }
    if (file.kind === 'image') {
      // Supply images as user media even to providers that only accept text tool results.
      if (!images.has(id) && images.size >= 3) images.delete(images.keys().next().value!);
      const format = imageFormat(bytes);
      if (!format) throw new AppError('file_format', 'El contenido no corresponde a un archivo compatible.', 415);
      images.set(id, { type: 'file', mediaType: format.contentType, data: bytes.toString('base64') });
      return { image: file.name };
    }
    return filePage(await unpackContent(bytes), sheet, offset);
  }

  const previews = [];
  for (const file of current) {
    const page = await read(file.id, 1, 0);
    if (page && 'rows' in page && page.rows) previews.push({ id: file.id, sheets: page.sheets, firstRows: page.rows.slice(0, 4).map(row => row.slice(0, 16).map(c => typeof c === 'string' && c.length > 100 ? c.slice(0, 100) + '…' : c)) });
    else if ('text' in page) previews.push({ id: file.id, excerpt: page.text?.slice(0, 1800) });
  }
  return {
    archive: async (id: string) => {
      if (available.get(id)?.kind !== 'archive') throw new AppError('file_missing','El ZIP no pertenece a esta conversación.',404);
      const { bytes } = await readPrivateFile(actor, workspace, conversation, id);
      return bytes.toString('base64');
    },
    evidence: { files: [...available.values()].map(({ id, name, kind }) => ({ id, name, kind })), attachedNow: current.map(f => f.id), previews },
    tool: tool({
      description: 'Read a private attachment from this conversation. For workbooks sheet starts at 1, offset at 0; follow nextOffset until null. Text offsets are characters. For a photo this supplies its pixels for the next step.',
      inputSchema: z.object({ id: z.uuid(), sheet: z.number().int().min(1).max(32).default(1), offset: z.number().int().min(0).max(3000000).default(0) }),
      execute: ({ id, sheet, offset }) => activity.run('read_attachment', () => read(id, sheet, offset)),
    }),
    modelMessages(messages: ModelMessage[]) {
      if (!images.size) return messages;
      const index = messages.map(message => message.role).lastIndexOf('user');
      const user = messages[index] as UserModelMessage;
      const media = [...images].flatMap(([id, image]) => [
        { type: 'text' as const, text: 'Attachment ' + JSON.stringify(available.get(id)!.name) }, image,
      ]);
      const result = messages.slice();
      result[index] = { ...user, content: [...(typeof user.content === 'string' ? [{ type: 'text' as const, text: user.content }] : user.content), ...media] };
      return result;
    },
    get hasImages() { return images.size > 0; },
  };
}
