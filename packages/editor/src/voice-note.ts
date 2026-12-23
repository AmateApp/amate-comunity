import { Node } from '@tiptap/core';
import { z } from 'zod';

export const VOICE_NOTE_LANGUAGE = 'amate-voice';
export const VOICE_RATE = 16_000;
export const VOICE_SECONDS = 60;
export const MAX_VOICE_BYTES = VOICE_RATE * VOICE_SECONDS * 2;
export const MAX_TRANSCRIPT_LENGTH = 16_000;

const voiceSource = z.object({ documentId: z.uuid(), assetId: z.uuid() }).strict();
const voiceNote = z.object({
  source: voiceSource.nullable(),
  transcript: z.string().trim().max(MAX_TRANSCRIPT_LENGTH),
}).strict().refine(note => note.source || !note.transcript);

export type VoiceNote = z.infer<typeof voiceNote>;
export const emptyVoiceNote: VoiceNote = { source: null, transcript: '' };

export function decodeVoiceNote(value: unknown): VoiceNote {
  if (typeof value !== 'string' || value.length > MAX_TRANSCRIPT_LENGTH * 6 + 256) throw new Error('Invalid voice note');
  return voiceNote.parse(JSON.parse(value));
}

export function voiceNoteBlock(note: VoiceNote) {
  return { type: 'voiceNote', attrs: { voice: JSON.stringify(voiceNote.parse(note)) } };
}

export function voiceNoteUrl(source: NonNullable<VoiceNote['source']>) {
  return `/api/documents/${source.documentId}/voice/${source.assetId}`;
}

export const DocumentVoiceNote = Node.create({
  name: 'voiceNote', group: 'voiceNote', atom: true, selectable: true, isolating: true,
  addAttributes() {
    return { voice: {
      default: null,
      parseHTML: element => element.getAttribute('data-amate-voice'),
      renderHTML: attrs => ({ 'data-amate-voice': attrs.voice }),
    } };
  },
  parseHTML() { return [{ tag: 'div[data-amate-voice]', getAttrs: element => {
    try { decodeVoiceNote(element.getAttribute('data-amate-voice')); return null; }
    catch { return false; }
  } }]; },
  renderHTML({ node, HTMLAttributes }) {
    const { source, transcript } = decodeVoiceNote(node.attrs.voice);
    return source
      ? ['div', HTMLAttributes, ['audio', { src: voiceNoteUrl(source), controls: '', preload: 'none' }], ['p', transcript]]
      : ['div', HTMLAttributes];
  },
  renderText: ({ node }) => decodeVoiceNote(node.attrs.voice).transcript,
  renderMarkdown: node => ['```' + VOICE_NOTE_LANGUAGE, JSON.stringify(decodeVoiceNote(node.attrs?.voice)), '```'].join('\n'),
});
