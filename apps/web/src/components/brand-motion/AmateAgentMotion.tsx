import type { AnimationEventHandler, Ref } from 'react';

type Phase = 'idle' | 'waiting' | 'reading' | 'writing' | 'presenting' | 'answering' | 'done' | 'failed';

const motions = {
  idle: 'static', waiting: 'working', reading: 'working', writing: 'working', presenting: 'working',
  answering: 'working', done: 'success', failed: 'static',
} as const satisfies Record<Phase, string>;

type Props = {
  size: number;
  eyesRef?: Ref<SVGGElement>;
  phase?: Phase;
  greet?: boolean;
  acknowledge?: boolean;
  replayKey?: string;
  paused?: boolean;
  onAnimationEnd?: AnimationEventHandler<SVGSVGElement>;
};

export function AmateAgentMotion({ size, eyesRef, phase = 'idle', greet = false, acknowledge = true, replayKey, paused = false, onAnimationEnd }: Props) {
  const small = size <= 16;
  const motion = phase === 'done' && !acknowledge ? 'static' : motions[phase];
  return (
    <svg className="am-motion-agent" data-phase={phase} data-motion={small ? 'static' : greet ? 'hello' : motion}
      data-paused={paused} fill="currentColor" width={size} height={size} viewBox={small ? '0 0 16 16' : '0 0 64 64'}
      aria-hidden="true" focusable="false" onAnimationEnd={onAnimationEnd}>
      {small ? <>
        <path fillRule="evenodd" d="M1 8a7 7 0 1 0 14 0A7 7 0 1 0 1 8Z M3 8a5 5 0 1 0 10 0A5 5 0 1 0 3 8Z" />
        <rect x="5.25" y="6.5" width="1.5" height="3" rx=".75" />
        <rect x="9.25" y="6.5" width="1.5" height="3" rx=".75" />
      </> : <g key={replayKey} className="am-motion-part am-motion-agent-body">
        <path fillRule="evenodd" d="M6 32a26 26 0 1 0 52 0a26 26 0 1 0 -52 0Z M13.703703703703702 32a18.296296296296298 18.296296296296298 0 1 0 36.592592592592595 0a18.296296296296298 18.296296296296298 0 1 0 -36.592592592592595 0Z" />
        <g className="am-motion-part am-motion-agent-eyes-position">
          <g ref={eyesRef} className="am-motion-part am-motion-agent-eyes-blink">
            <rect x="21.5" y="27" width="5" height="10" rx="2.5" />
            <rect x="37.5" y="27" width="5" height="10" rx="2.5" />
          </g>
        </g>
      </g>}
    </svg>
  );
}
