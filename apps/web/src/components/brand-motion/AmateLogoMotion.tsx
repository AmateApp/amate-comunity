import type { AnimationEventHandler, Ref } from 'react';
import { AmateWordmark } from './AmateWordmark';

type Props = {
  ref?: Ref<SVGSVGElement>;
  variant?: 'symbol' | 'horizontal';
  motion?: 'static' | 'enter' | 'loading';
  size: number;
  paused?: boolean;
  label?: string;
  onAnimationEnd?: AnimationEventHandler<SVGSVGElement>;
};

export function AmateLogoMotion({ ref, variant = 'symbol', motion = 'static', size, paused = false, label, onAnimationEnd }: Props) {
  const width = variant === 'horizontal' ? 455 : 120;
  return (
    <svg ref={ref} className="am-motion-logo" data-motion={motion} data-paused={paused} fill="currentColor"
      viewBox={`0 0 ${width} 120`} width={size * width / 120} height={size}
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false" onAnimationEnd={onAnimationEnd}>
      <g className="am-motion-part am-motion-logo-disc"><circle cx="38" cy="82" r="27" /></g>
      <g className="am-motion-part am-motion-logo-ring">
        <path fillRule="evenodd" d="M55 38a27 27 0 1 0 54 0a27 27 0 1 0 -54 0Z M63 38a19 19 0 1 0 38 0a19 19 0 1 0 -38 0Z" />
      </g>
      {variant === 'horizontal' && <g className="am-motion-part am-motion-logo-wordmark"><AmateWordmark /></g>}
    </svg>
  );
}
