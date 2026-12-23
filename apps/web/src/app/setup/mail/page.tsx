import { MailSetup } from '@/components/scriba/mail-setup';
import { mailSetupState } from '@/lib/server-mail';

export const dynamic = 'force-dynamic';
export const metadata = { robots: { index: false, follow: false } };

export default async function SetupMail() {
  return <MailSetup state={await mailSetupState()} standalone />;
}
