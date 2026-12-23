'use client';

import { useT } from "@/i18n/client";
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { authClient } from '@/lib/auth-client';
import { AuthFrame, authButtonClass, authInputClass } from './auth-frame';
import { AuthPasswordField } from './auth-password-field';

export function PasswordSetupForm({ purpose, token, email, workspaceName, invitationDetail }: { purpose: 'activation' | 'recovery' | 'invitation'; token: string; email?: string; workspaceName?: string; invitationDetail?: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recovery = purpose === 'recovery';
  const invitation = purpose === 'invitation';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('');
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password'));
    const confirmPassword = String(form.get('confirmPassword'));
    if (password !== confirmPassword) { setError(t("Las contraseñas no coinciden. Revisa los dos campos.")); return; }
    setBusy(true);
    try {
      if (recovery) {
        const result = await authClient.resetPassword({ token, newPassword: password });
        if (result.error) throw new Error(result.error.status === 429 ? t("Has realizado demasiados intentos. Espera unos minutos.") : t("El enlace venció o ya fue utilizado. Solicita uno nuevo."));
        window.location.assign('/sign-in?reset=1');
      } else {
        const credentials = { name: String(form.get('name')), password, confirmPassword };
        const response = await fetch(`/api/account/${invitation ? 'accept-invitation' : 'activate'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(invitation ? { token, credentials } : { token, ...credentials }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || t("No se pudo activar la cuenta. Intenta de nuevo."));
        if (email) {
          try { sessionStorage.setItem('amate:activated-email', email); } catch { /* Storage may be disabled. */ }
        }
        window.location.assign(result.redirectTo);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("No se pudo conectar. Intenta de nuevo.")); }
    finally { setBusy(false); }
  }
  return <AuthFrame title={recovery ? t("Elige una nueva contraseña.") : invitation ? t("Para ver el workspace {{name}} crea una cuenta.", { name: workspaceName }) : t("Activa tu cuenta.")}
    description={recovery ? t("Usa una contraseña que puedas recordar y que sea difícil de adivinar.") : t("Crea tu contraseña para activar la cuenta de {{value0}}.", { value0: email })}>
    {invitationDetail && <p className="mb-4">{invitationDetail}</p>}
    <form onSubmit={submit} className="space-y-4">
      {!recovery && <label className="block text-base">{t("Nombre")}<input required name="name" maxLength={100} autoComplete="name" className={authInputClass} /></label>}
      <AuthPasswordField name="password" autoComplete="new-password" minLength={12} aria-describedby="password-help" />
      <AuthPasswordField name="confirmPassword" autoComplete="new-password" minLength={12} />
      <p id="password-help" className="text-xs text-muted-foreground">{t("Usa entre 12 y 128 caracteres. Las dos contraseñas deben coincidir.")}</p>
      {error && <p role="alert" aria-label={t("Error del formulario")} className="text-base text-error">{t(error)}</p>}
      <button disabled={busy} className={authButtonClass}>{busy ? t("Un momento…") : recovery ? t("Guardar contraseña") : invitation ? t("Crear cuenta y aceptar") : t("Activar mi cuenta")}</button>
    </form>
    <p className="mt-6 text-center text-base"><Link className="underline underline-offset-4" href={recovery ? '/forgot-password' : invitation ? `/sign-in?invitation=${encodeURIComponent(token)}` : '/sign-in'}>{recovery ? t("Solicitar otro enlace") : t("Ya tengo cuenta. Iniciar sesión")}</Link></p>
  </AuthFrame>;
}
