import { needsInitialMail } from '@/lib/server-mail';
import { MailSetup } from '@/components/scriba/mail-setup';
import { AuthForm } from '@/components/auth-form';
import { signInProviders } from '@/lib/social-auth';
export const dynamic = 'force-dynamic';
export default async function SignIn() {
  if (await needsInitialMail()) return <MailSetup firstAccount />;
  return <AuthForm mode="sign-in" providers={signInProviders()} />;
}
