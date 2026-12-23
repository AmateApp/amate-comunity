'use client';

import { useSyncExternalStore } from 'react';

function subscribeVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

export function usePageVisible() {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible', () => true);
}

const reducedMotion = '(prefers-reduced-motion: reduce)';

function subscribeMotion(notify: () => void) {
  const media = window.matchMedia(reducedMotion);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribeMotion, () => window.matchMedia(reducedMotion).matches, () => false);
}
