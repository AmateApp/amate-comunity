'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { isLocalIdentity } from '@/lib/local-identity';
import { authClient } from '@/lib/auth-client';
import { AuthFrame, authButtonClass, authInputClass, InvalidEmailLink } from './auth-frame';
import { AuthPasswordField } from './auth-password-field';
import { request } from './workspace/types';

export function PairForm() {
  const t = useT();
  const { data: session, isPending, refetch } = authClient.useSession();
  const [token, setToken] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ name: string; pin: string }>();
  const [create, setCreate] = useState(false);
  useEffect(() => {
    const fragment = location.hash.slice(1);
    setToken(previous => previous ?? fragment);
    if (fragment) history.replaceState(history.state, '', '/pair');
  }, []);
  if (token !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(token)) return <InvalidEmailLink invitation />;
  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    const pin = String(new FormData(event.currentTarget).get('pin'));
    try {
      const { name } = await request<{ name: string }>('/api/account/pair-preview', {
        method: 'POST', body: JSON.stringify({ token, pin }),
      });
      setPreview({ name, pin });
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    const { username, name, password, confirmPassword } = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = await request<{ redirectTo: string }>('/api/account/pair', { method: 'POST', body: JSON.stringify({
        token, pin: preview?.pin, ...(session ? { userId: session.user.id } : { credentials: { username, name, password, confirmPassword } }),
      }) });
      if (!session) {
        try { sessionStorage.setItem('amate:activated-email', String(username).toLowerCase()); } catch { /* Manual login remains available. */ }
      }
      window.location.replace(result.redirectTo);
    } catch (cause) { setError((cause as Error).message); setBusy(false); }
  }
  return <AuthFrame title={preview ? t('Invitación a {{name}}', { name: preview.name }) : t('Invitación al espacio')}
    description={preview ? t('Al aceptar, los miembros verán tu nombre y tu correo o usuario local. Entrarás como lector.') : t('Solo acepta invitaciones de confianza. Pide el PIN de ocho dígitos a quien te invitó. Entrarás como lector.')}>
    {isPending || !token ? <p>{t('Cargando…')}</p> : !preview ? <form onSubmit={verify} className="space-y-4 text-base">
        <label className="block">{t('PIN de invitación')}<input className={authInputClass} name="pin" type="password" required inputMode="numeric" pattern="[0-9]{8}" maxLength={8} autoComplete="one-time-code" /></label>
        {error && <p role="alert" className="text-error">{error}</p>}
        <button className={authButtonClass} disabled={busy}>{t('Ver invitación')}</button>
      </form> : <>
      {!session && <div className="mb-5 space-y-3 text-base">
        <p>{t('Si ya recibiste una invitación por correo, usa ese mensaje para conservar tu rol.')}</p>
        <a className="block underline" href="/sign-in" target="_blank" rel="noopener noreferrer">{t('Iniciar sesión en otra pestaña')}</a>
        <button className="underline" onClick={() => void refetch()}>{t('Ya inicié sesión')}</button>
        {!create && <button className={authButtonClass} onClick={() => setCreate(true)}>{t('Crear cuenta local sin correo')}</button>}
      </div>}
      {(session || create) && <form onSubmit={accept} className="space-y-4 text-base">
        {session ? <p>{t('Vas a entrar con {{email}}.', { email: isLocalIdentity(session.user.email) ? session.user.email.split('@')[0] : session.user.email })}</p> : <>
          <p>{t('Guarda tu usuario y contraseña. Las cuentas locales no tienen recuperación por correo.')}</p>
          <label className="block">{t('Usuario local')}<input className={authInputClass} name="username" required autoComplete="username" pattern="[a-zA-Z][a-zA-Z0-9_\-]{2,31}" maxLength={32} />
            <small>{t('De 3 a 32 caracteres. Empieza con una letra y usa letras sin acentos, números o guiones.')}</small></label>
          <label className="block">{t('Nombre')}<input className={authInputClass} name="name" required maxLength={100} autoComplete="name" /></label>
          <AuthPasswordField name="password" minLength={12} autoComplete="new-password" />
          <AuthPasswordField name="confirmPassword" minLength={12} autoComplete="new-password" />
        </>}
        {error && <p role="alert" className="text-error">{error}</p>}
        <button className={authButtonClass} disabled={busy}>{t(busy ? 'Un momento…' : session ? 'Aceptar invitación' : 'Crear cuenta y aceptar')}</button>
      </form>}
    </>}
  </AuthFrame>;
}
