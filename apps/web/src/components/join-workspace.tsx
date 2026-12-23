'use client';

import { useState } from 'react';
import { useT } from '@/i18n/client';
import { AuthFrame, authButtonClass } from './auth-frame';
import { request, type Role } from './workspace/types';

export function JoinWorkspace({ code, name, inviter, email, role, available }: { role: Role; available: boolean; code: string; name: string; inviter: string; email: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function accept() {
    setBusy(true); setError('');
    try {
      const { redirectTo } = await request<{ redirectTo: string }>('/api/join/' + code, { method: 'POST', body: '{}' });
      window.location.assign(redirectTo);
    } catch (cause) { setError((cause as Error).message); setBusy(false); }
  }
  return <AuthFrame title={t('Invitación a {{name}}', { name })} description={t('Vas a entrar al espacio con {{email}}.', { email })}>
    <p className="mb-4">{t('{{name}} te invita con el rol de {{role}}.', { name: inviter, role: t({ admin: 'administrador', editor: 'editor', reader: 'lector avanzado', viewer: 'lector' }[role]) })}</p>
    {!available && <p role="status" className="mb-4">{t('Este espacio está lleno. Pide a quien te invitó que libere un lugar.')}</p>}
    <button className={authButtonClass} disabled={busy || !available} onClick={() => void accept()}>{t(busy ? 'Aceptando…' : 'Aceptar invitación')}</button>
    {error && <p role="alert" className="form-error">{error}</p>}
  </AuthFrame>;
}
