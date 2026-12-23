import { animate } from 'motion/mini';
import { useEffect, useRef, useState } from 'react';
import { AmateAgentMotion } from '../brand-motion';
import { useReducedMotion } from '../brand-motion/playback';

const sleepAfter = 120_000;

export function CompanionGaze() {
  const eyes = useRef<SVGGElement>(null);
  const reduced = useReducedMotion();
  const [sleeping, setSleeping] = useState(false);

  useEffect(() => {
    const face = eyes.current?.ownerSVGElement;
    if (!face) return;
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let lastActivity = Date.now();
    let asleep = false;
    let timer = window.setTimeout(checkIdle, sleepAfter);

    function checkIdle() {
      const remaining = sleepAfter - (Date.now() - lastActivity);
      if (remaining > 0) {
        timer = window.setTimeout(checkIdle, remaining);
        return;
      }
      asleep = true;
      setSleeping(true);
    }

    function wake() {
      lastActivity = Date.now();
      if (!asleep) return;
      asleep = false;
      setSleeping(false);
      timer = window.setTimeout(checkIdle, sleepAfter);
    }

    const follow = (event: PointerEvent) => {
      wake();
      if (event.pointerType === 'touch' || motionPreference.matches) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = face.getBoundingClientRect();
        const dx = event.clientX - rect.left - rect.width / 2;
        const dy = event.clientY - rect.top - rect.height / 2;
        // Limit travel in the 64-unit viewBox so both eyes stay inside the ring.
        const distance = Math.hypot(dx, dy, 70);
        face.style.setProperty('--look-x', 5 * dx / distance + 'px');
        face.style.setProperty('--look-y', 6 * dy / distance + 'px');
      });
    };

    const lookAhead = () => {
      cancelAnimationFrame(frame);
      face.style.removeProperty('--look-x');
      face.style.removeProperty('--look-y');
    };

    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    window.addEventListener('pointermove', follow, options);
    window.addEventListener('pointerout', event => {
      if (event.relatedTarget === null) lookAhead();
    }, options);
    window.addEventListener('blur', lookAhead, { signal: controller.signal });
    for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      window.addEventListener(event, wake, options);
    }
    return () => {
      controller.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    const target = eyes.current;
    if (!target || reduced) return;
    const animation = sleeping
      ? animate(target, { transform: 'scaleY(.3)' }, { duration: .45, ease: 'easeInOut' })
      : animate(target, { transform: ['scaleY(1)', 'scaleY(1)', 'scaleY(.16)', 'scaleY(1)', 'scaleY(1)'] },
        { duration: 5.3, times: [0, .56, .577, .6, 1], ease: 'easeInOut', repeat: Infinity });
    return () => {
      animation.cancel();
      target.style.removeProperty('transform');
    };
  }, [sleeping, reduced]);

  return <span className="companion-gaze" data-sleeping={sleeping} aria-hidden="true">
    <AmateAgentMotion size={24} eyesRef={eyes} />
    {sleeping && <span className="companion-snooze"><span>z</span><span>z</span><span>z</span></span>}
  </span>;
}
