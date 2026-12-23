import { VOICE_RATE, VOICE_SECONDS } from '@amate/editor';

// The browser decodes its own recording format. Amate stores normalized mono PCM.
export async function monoPcm(blob: Blob, trim = true) {
  const decoded = await new OfflineAudioContext(1, 1, VOICE_RATE).decodeAudioData(await blob.arrayBuffer());
  const limit = VOICE_RATE * VOICE_SECONDS;
  if (decoded.length < VOICE_RATE || (!trim && decoded.length > limit)) throw new Error('Graba entre un segundo y un minuto de voz.');
  const length = Math.min(decoded.length, limit);
  const pcm = new DataView(new ArrayBuffer(length * 2));
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
  for (let index = 0; index < length; index++) {
    const sample = channels.reduce((sum, channel) => sum + channel[index], 0) / channels.length;
    pcm.setInt16(index * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  }
  return pcm.buffer;
}
