'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { useT } from '@/i18n/client';
import { authClient } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { SettingsRow } from './settings-fields';
import { request } from './types';

type Setup = { totpURI: string; backupCodes: string[] };
type Step = 'enable' | 'verify' | 'recovery' | 'disable';

export function AccountMfaSettings() {
  const t = useT();
  const { data: session, refetch } = authClient.useSession();
  const [credential, setCredential] = useState<boolean>();
  const [step, setStep] = useState<Step>();
  const [setup, setSetup] = useState<Setup>();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const accountId = session?.user.id;
  const enabled = session?.user.twoFactorEnabled;
  const needsPassword = credential && (step === 'enable' || step === 'disable');

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    void authClient.listAccounts().then(result => {
      if (!cancelled && result.data) setCredential(result.data.some(account => account.providerId === 'credential'));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [accountId]);

  function close() {
    setStep(undefined);
    setSetup(undefined);
    setPassword('');
    setCode('');
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (step === 'enable') {
        const result = await authClient.twoFactor.enable({ password: password || undefined });
        if (result.error || result.data?.method !== 'totp') {
          throw new Error(t('No se pudo iniciar la configuración. Revisa tu contraseña e intenta de nuevo.'));
        }
        setSetup({ totpURI: result.data.totpURI, backupCodes: result.data.backupCodes });
        setPassword('');
        setStep('verify');
      } else if (step === 'verify') {
        const result = await authClient.twoFactor.verifyTotp({ code });
        if (result.error) {
          throw new Error(result.error.status === 429 ? t('Has realizado demasiados intentos. Espera unos minutos.') : t('El código no es válido. Compruébalo e intenta de nuevo.'));
        }
        setCode('');
        setStep('recovery');
        setNotice(t('La verificación en dos pasos está activa.'));
        void refetch();
      } else if (step === 'disable') {
        await request('/api/account/mfa', { method: 'DELETE', body: JSON.stringify({ code, password: password || undefined }) });
        close();
        setNotice(t('La verificación en dos pasos está desactivada.'));
        void refetch();
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('No se pudo conectar. Intenta de nuevo.')); }
    finally { setBusy(false); }
  }

  return <section className="settings-group" aria-labelledby="account-mfa-title">
    <h2 id="account-mfa-title">{t('Verificación en dos pasos')}</h2>
    <div className="settings-card settings-mfa">
    <SettingsRow label={t('Aplicación de autenticación')} description={t('Protege tu cuenta con Google Authenticator u otra aplicación compatible.')}>
      {!step && <Button size="sm" variant="outline" disabled={!session} onClick={() => {
        setNotice('');
        setStep(enabled ? 'disable' : 'enable');
      }}>{enabled ? t('Desactivar verificación') : t('Configurar autenticador')}</Button>}
    </SettingsRow>
    {notice && <p className="field-help" role="status">{notice}</p>}
    {step === 'recovery' && setup && <div className="mt-3 space-y-3">
      <h4 className="text-sm font-semibold">{t('Códigos de recuperación')}</h4>
      <p className="field-help">{t('Guárdalos en un lugar seguro. Cada código se puede usar una vez.')}</p>
      <ul className="grid max-w-sm grid-cols-2 gap-2 rounded-md border p-3 text-sm font-mono">
        {setup.backupCodes.map(value => <li key={value}>{value}</li>)}
      </ul>
      <Button onClick={close}>{t('Ya guardé mis códigos')}</Button>
    </div>}
    {step && step !== 'recovery' && <form onSubmit={submit} className="mt-3 max-w-sm space-y-3">
      {step === 'verify' && setup && <>
        <p className="field-help">{t('Escanea el QR con tu aplicación de autenticación o introduce la clave manualmente.')}</p>
        <QRCodeCanvas value={setup.totpURI} marginSize={4} size={184} role="img" aria-label={t('Código QR para el autenticador')} />
        <label className="block field-label">{t('Clave de configuración')}
          <input readOnly value={new URL(setup.totpURI).searchParams.get('secret') ?? ''} className="input font-mono" onFocus={event => event.currentTarget.select()} />
        </label>
      </>}
      {(needsPassword || (credential === undefined && step !== 'verify')) && <label className="block field-label">{t('Contraseña actual')}
        <input name="mfa-password" className="input" type="password" autoComplete="current-password" required={Boolean(needsPassword)}
          value={password} onChange={event => setPassword(event.target.value)} maxLength={128} />
      </label>}
      {step !== 'enable' && <label className="block field-label">
        {step === 'verify' ? t('Código del autenticador') : t('Código del autenticador o de recuperación')}
        <input className="input" name="mfa-code" required value={code} onChange={event => setCode(event.target.value)}
          autoComplete="one-time-code" autoCapitalize="none" spellCheck={false}
          inputMode={step === 'verify' ? 'numeric' : 'text'} pattern={step === 'verify' ? '[0-9]{6}' : undefined}
          maxLength={step === 'verify' ? 6 : 32} />
      </label>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{busy ? t('Un momento…') : step === 'enable' ? t('Generar código QR') : step === 'verify' ? t('Activar verificación') : t('Desactivar verificación')}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={close}>{t('Cancelar')}</Button>
      </div>
    </form>}
    </div>
  </section>;
}
