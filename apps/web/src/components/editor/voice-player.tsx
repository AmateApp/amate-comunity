'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { Download, Ellipsis, Gauge, Pause, Play, Volume2 } from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
import { useActiveTheme } from '../theme-toggle';
import palette from '@/lib/amate-colors.json';
import { useT } from '@/i18n/client';
import type { voiceWaveform } from '@/lib/voice-audio';
import { request } from '../workspace/types';
import './voice-note.css';

const Waveform = dynamic(() => import('@wavesurfer/react').then(module => module.default), { ssr: false });
type WaveformData = ReturnType<typeof voiceWaveform>;
const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function voiceTime(seconds: number) {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function VoicePlayer({ url }: { url: string }) {
  const t = useT();
  const colors = palette[useActiveTheme()];
  const root = useRef<HTMLDivElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const [media, setMedia] = useState<HTMLAudioElement | null>(null);
  const [waveform, setWaveform] = useState<WaveformData | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [volume, setVolume] = useState(1);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = () => void request<WaveformData>(url + '?view=waveform', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setWaveform(data); })
      .catch(() => { /* Native controls remain available. */ });
    if (!root.current || typeof IntersectionObserver === 'undefined') {
      load();
      return () => controller.abort();
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    }, { rootMargin: '160px' });
    observer.observe(root.current);
    return () => { observer.disconnect(); controller.abort(); };
  }, [url]);

  async function togglePlayback() {
    if (!media) return;
    if (!media.paused) { media.pause(); return; }
    try { await media.play(); setError(false); }
    catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setError(true);
    }
  }

  function seek(value: number) {
    if (!media) return;
    media.currentTime = value;
    setPosition(value);
  }
  function changeSpeed(value: number) {
    if (!media) return;
    media.playbackRate = value;
    setSpeed(media.playbackRate);
  }

  const duration = waveform?.duration ?? 0;
  return <div className="voice-player" ref={root}>
    <div className="voice-note-heading">
      <span>{t('Nota de voz')}</span>
      <Popover.Root>
        <Popover.Trigger asChild><button type="button" className="voice-options-trigger" aria-label={t('Opciones de audio')} title={t('Opciones de audio')}>
          <Ellipsis size={20} aria-hidden="true" /></button></Popover.Trigger>
        <Popover.Portal><Popover.Content ref={options} tabIndex={-1} className="voice-player-menu" align="end" sideOffset={3}
          collisionPadding={10} aria-label={t('Opciones de audio')} onOpenAutoFocus={event => {
            event.preventDefault();
            options.current?.focus({ preventScroll: true });
          }}>
          <label><Gauge size={16} aria-hidden="true" /><span>{t('Velocidad')}</span>
            <select aria-label={t('Velocidad de reproducción')} value={speed} onChange={event => changeSpeed(Number(event.currentTarget.value))}>
              {speeds.map(value => <option key={value} value={value}>{value}×</option>)}</select></label>
          <label><Volume2 size={16} aria-hidden="true" /><span>{t('Volumen')}</span>
            <input type="range" min={0} max={1} step={0.1} value={volume} onChange={event => {
              if (!media) return;
              media.volume = event.currentTarget.valueAsNumber;
              setVolume(media.volume);
            }} /></label>
          <a href={url} download="voice-note.wav"><Download size={16} aria-hidden="true" />{t('Descargar audio')}</a>
        </Popover.Content></Popover.Portal>
      </Popover.Root>
    </div>
    <audio ref={setMedia} controls={!waveform} hidden={Boolean(waveform)} preload="none" src={url} aria-label={t('Nota de voz')}
      onRateChange={event => setSpeed(event.currentTarget.playbackRate)} onVolumeChange={event => setVolume(event.currentTarget.volume)}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={event => setPosition(event.currentTarget.currentTime)} onError={() => { setWaveform(null); setError(true); }} />
    {waveform && media && <div className="voice-player-controls">
      <button type="button" className="voice-player-toggle" aria-label={t(playing ? 'Pausar audio' : 'Reproducir audio')}
        onClick={() => void togglePlayback()}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button>
      <div className="voice-player-timeline">
        <div aria-hidden="true"><Waveform media={media} peaks={waveform.peaks} duration={duration}
          height={31} barWidth={2} barGap={3} barRadius={1} barMinHeight={2} cursorWidth={0} interact={false}
          waveColor={colors.muted} progressColor={colors.brand}
          onError={() => setWaveform(null)} /></div>
        <input type="range" aria-label={t('Posición del audio')} aria-valuetext={t('{{elapsed}} de {{duration}}', {
          elapsed: voiceTime(position), duration: voiceTime(duration),
        })} min={0} max={duration} step="any" value={Math.min(position, duration)}
          onChange={event => seek(event.currentTarget.valueAsNumber)} onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            event.stopPropagation();
            seek(Math.max(0, Math.min(duration, position + (event.key === 'ArrowRight' ? 1 : -1))));
          }} />
      </div>
      <button type="button" className="voice-player-speed" aria-label={t('Cambiar velocidad ({{speed}}×)', { speed })}
        onClick={() => changeSpeed(speeds[(speeds.indexOf(speed) + 1) % speeds.length])}>{speed}×</button>
      <span className="voice-player-time">{voiceTime(position)} / {voiceTime(duration)}</span>
    </div>}
    {error && <span className="voice-note-error" role="alert">{t('No se pudo reproducir el audio.')}</span>}
  </div>;
}
