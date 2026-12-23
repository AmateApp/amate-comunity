'use client';

import { useState } from 'react';
import { useT } from '@/i18n/client';
import { AuthFrame, authButtonClass, authInputClass } from '../auth-frame';
import { request } from '../workspace/types';

export function SitePassword({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <AuthFrame title={t('Sitio protegido')} description={t('Escribe la contraseña del sitio para leer esta publicación.')}>
    <form className="space-y-4" onSubmit={async event => {
      event.preventDefault();
      setBusy(true); setError('');
      const password = new FormData(event.currentTarget).get('password');
      try {
        await request('/help/' + workspaceId + '/unlock', { method: 'POST', body: JSON.stringify({ password }) });
        window.location.reload();
      } catch (cause) { setError((cause as Error).message); setBusy(false); }
    }}>
      <label>{t('Contraseña del sitio')}<input className={authInputClass} name="password" type="password" required maxLength={128} autoComplete="off" /></label>
      {error && <p role="alert" className="form-error">{error}</p>}
      <button disabled={busy} className={authButtonClass}>{t('Abrir publicación')}</button>
    </form>
  </AuthFrame>;
}
