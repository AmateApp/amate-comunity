export type Admission = 'deferred' | 'queued' | 'loading';

let active = 0;
const slots = new EventTarget();
const unusedOffscreen = new Set<() => void>();

export const notifySlots = () => queueMicrotask(() => slots.dispatchEvent(new Event('available')));
export function onAvailable(listener: () => void, signal: AbortSignal) {
  slots.addEventListener('available', listener, { signal });
}
export function reserveSlot(limit: number) {
  for (const suspend of unusedOffscreen) {
    if (active < limit) break;
    suspend();
  }
  if (active >= limit) return false;
  active++;
  return true;
}
export function releaseSlot() { active--; notifySlots(); }

// Inline apps start near the reading viewport. Editor previews always participate.
// An untouched inline app can lend its slot when it moves offscreen.
export function scheduleApplication(surface: HTMLElement | null, signal: AbortSignal, options: {
  start: (retain: () => void) => boolean;
  suspend: () => void;
  status: (phase: Admission) => void;
}) {
  let nearby = !surface || typeof IntersectionObserver === 'undefined';
  let running = false, retained = false, last: Admission | undefined;
  const status = (phase: Admission) => {
    if (last !== phase) { last = phase; options.status(phase); }
  };
  function suspend() {
    if (surface?.matches(':focus-within')) { retain(); return; }
    unusedOffscreen.delete(suspend);
    running = false;
    options.suspend();
    status('deferred');
  }
  function retain() { retained = true; unusedOffscreen.delete(suspend); }
  function update() {
    if (signal.aborted) return;
    if (running) {
      if (nearby || retained) unusedOffscreen.delete(suspend);
      else if (!unusedOffscreen.has(suspend)) { unusedOffscreen.add(suspend); notifySlots(); }
      return;
    }
    if (!nearby || (surface && document.hidden)) { status('deferred'); return; }
    running = options.start(retain);
    status(running ? 'loading' : 'queued');
  }
  const observer = surface && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
    nearby = entries[entries.length - 1].isIntersecting;
    update();
  }, { rootMargin: '120px 0px' }) : null;
  if (surface) {
    observer?.observe(surface);
    document.addEventListener('visibilitychange', update, { signal });
  }
  onAvailable(update, signal);
  signal.addEventListener('abort', () => { observer?.disconnect(); unusedOffscreen.delete(suspend); }, { once: true });
  update();
}
