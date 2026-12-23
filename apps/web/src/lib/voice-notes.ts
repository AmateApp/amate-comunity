import { MAX_TRANSCRIPT_LENGTH } from '@amate/editor';
import type { Locale } from '@/i18n/locale';
import { AppError } from './errors';
import { boundedBytes, privateHeaders } from './http';
import { loadImage } from './image-storage';
import { service, type Actor } from './service';
import { transcribeDictation } from './scriba/transcription';
import { MAX_VOICE_WAV_BYTES, voicePcm } from './voice-audio';

export async function loadVoiceNote(actor: Actor, documentId: string, assetId: string, required: 'viewer' | 'editor' = 'viewer') {
  const directory = await service.voiceDirectory(actor, documentId, required, assetId + '.wav');
  return readVoiceAsset(directory, assetId);
}

export async function readVoiceAsset(directory: string, assetId: string) {
  const asset = await loadImage(`${directory}/${assetId}.wav`);
  if (!asset || asset.statusCode !== 200 || asset.blob.contentType !== 'audio/wav') {
    throw new AppError('not_found', 'No se encontró la nota de voz.', 404);
  }
  return boundedBytes(new Response(asset.stream), MAX_VOICE_WAV_BYTES);
}

export async function transcribeVoiceNote(actor: Actor, documentId: string, assetId: string, locale: Locale) {
  const wav = await loadVoiceNote(actor, documentId, assetId, 'editor');
  const transcript = await transcribeDictation(voicePcm(wav), locale);
  await service.voiceDirectory(actor, documentId, 'editor');
  if (transcript.length > MAX_TRANSCRIPT_LENGTH) throw new AppError('speech_length', 'La transcripción supera el límite de texto.', 422);
  return { transcript };
}

export function voicePlayback(wav: Buffer, range: string | null) {
  const headers = {
    ...privateHeaders,
    'Content-Type': 'audio/wav',
    'Accept-Ranges': 'bytes',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (!range) return new Response(Uint8Array.from(wav), { headers: { ...headers, 'Content-Length': String(wav.length) } });
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, wav.length - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(wav.length - 1, Number(match[2])) : wav.length - 1;
  if (!match || !Number.isSafeInteger(start) || start >= wav.length || end < start) {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${wav.length}` } });
  }
  return new Response(Uint8Array.from(wav.subarray(start, end + 1)), {
    status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${wav.length}`, 'Content-Length': String(end - start + 1) },
  });
}
