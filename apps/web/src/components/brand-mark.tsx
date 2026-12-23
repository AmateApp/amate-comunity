import { appName } from '@/lib/app-name';
import { AmateAgentMotion, AmateLogoMotion } from './brand-motion';

export function BrandWordmark() {
  return <span className="amate-wordmark" role="img" aria-label={appName}>
    <AmateLogoMotion variant="horizontal" motion="static" size={38} />
  </span>;
}

export function BrandSymbol({ size = 24, loading = false, paused = false }: { size?: number; loading?: boolean; paused?: boolean }) {
  return <AmateLogoMotion size={size} motion={loading ? 'loading' : 'static'} paused={paused} />;
}

export function CompanionMark({ size = 24, inverse = false }: { size?: number; inverse?: boolean }) {
  return <span className={inverse ? 'companion-mark inverse' : 'companion-mark'} aria-hidden="true"><AmateAgentMotion size={size} /></span>;
}
