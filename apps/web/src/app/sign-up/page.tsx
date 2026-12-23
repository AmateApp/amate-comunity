import { mailSetupState } from '@/lib/server-mail';
import { MailSetup } from '@/components/scriba/mail-setup';
import { redirect } from 'next/navigation';
import { communitySettings } from '@/lib/community';
import { AuthForm } from '@/components/auth-form';
import { InvalidEmailLink } from '@/components/auth-frame';
import { signInProviders } from '@/lib/social-auth';
export const dynamic = 'force-dynamic';
export default async function SignUp({ searchParams }: { searchParams: Promise<{ join?: string }> }) {
  const { join } = await searchParams;
  if (typeof join === 'string') return <InvalidEmailLink invitation />;
  if (communitySettings()?.inviteOnly) redirect('/sign-in');
  if (await mailSetupState() === 'missing') return <MailSetup />;
  return <AuthForm mode="sign-up" providers={signInProviders()} />;
}
