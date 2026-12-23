'use client';

import { useRef } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, MoreHorizontal, RotateCcw, Square } from 'lucide-react';
import { useT } from '@/i18n/client';
import type { AppDescription } from '@amate/editor/application';

export function ApplicationMenu({ info, active, restart, stop, consent }: {
  info: AppDescription; active: boolean; restart?: () => void; stop: () => void;
  consent?: (enabled: boolean) => void;
}) {
  const t = useT(), label = t('Más opciones'), trigger = useRef<HTMLButtonElement>(null);
  if (!active && !consent) return null;
  return <Menu.Root modal={false}><Menu.Trigger ref={trigger} className="application-icon" aria-label={label} title={label}><MoreHorizontal size={18}/></Menu.Trigger>
    <Menu.Portal container={trigger.current?.closest('dialog:modal')}><Menu.Content className="dropdown-content application-menu" align="end" sideOffset={5}>
      {restart && <Menu.Item className="dropdown-item" onSelect={restart}><RotateCcw size={15}/>{t('Reiniciar aplicación')}</Menu.Item>}
      {active && <Menu.Item className="dropdown-item" onSelect={stop}><Square size={14}/>{t('Detener aplicación')}</Menu.Item>}
      {consent && <>{active && <Menu.Separator className="dropdown-separator"/>}
        <Menu.CheckboxItem className="dropdown-item" checked={info.consent} onCheckedChange={enabled => consent(enabled === true)}>
          <span>{t('Guardar mis datos para esta versión. Al desactivar se borran.')}</span><Menu.ItemIndicator><Check size={15}/></Menu.ItemIndicator>
        </Menu.CheckboxItem></>}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
