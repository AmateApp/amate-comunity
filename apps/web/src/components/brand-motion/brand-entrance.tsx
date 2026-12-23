'use client';

import { appName } from '@/lib/app-name';
import { useEffect, useRef, useState } from 'react';
import { AmateLogoMotion } from './AmateLogoMotion';
import { usePageVisible, useReducedMotion } from './playback';

export function BrandEntrance({ size }: { size: number }) {
  const visible = usePageVisible();
  const reduced = useReducedMotion();
  const logo = useRef<SVGSVGElement>(null);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    // The server-rendered entrance can finish before React attaches animationend.
    const animations = logo.current?.getAnimations?.({ subtree: true });
    if (!animations) return;
    let mounted = true;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (mounted) setFinished(true);
    });
    return () => { mounted = false; };
  }, []);
  if (reduced && !finished) setFinished(true);
  return <AmateLogoMotion ref={logo} variant="horizontal" motion={finished ? 'static' : 'enter'} size={size} paused={!visible} label={appName}
    onAnimationEnd={event => { if (event.animationName === 'am-motion-ring-enter') setFinished(true); }} />;
}
