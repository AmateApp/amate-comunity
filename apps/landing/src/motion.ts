import { animate, inView, stagger } from 'motion';

export const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const ease = [0.22, 1, 0.36, 1] as const;

export function introducePage() {
  if (reducedMotion.matches) return;
  animate('.hero h1 > span', { opacity: [.3, 1], y: [12, 0] }, { duration: .6, ease, delay: stagger(.08) });

  inView('.feature, .knowledge, .devices, .closing', section => {
    if (reducedMotion.matches) return;
    animate(section.children, { y: [24, 0], opacity: [.5, 1] }, { duration: .6, ease, delay: stagger(.07) });
  }, { margin: '0px 0px -6% 0px' });
}
