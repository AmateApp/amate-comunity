import { mailSetupState } from '@/lib/server-mail';
import { MailSetup } from '@/components/scriba/mail-setup';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { CompanionEntry } from '@/components/scriba/companion-entry';
import { getAuth } from '@/lib/auth';
import { companionProfile } from '@/lib/scriba/companion-profile';

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) redirect('/sign-in');
  const profile = await companionProfile(session.user.id);
  if (profile.setupWorkspaceId && await mailSetupState() === 'missing') return <MailSetup />;
  return <CompanionEntry key={session.user.id} initial={profile}>{children}</CompanionEntry>;
}
