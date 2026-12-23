'use client';
import { useEffect, useRef, useState } from 'react';
import { Check, LoaderCircle, Mic, X } from 'lucide-react';
import { useT } from '@/i18n/client';
import { dictationSeconds } from '@/lib/scriba/file-policy';
import { request } from '../workspace/types';
import { monoPcm } from '../editor/audio-pcm';
import { ChatTooltip } from './chat-tooltip';

type Capture = {
  controller: AbortController; recorder?: MediaRecorder; stream?: MediaStream; context?: AudioContext;
  meter?: ReturnType<typeof setInterval>; timeout?: ReturnType<typeof setTimeout>;
};

function release(capture: Capture) {
  clearInterval(capture.meter); clearTimeout(capture.timeout);
  if (capture.recorder?.state === 'recording') capture.recorder.stop();
  capture.stream?.getTracks().forEach(track => track.stop());
  if (capture.context && capture.context.state !== 'closed') void capture.context.close().catch(() => undefined);
}

export function Dictation({ url, disabled, onBusy, onText, onError }: {
  url: string; disabled: boolean; onBusy: (busy: boolean) => void; onText: (value: string) => void; onError: (value: string) => void;
}) {
  const t = useT();
  const active = useRef<Capture | null>(null);
  const [phase, setPhase] = useState<'idle' | 'opening' | 'recording' | 'transcribing'>('idle');
  const [seconds, setSeconds] = useState(0), [levels, setLevels] = useState<number[]>([]);
  useEffect(() => () => {
    const capture = active.current;
    if (capture) { active.current = null; capture.controller.abort(); release(capture); onBusy(false); }
  }, [onBusy]);

  function finish(capture: Capture) {
    if (active.current !== capture) return;
    active.current = null; capture.controller.abort(); release(capture);
    setPhase('idle'); onBusy(false);
  }

  async function start() {
    if (disabled || active.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof OfflineAudioContext === 'undefined') {
      onError(t('El dictado necesita un navegador con acceso al micrófono en HTTPS o localhost.')); return;
    }
    const capture: Capture = { controller: new AbortController() };
    active.current = capture; onBusy(true); onError(''); setPhase('opening'); setSeconds(0); setLevels(Array(22).fill(0));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false });
      if (active.current !== capture) { stream.getTracks().forEach(track => track.stop()); return; }
      capture.stream = stream;
      const ctx = new AudioContext(); capture.context = ctx;
      const analyser = ctx.createAnalyser(); analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      await ctx.resume();
      if (active.current !== capture) return;
      const recorder = new MediaRecorder(stream); capture.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { if (active.current === capture) { onError(t('No se pudo grabar la voz.')); finish(capture); } };
      recorder.onstop = async () => {
        if (active.current !== capture) return;
        clearInterval(capture.meter); clearTimeout(capture.timeout);
        stream.getTracks().forEach(track => track.stop());
        void ctx.close().catch(() => undefined);
        setPhase('transcribing');
        try {
          const body = await monoPcm(new Blob(chunks, { type: recorder.mimeType }));
          const result = await request<{ text: string }>(url + '/dictation', {
            method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' }, signal: capture.controller.signal,
          });
          if (active.current === capture) onText(result.text);
        } catch (error) { if (active.current === capture) onError((error as Error).message); }
        finally { finish(capture); }
      };
      const started = performance.now(), samples = new Uint8Array(analyser.fftSize);
      recorder.start(400); setPhase('recording');
      capture.meter = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample - 128)), 0);
        setLevels(values => [...values.slice(1), Math.min(1, peak / 60)]);
        setSeconds(Math.floor((performance.now() - started) / 1000));
      }, 120);
      capture.timeout = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, dictationSeconds * 1000);
    } catch (error) {
      if (active.current === capture) {
        onError(t(error instanceof DOMException && error.name === 'NotAllowedError' ? 'Permite el acceso al micrófono para dictar.' : 'No se pudo grabar la voz.'));
        finish(capture);
      }
    }
  }

  if (phase === 'idle') return <ChatTooltip label={t('Dictar hasta un minuto')} canDisable>
    <button type="button" className="icon-button scriba-mic" aria-label={t('Dictar mensaje')}
      aria-pressed={false} disabled={disabled} onClick={() => void start()}><Mic size={17}/></button>
  </ChatTooltip>;
  return <div className="scriba-dictation">
    <span role="status" className="scriba-record-status">
      {phase === 'recording' ? <><i aria-hidden="true"/><span className="sr-only">{t('Grabando')}</span>
        <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time></> :
        <><LoaderCircle size={15} className="scriba-spinner"/>{t(phase === 'opening' ? 'Abriendo micrófono…' : 'Transcribiendo…')}</>}
    </span>
    {phase === 'recording' && <span className="scriba-wave" aria-hidden="true">{levels.map((v, i) => <i key={i} style={{ height: (3 + v * 19) + 'px' }}/>)}</span>}
    <ChatTooltip label={t('Cancelar dictado')}>
      <button type="button" className="icon-button" aria-label={t('Cancelar dictado')} onClick={() => active.current && finish(active.current)}><X size={16}/></button>
    </ChatTooltip>
    {phase === 'recording' && <ChatTooltip label={t('Terminar y transcribir')}>
      <button type="button" className="scriba-send" aria-label={t('Terminar y transcribir')}
        onClick={() => { const r = active.current?.recorder; if (r?.state === 'recording') r.stop(); }}><Check size={16}/></button>
    </ChatTooltip>}
  </div>;
}
