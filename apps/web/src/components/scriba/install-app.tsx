'use client';

import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useT } from '@/i18n/client';
import { Button } from '../ui/button';

export function useInstalledApp() {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)');
    const check = () => setInstalled(Boolean(window.amateInstalled || standalone.matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone));
    check();
    window.addEventListener('appinstalled', check);
    standalone.addEventListener('change', check);
    if ('serviceWorker' in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
    }
    return () => {
      window.removeEventListener('appinstalled', check);
      standalone.removeEventListener('change', check);
    };
  }, []);
  return installed;
}

function instructions() {
  const ua = navigator.userAgent;
  if (!window.isSecureContext) return 'Abre Amate por HTTPS o desde localhost en el servidor para poder instalarlo.';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1))
    return 'En Safari, toca Compartir → Agregar a inicio. Activa Abrir como app web si aparece y toca Agregar.';
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua))
    return 'En Safari, elige Archivo → Agregar al Dock y confirma con Agregar.';
  if (/Android/.test(ua))
    return 'En el menú ⋮ del navegador, elige Instalar aplicación o Agregar a la pantalla principal y confirma.';
  return 'Busca el icono de instalación en la barra de direcciones o la opción de instalar en el menú del navegador. Si no aparece, comprueba si ya tienes Amate o abre esta página en Chrome o Edge.';
}

export function InstallApp({ onComplete }: { onComplete: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState('');
  async function install() {
    const event = window.amateInstallPrompt;
    if (!event) { setHelp(instructions()); return; }
    // A deferred prompt is single-use and must be opened directly by the click.
    delete window.amateInstallPrompt;
    setBusy(true);
    setHelp('');
    try {
      await event.prompt();
      if ((await event.userChoice).outcome === 'accepted') {
        onComplete();
        return;
      }
      setHelp('Cancelaste la instalación. Puedes continuar e instalar Amate más tarde desde el navegador.');
    } catch {
      setHelp(instructions());
    } finally { setBusy(false); }
  }

  return <div className="install-app-actions">
    <Button onClick={install} disabled={busy}>
      <Download size={18} aria-hidden="true" />{t('Instalar Amate')}
    </Button>
    <Button variant="ghost" onClick={onComplete}>{t('Continuar sin instalar')}</Button>
    {help && <p className="setup-note" role="status">{t(help)}</p>}
  </div>;
}
