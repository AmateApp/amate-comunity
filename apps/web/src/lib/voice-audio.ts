import { MAX_VOICE_BYTES, VOICE_RATE } from '@amate/editor';
import { AppError } from './errors';

export const MAX_VOICE_WAV_BYTES = MAX_VOICE_BYTES + 1024;
export const MAX_VOICE_BASE64 = Math.ceil(MAX_VOICE_WAV_BYTES / 3) * 4;

export function validateVoicePcm(pcm: Uint8Array) {
  if (pcm.length % 2 || pcm.length < VOICE_RATE * 2 || pcm.length > MAX_VOICE_BYTES) {
    throw new AppError('audio_length', 'Graba entre un segundo y un minuto de voz.', 400);
  }
}

export function voiceWav(pcm: Uint8Array) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(VOICE_RATE, 24);
  header.writeUInt32LE(VOICE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function voicePcm(wav: Buffer) {
  const invalid = () => new AppError('audio_format', 'Usa un WAV PCM mono de 16 bits y 16 kHz.', 415);
  if (wav.length < 44 || wav.length > MAX_VOICE_WAV_BYTES || wav.toString('ascii', 0, 4) !== 'RIFF' ||
      wav.readUInt32LE(4) !== wav.length - 8 || wav.toString('ascii', 8, 12) !== 'WAVE') throw invalid();
  let format = false;
  let pcm: Buffer | undefined;
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const kind = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > wav.length) throw invalid();
    if (kind === 'fmt ') {
      if (format || size < 16 || wav.readUInt16LE(start) !== 1 || wav.readUInt16LE(start + 2) !== 1 ||
          wav.readUInt32LE(start + 4) !== VOICE_RATE || wav.readUInt32LE(start + 8) !== VOICE_RATE * 2 ||
          wav.readUInt16LE(start + 12) !== 2 || wav.readUInt16LE(start + 14) !== 16) throw invalid();
      format = true;
    }
    if (kind === 'data') {
      if (!format || pcm) throw invalid();
      pcm = wav.subarray(start, start + size);
    }
  }
  if (!pcm || offset !== wav.length) throw invalid();
  validateVoicePcm(pcm);
  return pcm;
}

export function voiceWaveform(wav: Buffer) {
  const pcm = voicePcm(wav);
  const samples = pcm.length / 2;
  const bins = 96;
  const levels = Array.from({ length: bins }, (_, bin) => {
    const start = Math.floor(samples * bin / bins);
    const end = Math.floor(samples * (bin + 1) / bins);
    let energy = 0;
    for (let index = start; index < end; index++) {
      const sample = pcm.readInt16LE(index * 2) / 32768;
      energy += sample * sample;
    }
    return Math.sqrt(energy / (end - start));
  });
  const reference = Math.max(0.015, ...levels);
  return {
    duration: samples / VOICE_RATE,
    peaks: [levels.map(level => Math.round(Math.sqrt(level / reference) * 255) / 255)],
  };
}

export function decodeVoiceUpload(base64: string) {
  const wav = Buffer.from(base64, 'base64');
  if (base64.length > MAX_VOICE_BASE64 || wav.toString('base64') !== base64) {
    throw new AppError('audio_format', 'Formato de audio no compatible.', 415);
  }
  return voicePcm(wav);
}
