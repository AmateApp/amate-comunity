'use client';

import { useT } from "@/i18n/client";
import { useState } from 'react';
import Link from 'next/link';
import { authClient } from '@/lib/auth-client';
import { AuthFrame, authButtonClass } from './auth-frame';
import { PasswordSetupForm } from './password-setup-form';

import type { Role } from '@amate/db/roles';

type Invitation = { email: string; workspaceName: string; inviter: string; role: Role; hasAccount: boolean; available: boolean };
export function InvitationForm({ token, invitation, currentEmail }: { token: string; invitation: Invitation; currentEmail?: string }) {
  const t = useT();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const login = `/sign-in?invitation=${encodeURIComponent(token)}`;
  const wrongAccount = Boolean(currentEmail && currentEmail.toLowerCase() !== invitation.email);
  const detail = t('{{name}} te invita con el rol de {{role}}.', { name: invitation.inviter, role: t({ admin: 'administrador', editor: 'editor', reader: 'lector avanzado', viewer: 'lector' }[invitation.role]) });
  if (!invitation.available) return <AuthFrame title={t('Invitación a {{name}}', { name: invitation.workspaceName })} description={detail}>
    <p role="status">{t('Este espacio está lleno. Pide a quien te invitó que libere un lugar.')}</p>
  </AuthFrame>;
  if (!invitation.hasAccount && !wrongAccount) return <PasswordSetupForm purpose="invitation" token={token} email={invitation.email} workspaceName={invitation.workspaceName} invitationDetail={detail} />;
  async function accept() {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/account/accept-invitation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || t("No se pudo aceptar la invitación."));
      window.location.assign(result.redirectTo);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("No se pudo conectar. Intenta de nuevo.")); }
    finally { setBusy(false); }
  }
  async function switchAccount() {
    setBusy(true); setError('');
    try { const result = await authClient.signOut(); if (result.error) throw new Error(); window.location.assign(login); }
    catch { setError(t("No se pudo cerrar la sesión. Intenta de nuevo.")); setBusy(false); }
  }
  return <AuthFrame title={t("Te invitaron a {{value0}}.", { value0: invitation.workspaceName })} description={t("La invitación es para {{value0}}, con el rol de {{value1}}.", { value0: invitation.email, value1: t({ admin: 'administrador', editor: 'editor', reader: 'lector avanzado', viewer: 'lector' }[invitation.role]) })}>
    <p className="mb-4">{detail}</p>
    {wrongAccount ? <><p className="mb-5 text-base">{t("Estás usando")} {currentEmail}{t(". Cambia a la cuenta invitada para continuar.")}</p><button disabled={busy} className={authButtonClass} onClick={() => void switchAccount()}>{t("Cambiar de cuenta")}</button></> : currentEmail ? <button disabled={busy} className={authButtonClass} onClick={() => void accept()}>{busy ? t("Aceptando…") : t("Aceptar invitación")}</button> : <Link className={`${authButtonClass} block text-center`} href={login}>{t("Iniciar sesión y aceptar")}</Link>}
    {error && <p role="alert" aria-label={t("Error del formulario")} className="mt-4 text-base text-error">{t(error)}</p>}
  </AuthFrame>;
}
