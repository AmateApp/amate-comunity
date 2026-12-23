'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { NotificationSignals } from '@/lib/notification-types';

const notes = {
  mention: [784, 1046.5], message: [659.25, 880], reminder: [880, 659.25], completion: [523.25, 659.25, 784],
};
type Sound = keyof typeof notes;
const preferencesChanged = 'amate-notification-sounds';
const fallback = new Map<string, string>();
function read(key: string) {
  try { return fallback.get(key) ?? localStorage.getItem(key); } catch { return fallback.get(key); }
}
function write(key: string, value: string) {
  try { localStorage.setItem(key, value); fallback.delete(key); } catch { fallback.set(key, value); }
}
function preference(userId: string, kind: Sound) {
  // Preserve the existing mute switch in the companion's mailbox.
  return kind === 'message' ? 'amate.scriba.sound.' + userId : 'amate.sound.' + kind + '.' + userId;
}
function subscribe(listener: () => void) {
  window.addEventListener('storage', listener);
  window.addEventListener(preferencesChanged, listener);
  return () => { window.removeEventListener('storage', listener); window.removeEventListener(preferencesChanged, listener); };
}

function chime(context: AudioContext, kind: Sound) {
  const tone = context.createOscillator(), envelope = context.createGain();
  const now = context.currentTime;
  notes[kind].forEach((hz, index) => {
    const start = now + index * .13;
    const duration = index === notes[kind].length - 1 ? .34 : .125;
    tone.frequency.setValueAtTime(hz, start);
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(.05, start + .014);
    envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
  });
  tone.connect(envelope); envelope.connect(context.destination);
  tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
  tone.start(now); tone.stop(now + (notes[kind].length - 1) * .13 + .35);
}

export function useNotificationSounds(userId?: string) {
  const audio = useRef<AudioContext | null>(null);
  const lastPlayed = useRef(-Infinity);
  const previousPoll = useRef<{ userId: string; after: string } | null>(null);
  const muted = useSyncExternalStore(subscribe, () => userId
    ? (Object.keys(notes) as Sound[]).filter(kind => read(preference(userId, kind)) === 'off').join(' ') : '', () => '');
  const unlock = useCallback(() => {
    if (!userId || !window.AudioContext) return;
    try {
      const ctx = audio.current ??= new AudioContext();
      if (ctx.state !== 'running') return ctx.resume();
    } catch { /* Visual notifications still work on devices without audio. */ }
  }, [userId]);
  useEffect(() => {
    previousPoll.current = null;
    if (!userId) return;
    const activate = () => { void unlock()?.catch(() => {}); };
    window.addEventListener('pointerdown', activate, { passive: true });
    window.addEventListener('touchend', activate, { passive: true });
    window.addEventListener('keydown', activate);
    return () => {
      window.removeEventListener('pointerdown', activate);
      window.removeEventListener('touchend', activate);
      window.removeEventListener('keydown', activate);
      void audio.current?.close().catch(() => {}); audio.current = null;
    };
  }, [userId, unlock]);

  const notify = useCallback((kind: Sound, eventId: string) => {
    if (!userId) return;
    const ctx = audio.current;
    if (ctx?.state !== 'running' || read(preference(userId, kind)) === 'off') return;
    // Only an unlocked tab can claim a delivery. Keep a short history for overlapping polls.
    const key = 'amate.sound.played.' + userId;
    const play = () => {
      if (ctx !== audio.current || ctx.state !== 'running' || read(preference(userId, kind)) === 'off') return;
      const id = kind + ':' + eventId;
      const recent = (read(key) ?? '').split('\n');
      if (recent.includes(id)) return;
      write(key, [id, ...recent.slice(0, 23)].join('\n'));
      if (performance.now() - lastPlayed.current < 600) return;
      lastPlayed.current = performance.now();
      chime(ctx, kind);
    };
    if (navigator.locks) void navigator.locks.request(key, play).catch(() => {});
    else play();
  }, [userId]);

  const receive = useCallback((signals: NotificationSignals) => {
    if (!userId) return;
    const previous = previousPoll.current;
    previousPoll.current = { userId, after: signals.observedAt };
    if (previous?.userId !== userId) return;
    for (const kind of ['mention', 'message', 'reminder'] as const) {
      const stamp = signals[kind];
      if (stamp && stamp > previous.after) notify(kind, stamp);
    }
  }, [userId, notify]);

  return useMemo(() => ({
    notify, receive,
    enabled: (kind: Sound) => !muted.includes(kind),
    setEnabled(kind: Sound, enabled: boolean) {
      if (!userId) return;
      write(preference(userId, kind), enabled ? 'on' : 'off');
      window.dispatchEvent(new Event(preferencesChanged));
    },
    async preview(kind: Sound) {
      try {
        await unlock();
        if (audio.current?.state !== 'running') return false;
        chime(audio.current, kind);
        return true;
      } catch { return false; }
    },
  }), [muted, userId, notify, receive, unlock]);
}

export const NotificationSoundContext = createContext<ReturnType<typeof useNotificationSounds> | null>(null);
export function useSounds() {
  const sounds = useContext(NotificationSoundContext);
  if (!sounds) throw new Error('Notification sound provider missing');
  return sounds;
}
