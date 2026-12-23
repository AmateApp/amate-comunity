'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { authClient } from '@/lib/auth-client';
import { loginDestination, oauthLoginPending } from '@/lib/auth-destination';
import { AuthFrame, authButtonClass, authInputClass } from './auth-frame';

export function TwoFactorForm() {
  const t = useT();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result = recovery
        ? await authClient.twoFactor.verifyBackupCode({ code: code.trim() })
        : await authClient.twoFactor.verifyTotp({ code: code.trim() });
      if (result.error) {
        if (result.error.status === 429) throw new Error(t('Has realizado demasiados intentos. Espera unos minutos.'));
        if (result.error.code === 'INVALID_TWO_FACTOR_COOKIE' || result.error.code === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE') {
          throw new Error(t('La verificación venció. Vuelve a iniciar sesión.'));
        }
        throw new Error(t('El código no es válido. Compruébalo e intenta de nuevo.'));
      }
      const params = new URLSearchParams(window.location.search);
      if (!oauthLoginPending(params)) window.location.assign(loginDestination(params));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('No se pudo conectar. Intenta de nuevo.'));
    } finally { setBusy(false); }
  }

  return <AuthFrame title={t('Verificación en dos pasos')} description={recovery
    ? t('Usa uno de los códigos de recuperación que guardaste al activar la verificación.')
    : t('Escribe el código de seis dígitos de tu aplicación de autenticación.')}>
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-base">{recovery ? t('Código de recuperación') : t('Código del autenticador')}
        <input name="code" required autoComplete="one-time-code" autoCapitalize="none" spellCheck={false}
          inputMode={recovery ? 'text' : 'numeric'} pattern={recovery ? undefined : '[0-9]{6}'}
          maxLength={recovery ? 32 : 6} className={authInputClass} value={code} onChange={event => setCode(event.target.value)} />
      </label>
      {error && <p role="alert" className="text-base text-error">{error}</p>}
      <button disabled={busy} className={authButtonClass}>{busy ? t('Un momento…') : t('Verificar código')}</button>
    </form>
    <button type="button" disabled={busy} className="mt-5 text-base underline underline-offset-4" onClick={() => {
      setRecovery(!recovery); setCode(''); setError('');
    }}>{recovery ? t('Usar la aplicación de autenticación') : t('Usar un código de recuperación')}</button>
    <p className="mt-3 text-base"><Link href="/sign-in" onClick={event => {
      event.preventDefault();
      window.location.assign(`/sign-in${window.location.search}`);
    }} className="underline underline-offset-4">{t('Volver al inicio de sesión')}</Link></p>
  </AuthFrame>;
}
