import { decodeVoiceNote, type jsonDocument, type VoiceNote } from '@amate/editor';
import { IMAGE_FILE_NAME } from './image-policy';

type Content = ReturnType<typeof jsonDocument>;
type Reference = { node: Content; documentId: string; file: string; voice?: VoiceNote };

/** Storage references in editor content, including the original logical page address. */
export function* documentMedia(node: Content): Generator<Reference> {
  if (node.type === 'image' && typeof node.attrs?.src === 'string') {
    const match = /^\/api\/documents\/([^/]+)\/images\/([^/]+)$/.exec(node.attrs.src);
    if (match && IMAGE_FILE_NAME.test(match[2])) yield { node, documentId: match[1], file: match[2] };
  } else if (node.type === 'voiceNote') {
    const voice = decodeVoiceNote(node.attrs?.voice);
    if (voice.source) yield { node, documentId: voice.source.documentId, file: voice.source.assetId + '.wav', voice };
  }
  for (const child of node.content ?? []) yield* documentMedia(child);
}
