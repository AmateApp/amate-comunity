import { afterEach, expect, it, vi } from 'vitest';
import { dictationRate } from '../scriba/file-policy';
import { transcribeDictation } from '../scriba/transcription';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('sends validated mono PCM as WAV to private Whisper with the member’s language', async () => {
  vi.stubEnv('AMATE_DICTATION_URL', 'http://dictation:8080/inference');
  const pcm = Buffer.alloc(dictationRate * 2, 24);
  const service = vi.fn(async (url: string, options: RequestInit) => {
    expect(url).toBe(process.env.AMATE_DICTATION_URL);
    expect(options.redirect).toBe('error');
    const fields = options.body as FormData;
    expect(fields.get('language')).toBe('es');
    const recording = fields.get('file') as File;
    expect(recording.type).toBe('audio/wav');
    const wave = Buffer.from(await recording.arrayBuffer());
    expect(wave.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wave.readUInt32LE(24)).toBe(dictationRate);
    expect(wave.readUInt32LE(40)).toBe(pcm.length);
    expect(wave.subarray(44)).toEqual(pcm);
    return Response.json({ text: '  Copia estas filas. ' });
  });
  vi.stubGlobal('fetch', service);
  await expect(transcribeDictation(Buffer.alloc(dictationRate * 2), 'es')).rejects.toMatchObject({ code: 'speech_empty' });
  await expect(transcribeDictation(Buffer.alloc(13), 'es')).rejects.toMatchObject({ code: 'audio_length' });
  expect(service).not.toHaveBeenCalled();
  await expect(transcribeDictation(pcm, 'es')).resolves.toBe('Copia estas filas.');
  expect(service).toHaveBeenCalledOnce();
});
