import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { AppError } from '../errors';
import type { Locale } from '../../i18n/locale';
import { validateVoicePcm, voiceWav } from '../voice-audio';

let transcribing = false;

async function loadRecognizer() {
  const { pipeline } = await import('@huggingface/transformers');
  const local = join(/* turbopackIgnore: true */ process.cwd(), '.models');
  // Only model weights are cached. The signed-in member's samples stay in memory.
  return pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', {
    revision: '5332fcc35e32a33b86612b9a57a89be7906102b1', dtype: 'q8',
    cache_dir: !process.env.VERCEL && existsSync(local) ? local : join(tmpdir(), 'amate-dictation'),
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false },
  });
}

// whisper.cpp accepts WAV. Construct a fixed PCM header from the validated mono samples.
async function localSpeech(url: string, pcm: Buffer, language: Locale) {
  const body = new FormData();
  body.set('file', new Blob([Uint8Array.from(voiceWav(pcm))], { type: 'audio/wav' }), 'dictation.wav');
  body.set('language', language);
  body.set('response_format', 'json');
  const response = await fetch(url, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(100_000) });
  if (!response.ok) throw new Error('Speech service unavailable');
  const result = await response.json();
  return typeof result.text === 'string' ? result.text.trim() : '';
}

export async function transcribeDictation(pcm: Buffer, language: Locale) {
  validateVoicePcm(pcm);
  if (transcribing) throw new AppError('speech_busy', 'La transcripción está ocupada. Inténtalo de nuevo en un momento.', 429);
  const samples = new Float32Array(pcm.length / 2);
  let energy = 0;
  for (let i = 0; i < samples.length; i++) {
    samples[i] = pcm.readInt16LE(i * 2) / 32768;
    energy += samples[i] * samples[i];
  }
  if (Math.sqrt(energy / samples.length) < 0.001) throw new AppError('speech_empty', 'No se detectó voz. Intenta dictar de nuevo.');
  transcribing = true;
  let asr: AutomaticSpeechRecognitionPipeline | undefined;
  try {
    let text: string | undefined;
    if (process.env.AMATE_DICTATION_URL) {
      text = await localSpeech(process.env.AMATE_DICTATION_URL, pcm, language);
    } else {
      asr = await loadRecognizer();
      const result = await asr(samples, { language: language === 'es' ? 'spanish' : 'english', task: 'transcribe',
        chunk_length_s: 25, stride_length_s: 4, max_new_tokens: 180, repetition_penalty: 1.05 });
      text = (Array.isArray(result) ? result[0]?.text : result.text)?.trim();
    }
    if (!text) throw new AppError('speech_empty', 'No se detectó voz. Intenta dictar de nuevo.');
    return text;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('speech_unavailable', 'No se pudo transcribir el dictado. Inténtalo de nuevo.', 503);
  } finally {
    // Release the native sessions after each message. The next dictation reuses the cached weights.
    try { await asr?.dispose(); } finally { transcribing = false; }
  }
}
