import type { ScribaAttachment } from '@amate/db';

export const fileLimit = 4 * 1024 * 1024;
export const filesPerTurn = 3;
export const documentAccept = '.xlsx,.csv,.tsv,.txt,.md,.docx,.pdf,.zip';
export const photoAccept = 'image/jpeg,image/png,image/webp';
export { VOICE_RATE as dictationRate, VOICE_SECONDS as dictationSeconds } from '@amate/editor';

export function fileKind(name: string): ScribaAttachment['kind'] | undefined {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension === 'zip') return 'archive';
  if (['jpg', 'jpeg', 'png', 'webp'].includes(extension ?? '')) return 'image';
  if (['xlsx', 'csv', 'tsv'].includes(extension ?? '')) return 'table';
  if (['txt', 'md', 'docx'].includes(extension ?? '')) return 'text';
}
