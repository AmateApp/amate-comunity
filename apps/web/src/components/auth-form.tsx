'use client';

import { useT } from "@/i18n/client";
import { useState, useEffect, type FormEvent } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useCommunity } from './community';
import { localSuffix } from '@/lib/local-identity';
import { authClient } from '@/lib/auth-client';
import { loginDestination, oauthLoginPending } from '@/lib/auth-destination';
import type { SignInProvider } from '@/lib/social-auth';
import { AuthFrame, authInputClass, authButtonClass } from './auth-frame';
import { AuthPasswordField } from './auth-password-field';

export function AuthForm({ mode, providers = {}, invitation }: { mode: 'sign-in' | 'sign-up' | 'forgot-password'; providers?: Partial<Record<SignInProvider, boolean>>; invitation?: { code: string; name: string; inviter: string; available: boolean } }) {
  const t = useT();
  const community = useCommunity();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [locationSearch, setLocationSearch] = useState('');
  const [emailHint, setEmailHint] = useState('');
  useEffect(() => {
    setLocationSearch(window.location.search);
    if (mode !== 'sign-in' || new URLSearchParams(window.location.search).get('activated') !== '1') return;
    try {
      const email = sessionStorage.getItem('amate:activated-email');
      if (email) { setEmailHint(email); sessionStorage.removeItem('amate:activated-email'); }
    } catch { /* The email field also accepts manual input. */ }
  }, [mode]);
  const search = invitation ? '?join=' + invitation.code : locationSearch;
  const full = invitation?.available === false;
  const signup = mode === 'sign-up';
  const recovery = mode === 'forgot-password';
  const params = new URLSearchParams(search);
  const destination = loginDestination(params);
  const { google: googleEnabled, apple: appleEnabled } = providers;

  async function socialSignIn(provider: SignInProvider) {
    setBusy(true);
    setError('');
    try {
      const result = await authClient.signIn.social({
        provider,
        callbackURL: oauthLoginPending(params) ? `/sign-in${search}` : destination,
        errorCallbackURL: `/sign-in${search}`,
      });
      if (result.error) throw new Error(t('No se pudo iniciar sesión con este proveedor. Intenta de nuevo.'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('No se pudo conectar. Intenta de nuevo.'));
    } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    const identifier = String(form.get('email')).trim().toLowerCase();
    const email = community && !signup && !recovery && !identifier.includes('@') ? identifier + localSuffix : identifier;
    try {
      if (signup) {
        const response = await fetch('/api/account/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, loginSearch: search }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || t("No pudimos enviar el enlace. Intenta de nuevo."));
        setSent(true);
      } else if (recovery) {
        const result = await authClient.requestPasswordReset({ email, redirectTo: `${window.location.origin}/reset-password` });
        if (result.error) throw new Error(result.error.status === 429 ? t("Has realizado demasiados intentos. Espera unos minutos.") : t("No pudimos enviar el enlace. Intenta de nuevo en unos minutos."));
        setSent(true);
      } else {
        const result = await authClient.signIn.email({ email, password: String(form.get('password')) });
        if (result.error) throw new Error(result.error.status === 429 ? t("Has realizado demasiados intentos. Espera unos minutos.") : t("El correo o la contraseña no son correctos."));
        if (result.data && 'twoFactorRedirect' in result.data && result.data.twoFactorRedirect) return;
        if (!oauthLoginPending(params)) window.location.assign(destination);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("No se pudo conectar. Intenta de nuevo.")); }
    finally { setBusy(false); }
  }
  return <AuthFrame entrance={!recovery} title={sent ? t("Revisa tu correo.") : recovery ? t("Recupera tu contraseña.") : signup && invitation ? t("Para ver el workspace {{name}} crea una cuenta.", { name: invitation.name }) : signup ? t("Tu espacio para las ideas.") : t("Bienvenido de nuevo.")}
    description={sent && community?.mailbox ? t("El enlace estará disponible durante una hora en el buzón de este servidor.") : sent ? t("Revisa también la carpeta de spam. El enlace será válido durante una hora.") : recovery ? t("Te enviaremos un enlace para elegir una nueva contraseña.") : signup ? t("Escribe tu correo y te enviaremos un enlace para activar tu cuenta.") : t("Un compañero para tus ideas.")}>
    {sent ? <div role="status" className="rounded-md border p-4 text-base leading-relaxed">{recovery ? t("Si existe una cuenta con ese correo, recibirás un enlace para restablecer tu contraseña.") : t("Si este correo puede registrarse, recibirás un enlace para crear tu contraseña y activar tu cuenta.")}</div> : <>
      {invitation && <p className="mb-4">{t('{{name}} te invita con el rol de lector.', { name: invitation.inviter })}</p>}
      {full && <p role="status" className="mb-4">{t('Este espacio está lleno. Pide a quien te invitó que libere un lugar.')}</p>}
      {!signup && !recovery && params.get('accountDeleted') === '1' && <p role={params.get('cleanupPending') === '1' ? 'alert' : 'status'} className="mb-5 rounded-md border p-3 text-base">{params.get('cleanupPending') === '1' ? t("Tu cuenta se eliminó, pero quedaron datos asociados pendientes de limpieza.") : t("Tu cuenta se eliminó permanentemente.")}</p>}
      {!signup && !recovery && (params.has('activated') || params.has('reset')) && <p role="status" className="mb-5 rounded-md border p-3 text-base">{params.has('reset') ? t("Tu contraseña se actualizó. Ya puedes iniciar sesión.") : t("Tu cuenta está activa. Ya puedes iniciar sesión.")}</p>}
      {!recovery && !full && (googleEnabled || appleEnabled !== undefined) && <div className="auth-providers">
        {googleEnabled && <button type="button" className="auth-provider-google" disabled={busy} onClick={() => void socialSignIn('google')}>
          <Image src="/auth/google-g.png" alt="" width={20} height={20} unoptimized />
          <span>{t('Continuar con Google')}</span>
        </button>}
        {appleEnabled !== undefined && <button type="button" className="auth-provider-apple" disabled={busy || !appleEnabled}
          aria-describedby={appleEnabled ? undefined : 'auth-provider-status'} onClick={() => void socialSignIn('apple')}>
          <span className="auth-provider-apple-icon" aria-hidden="true" />
          <span>{t('Continuar con Apple')}</span>
        </button>}
        {appleEnabled === false && <p id="auth-provider-status" className="text-xs text-muted-foreground">
          {t('Los métodos deshabilitados están pendientes de configuración.')}
        </p>}
      </div>}
      {!error && params.has('error') && <p role="alert" className="mb-4 text-base text-error">{t('No se pudo iniciar sesión con este proveedor. Intenta de nuevo.')}</p>}
      {!full && <form onSubmit={submit} className="space-y-4">
        <label className="block text-base">{t(community && !signup && !recovery ? 'Correo electrónico o usuario local' : 'Correo electrónico')}<input required name="email" type={community && !signup && !recovery ? 'text' : 'email'} defaultValue={emailHint} maxLength={254} autoComplete={signup || recovery ? 'email' : 'username'} className={authInputClass} /></label>
        {!signup && !recovery && <>
          <AuthPasswordField name="password" autoComplete="current-password" />
          <Link href="/forgot-password" className="block text-right text-base underline underline-offset-4">{t("Olvidé mi contraseña")}</Link>
        </>}
        {error && <p role="alert" aria-label={t("Error del formulario")} className="text-base text-error">{t(error)}</p>}
        <button disabled={busy} className={authButtonClass}>{busy ? t("Un momento…") : recovery ? t("Enviar enlace de recuperación") : signup ? t("Enviar enlace de activación") : t("Iniciar sesión")}</button>
      </form>}
    </>}
    {sent && community?.mailbox && <a className="button button-default mt-4 w-full" href={community.mailbox} target="_blank" rel="noreferrer">
      {t("Abrir correo local")}
    </a>}
    {sent && <button className="mt-5 text-base underline underline-offset-4" onClick={() => { setSent(false); setError(''); }}>{t("Usar otro correo o reenviar")}</button>}
    {community?.inviteOnly && !signup && !recovery && !params.has('join')
      ? <p className="mt-6 text-center text-base text-muted-foreground">{t("Para crear una cuenta, pide una invitación al administrador del servidor.")}</p>
      : <p className="mt-6 text-center text-base text-muted-foreground">{signup || recovery ? t("¿Ya tienes cuenta?") : t("¿Primera vez aquí?")} <Link className="text-foreground underline underline-offset-4" href={(signup || recovery ? '/sign-in' : '/sign-up') + search}>{signup || recovery ? t("Inicia sesión") : t("Crea una cuenta")}</Link></p>}
    {community && <p className="mt-3 text-center text-sm text-muted-foreground">{t("Amate Community")}</p>}
  </AuthFrame>;
}
