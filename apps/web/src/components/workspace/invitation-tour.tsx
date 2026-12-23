'use client';

import { useEffect } from 'react';
import { driver } from 'driver.js';
import 'driver.js/dist/driver.css';
import './invitation-tour.css';
import { useT } from '@/i18n/client';
import colors from '@/lib/amate-colors.json';

// Driver accepts HTML. Workspace and companion names must always render as plain text.
function text(value: string) {
  const element = document.createElement('span');
  element.textContent = value;
  return element.innerHTML;
}

export function InvitationTour({ workspaceName }: { workspaceName: string }) {
  const t = useT();
  useEffect(() => {
    const mobile = Boolean(document.querySelector<HTMLElement>('[aria-controls="workspace-sidebar"].mobile-only')?.offsetWidth);
    let disposed = false;
    const tour = driver({
      popoverClass: 'amate-invitation-tour', animate: !matchMedia('(prefers-reduced-motion: reduce)').matches,
      overlayColor: colors.light.brand, overlayOpacity: 0.55, disableActiveInteraction: true,
      stageRadius: 8, showProgress: true, progressText: '{{current}} / {{total}}',
      prevBtnText: t('Anterior'), nextBtnText: t('Siguiente'), doneBtnText: t('Listo'), closeBtnLabel: t('Cerrar'),
      steps: [
        { element: '.breadcrumb-space', popover: { title: text(workspaceName), description: t('Te invitaron a este espacio. Aquí encontrarás sus páginas y carpetas.') } },
        { element: mobile ? '[aria-controls="workspace-sidebar"].mobile-only' : '.workspace-switch-trigger',
          popover: { title: t('Tu espacio personal'), description: mobile
            ? t('Abre la navegación y toca la flecha junto al nombre del espacio para elegir tu espacio personal.')
            : t('Abre este selector y elige tu espacio personal para volver a tus páginas.') } },
        { element: '.scriba-trigger', waitForElement: 10000,
          popover: { title: text(t('Tu compañero {{companion}}')), description: t('Desde este botón puedes pedir ayuda con las páginas y tareas del espacio.'), side: 'top' } },
      ],
      onDestroyed() {
        if (disposed) return;
        const url = new URL(window.location.href);
        url.searchParams.delete('tour');
        window.history.replaceState(null, '', url);
      },
    });
    tour.drive();
    return () => { disposed = true; tour.destroy(); };
  }, [t, workspaceName]);
  return null;
}
