import { expect, it } from 'vitest';
import { createDocument, getDocumentBlocks, parseMarkdown, readDocument, serializeMarkdown, voiceNoteBlock, VOICE_RATE } from '@amate/editor';
import { analyzeDocument } from '../knowledge/extract';
import { decodeVoiceUpload, voiceWaveform, voiceWav } from '../voice-audio';
import { voicePlayback } from '../voice-notes';

it('keeps a retrievable transcript with its audio reference through Markdown and Yjs', () => {
  const source = { documentId: crypto.randomUUID(), assetId: crypto.randomUUID() };
  const transcript = 'La grabación describe el bosque de niebla.\nstatus:: hablado\n```';
  const block = voiceNoteBlock({ source, transcript });
  const markdown = serializeMarkdown({ type: 'doc', content: [block] });
  const document = createDocument(markdown);
  const view = readDocument(document);
  expect(view.markdown).toBe(markdown);
  expect(parseMarkdown(view.markdown).content).toEqual([block]);
  expect(getDocumentBlocks(document)[0]).toMatchObject({ type: 'voiceNote', id: expect.any(String) });
  const indexed = analyzeDocument('Audio', view.sections);
  expect(indexed.fields).not.toHaveProperty('status');
  expect(indexed.chunks.map(chunk => chunk.content).join(' ')).toContain('bosque de niebla');
  expect(indexed.chunks.map(chunk => chunk.content).join(' ')).not.toContain(source.assetId);
  document.destroy();
});

it('validates uploaded audio and serves valid byte ranges for playback', async () => {
  const pcm = Buffer.alloc(VOICE_RATE * 2, 32);
  const wav = voiceWav(pcm);
  expect(decodeVoiceUpload(wav.toString('base64'))).toEqual(pcm);
  expect(() => decodeVoiceUpload(Buffer.from('RIFF').toString('base64'))).toThrow();
  expect(() => decodeVoiceUpload(voiceWav(pcm.subarray(2)).toString('base64'))).toThrow();
  const range = voicePlayback(wav, 'bytes=0-1');
  expect(range.status).toBe(206);
  expect(range.headers.get('content-range')).toBe(`bytes 0-1/${wav.length}`);
  expect(await range.text()).toBe('RI');
  expect(voicePlayback(wav, `bytes=${wav.length}-`).status).toBe(416);
});


it('projects silence and recorded sound into their original time ranges', () => {
  const pcm = Buffer.alloc(VOICE_RATE * 2 * 3);
  for (let sample = VOICE_RATE; sample < VOICE_RATE * 2; sample++) {
    pcm.writeInt16LE(sample % 2 ? 1200 : -1200, sample * 2);
  }
  const { duration, peaks: [peaks] } = voiceWaveform(voiceWav(pcm));
  expect(duration).toBe(3);
  expect(peaks).toHaveLength(96);
  expect(peaks!.slice(0, 32)).toEqual(Array(32).fill(0));
  expect(peaks!.slice(32, 64)).toEqual(Array(32).fill(1));
  expect(peaks!.slice(64)).toEqual(Array(32).fill(0));
});
