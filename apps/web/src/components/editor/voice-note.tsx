'use client';

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { ChevronDown, Mic, Pause, Play, Square, Upload } from 'lucide-react';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { decodeVoiceNote, DocumentVoiceNote, VOICE_SECONDS, voiceNoteBlock, voiceNoteUrl, type VoiceNote } from '@amate/editor';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { CompanionMark } from '../brand-mark';
import { useT } from '@/i18n/client';
import { operationId, request } from '../workspace/types';
import { monoPcm } from './audio-pcm';
import { VoicePlayer, voiceTime } from './voice-player';

type Source = NonNullable<VoiceNote['source']>;
type Capture = {
  stream: MediaStream;
  recorder: MediaRecorder;
  timer?: ReturnType<typeof setTimeout>;
  startedAt: number;
  elapsed: number;
  meter?: AnalyserNode;
};
type Draft = { pcm: ArrayBuffer; operation: string };
type Phase = 'opening' | 'recording' | 'paused' | 'saving' | 'transcribing';
const silentWave: number[] = Array(56).fill(0);
const audioControls = 'button, input:not([hidden]), select, a[href], summary, audio[controls]';

function release({ stream, recorder, timer, meter }: Capture) {
  clearTimeout(timer);
  recorder.ondataavailable = recorder.onstop = recorder.onerror = recorder.onpause = recorder.onresume = null;
  if (recorder.state !== 'inactive') recorder.stop();
  for (const track of stream.getTracks()) track.stop();
  if (meter) void (meter.context as AudioContext).close().catch(() => {});
}

function VoiceNoteView({ editor, getPos, node, extension, updateAttributes }: NodeViewProps) {
  const t = useT();
  const documentId: string = extension.options.documentId;
  const note = decodeVoiceNote(node.attrs.voice);
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState(silentWave);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const resumeOnKeep = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const pointerFocus = useRef(false);
  const capture = useRef<Capture | null>(null);
  const pending = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const editable = editor.isEditable && Boolean(documentId);
  const capturing = phase === 'recording' || phase === 'paused';

  function selectNote() {
    if (!editable || editor.isDestroyed) return;
    const pos = getPos();
    const selection = editor.state.selection;
    if (typeof pos === 'number' && !(selection instanceof NodeSelection && selection.from === pos)) {
      editor.commands.setNodeSelection(pos);
    }
  }
  function focusControl(event: PointerEvent<HTMLDivElement>) {
    const target = event.target;
    if (event.button !== 0 || !(target instanceof Element) || !event.currentTarget.contains(target)) return;
    // Keep the mobile toolbar in place until the tap lands on its original control.
    pointerFocus.current = true;
    (target.closest<HTMLElement>(audioControls) ?? event.currentTarget).focus({ preventScroll: true });
    pointerFocus.current = false;
  }

  function stopCapture() {
    const current = capture.current;
    capture.current = null;
    if (current) release(current);
  }

  useEffect(() => {
    return () => { pending.current?.abort(); stopCapture(); };
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const samples = new Uint8Array(256);
    const interval = setInterval(() => {
      const current = capture.current;
      if (!current) return;
      setElapsed(current.elapsed + performance.now() - current.startedAt);
      if (!current.meter) return;
      current.meter.getByteTimeDomainData(samples);
      const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value - 128)), 0);
      setLevels(previous => [...previous.slice(1), Math.min(1, peak / 64)]);
    }, 120);
    return () => clearInterval(interval);
  }, [phase]);

  function begin(next: Phase) {
    if (pending.current || !editor.isEditable) return null;
    const controller = new AbortController();
    pending.current = controller;
    if (card.current?.contains(document.activeElement)) card.current.focus({ preventScroll: true });
    setError('');
    setPhase(next);
    return controller;
  }

  function finish(controller: AbortController) {
    if (pending.current !== controller) return;
    pending.current = null;
    stopCapture();
    setPhase(null);
  }

  function cancel() {
    if (!pending.current) return;
    pending.current.abort();
    finish(pending.current);
  }
  function askDiscard() {
    const recorder = capture.current?.recorder;
    resumeOnKeep.current = recorder?.state === 'recording';
    if (recorder?.state === 'recording') recorder.pause();
    setDiscardOpen(true);
  }
  function keepTake() {
    setDiscardOpen(false);
    const recorder = capture.current?.recorder;
    if (resumeOnKeep.current && recorder?.state === 'paused') recorder.resume();
  }
  function togglePause() {
    const recorder = capture.current?.recorder;
    if (recorder?.state === 'recording') recorder.pause();
    else if (recorder?.state === 'paused') recorder.resume();
  }
  function endTake() {
    const recorder = capture.current?.recorder;
    if (recorder && recorder.state !== 'inactive') {
      card.current?.focus({ preventScroll: true });
      recorder.stop();
    }
  }

  function commit(next: VoiceNote) {
    const position = getPos();
    const current = typeof position === 'number' ? editor.state.doc.nodeAt(position) : null;
    if (!editor.isEditable || !current || current.type !== node.type || current.attrs.voice !== node.attrs.voice) {
      throw new Error('La nota de voz cambió. Inténtalo de nuevo.');
    }
    updateAttributes(voiceNoteBlock(next).attrs);
  }

  async function save(controller: AbortController, take: Draft) {
    const source = await request<Source>(`/api/documents/${documentId}/voice`, {
      method: 'POST', body: take.pcm, signal: controller.signal,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Operation-Id': take.operation },
    });
    if (!controller.signal.aborted) {
      commit({ source, transcript: '' });
      setDraft(null);
    }
  }

  async function processAudio(controller: AbortController, blob: Blob | null, recording = false) {
    setPhase('saving');
    try {
      const take = blob ? { pcm: await monoPcm(blob, recording), operation: operationId() } : draft;
      if (!take || controller.signal.aborted) return;
      setDraft(take);
      await save(controller, take);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof DOMException ? 'No se pudo leer el audio.' : (failure as Error).message);
      }
    } finally {
      finish(controller);
    }
  }

  async function record() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof OfflineAudioContext === 'undefined') {
      setError('La nota de voz necesita acceso al micrófono en HTTPS o localhost.');
      return;
    }
    const controller = begin('opening');
    if (!controller) return;
    setElapsed(0);
    setLevels(silentWave);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
      if (controller.signal.aborted) { stream.getTracks().forEach(track => track.stop()); return; }
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { setError('No se pudo grabar la voz.'); finish(controller); };
      recorder.onstop = () => {
        stopCapture();
        if (!controller.signal.aborted) void processAudio(controller, new Blob(chunks, { type: recorder.mimeType }), true);
      };
      const take: Capture = { stream, recorder, startedAt: 0, elapsed: 0 };
      const startSegment = () => {
        take.startedAt = performance.now();
        take.timer = setTimeout(() => {
          if (recorder.state === 'recording') recorder.stop();
        }, Math.max(0, VOICE_SECONDS * 1000 - take.elapsed));
        setPhase('recording');
      };
      recorder.onpause = () => {
        clearTimeout(take.timer);
        take.elapsed += performance.now() - take.startedAt;
        setElapsed(take.elapsed);
        setPhase('paused');
      };
      recorder.onresume = startSegment;
      recorder.start(400);
      capture.current = take;
      startSegment();
      // A visual meter is optional. Recording still works when Web Audio is unavailable.
      if (typeof AudioContext !== 'undefined') {
        let context: AudioContext | undefined;
        try {
          context = new AudioContext();
          const meter = context.createAnalyser();
          meter.fftSize = 256;
          context.createMediaStreamSource(stream).connect(meter);
          take.meter = meter;
          void context.resume().catch(() => {});
        } catch { if (context) void context.close().catch(() => {}); }
      }
    } catch (failure) {
      stream?.getTracks().forEach(track => track.stop());
      if (!controller.signal.aborted) {
        setError(failure instanceof DOMException && failure.name === 'NotAllowedError' ? 'Permite el acceso al micrófono para grabar.' : 'No se pudo grabar la voz.');
        finish(controller);
      }
    }
  }

  async function transcribe(source: Source) {
    const controller = begin('transcribing');
    if (!controller) return;
    try {
      const { transcript } = await request<{ transcript: string }>(voiceNoteUrl(source), { method: 'POST', signal: controller.signal });
      if (!controller.signal.aborted) {
        commit({ source, transcript });
        setTranscriptOpen(true);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    } finally { finish(controller); }
  }

  if (!note.source && !editable) return <NodeViewWrapper hidden />;
  return <NodeViewWrapper ref={card} className="voice-note" contentEditable={false} tabIndex={-1} role="group" aria-label={t('Nota de voz')}
    onPointerDownCapture={focusControl} onFocusCapture={() => { if (!pointerFocus.current) selectNote(); }}
    onClickCapture={selectNote}
    onMouseDown={(event: MouseEvent<HTMLDivElement>) => {
      // Safari moves focus from a tapped button to the card on mousedown, shifting the toolbar before click.
      if (event.target instanceof Element && event.currentTarget.contains(event.target) && !event.target.closest('input, select, audio')) event.preventDefault();
    }}>
    {note.source ? <>
      <VoicePlayer key={voiceNoteUrl(note.source)} url={voiceNoteUrl(note.source)} />
      {note.transcript ? <details className="voice-note-transcript" open={transcriptOpen} onToggle={event => setTranscriptOpen(event.currentTarget.open)}>
        <summary><CompanionMark size={21} />{t('Transcripción')}<ChevronDown size={14} aria-hidden="true" /></summary>
        <p>{note.transcript}</p>
      </details> : editable && (phase === 'transcribing'
        ? <span className="voice-agent-status" role="status"><CompanionMark size={21} />{t('Ambar está transcribiendo…')}</span>
        : <button type="button" className="voice-transcribe" aria-label={t(error ? 'Reintentar transcripción con Ambar' : 'Transcribir con Ambar')}
          title={t('Transcribir con Ambar')} onClick={() => note.source && void transcribe(note.source)}>
          <CompanionMark size={21} />{t(error ? 'Reintentar' : 'Transcribir')}</button>)}
    </> : editable && <>
      <div className="voice-note-heading">
        {capturing ? <span role="status" className="voice-record-state" data-paused={phase === 'paused'}>
          <i aria-hidden="true" />{t(phase === 'paused' ? 'En pausa' : 'Grabando')}</span> : <span>{t('Nota de voz')}</span>}
        {capturing ? <time>{voiceTime(Math.min(elapsed / 1000, VOICE_SECONDS))} / {voiceTime(VOICE_SECONDS)}</time>
          : <span className="voice-note-hint">{t('Hasta 1 min')}</span>}
      </div>
      <input type="file" ref={fileInput} accept="audio/*,.wav,.m4a,.ogg,.webm" hidden onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) { setError('El archivo de audio supera 8 MB.'); return; }
        const controller = begin('saving');
        if (controller) void processAudio(controller, file);
      }} />
      {capturing && <div className="voice-record-wave" aria-hidden="true">
        {levels.map((level, i) => <i key={i} style={{ height: 3 + level * 25 }} />)}
      </div>}
      <div className={capturing ? 'voice-record-actions' : 'voice-create-actions'}>
        {!phase && (draft ? <>
          <Button onClick={() => {
            const controller = begin('saving');
            if (controller) void processAudio(controller, null);
          }}>{t('Reintentar guardado')}</Button>
          <Button variant="ghost" onClick={askDiscard}>{t('Descartar')}</Button>
        </> : <>
          <Button onClick={() => void record()}><Mic size={17} aria-hidden="true" />{t('Grabar')}</Button>
          <Button variant="ghost" onClick={() => fileInput.current?.click()}><Upload size={17} aria-hidden="true" />{t('Adjuntar')}</Button>
        </>)}
        {phase === 'opening' && <><span className="voice-note-status" role="status">{t('Abriendo micrófono…')}</span><Button variant="ghost" onClick={cancel}>{t('Cancelar')}</Button></>}
        {phase === 'saving' && <span className="voice-note-status" role="status">{t('Guardando audio…')}</span>}
        {capturing && <><Button variant="ghost" className="voice-cancel" onClick={askDiscard}>{t('Cancelar')}</Button>
          <Button variant="ghost" onClick={togglePause}>
            {phase === 'recording' ? <Pause size={15} fill="currentColor" aria-hidden="true" /> : <Play size={15} fill="currentColor" aria-hidden="true" />}
            {t(phase === 'recording' ? 'Pausar' : 'Continuar')}</Button>
          <Button onClick={endTake}><Square size={13} fill="currentColor" aria-hidden="true" />{t('Terminar')}</Button></>}
      </div>
    </>}
    {error && <span className="voice-note-error" role="alert">{t(error)}</span>}
    {discardOpen && <Dialog open title={t('¿Descartar la grabación?')} description={t('La toma aún no se ha guardado.')}
      className="voice-discard-dialog" onOpenChange={open => { if (!open) keepTake(); }}
      onCloseAutoFocus={event => { event.preventDefault(); card.current?.focus({ preventScroll: true }); }}>
      <div className="dialog-actions"><Button variant="ghost" onClick={keepTake}>{t('Conservar')}</Button>
        <Button variant="danger" onClick={() => { setDiscardOpen(false); cancel(); setDraft(null); setError(''); }}>{t('Descartar')}</Button></div>
    </Dialog>}
  </NodeViewWrapper>;
}

export const ClientVoiceNote = DocumentVoiceNote.extend<{ documentId: string }>({
  addOptions: () => ({ documentId: '' }),
  addNodeView() {
    return ReactNodeViewRenderer(VoiceNoteView, {
      stopEvent: ({ event }) => event.target instanceof Element && Boolean(event.target.closest('.voice-note')) &&
        !event.type.startsWith('drag') && event.type !== 'drop',
    });
  },
});
