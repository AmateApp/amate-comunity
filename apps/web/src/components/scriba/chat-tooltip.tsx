'use client';

import type { ReactElement } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';

export const ChatTooltipProvider = Tooltip.Provider;

export function ChatTooltip({ label, children, canDisable = false }: {
  label: string; children: ReactElement; canDisable?: boolean;
}) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>
      {canDisable ? <span className="scriba-tooltip-anchor">{children}</span> : children}
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content className="scriba-tooltip" sideOffset={6}>{label}</Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>;
}
