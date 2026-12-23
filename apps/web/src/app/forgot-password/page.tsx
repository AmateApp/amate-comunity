import { mailSetupState } from '@/lib/server-mail';
import { MailSetup } from '@/components/scriba/mail-setup';
import { getT } from '@/i18n/server';
import { AuthForm } from '@/components/auth-form';
export async function generateMetadata() { const t = await getT(); return { title: t("Recuperar contraseña"), robots: { index: false, follow: false } }; }
export const dynamic = 'force-dynamic';
export default async function ForgotPassword() {
  if (await mailSetupState() === 'missing') return <MailSetup />;
  return <AuthForm mode="forgot-password" />;
}
