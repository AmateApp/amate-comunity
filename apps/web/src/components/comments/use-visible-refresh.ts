'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** Refresh only visible conversations, preserving editing and background-tab battery. */
export function useVisibleRefresh(element: RefObject<HTMLElement | null>, refresh: () => Promise<unknown>, enabled = true) {
  const callback = useRef(refresh);
  callback.current = refresh;
  useEffect(() => {
    const target = element.current;
    if (!target || !enabled) return;
    let visible = false, pending = false, stopped = false;
    async function tick() {
      if (stopped || pending || !visible || document.visibilityState !== 'visible') return;
      pending = true;
      try { await callback.current(); } catch { /* Existing pagination retry remains available. */ }
      finally { pending = false; }
    }
    const observer = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); });
    observer.observe(target);
    const timer = setInterval(() => void tick(), 30_000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => { stopped = true; observer.disconnect(); clearInterval(timer); document.removeEventListener('visibilitychange', tick); window.removeEventListener('focus', tick); };
  }, [element, enabled]);
}
