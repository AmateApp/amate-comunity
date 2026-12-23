import { getT } from '@/i18n/server';
import { headers } from 'next/headers';
import { InvitationForm } from '@/components/invitation-form';
import { InvalidEmailLink } from '@/components/auth-frame';
import { invitationPreview } from '@/lib/account-emails';
import { getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
export const dynamic = 'force-dynamic';
export async function generateMetadata() { const t = await getT(); return { title: t("Invitación a un espacio"), referrer: 'no-referrer' as const, robots: { index: false, follow: false } }; }
export default async function Invitation({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  if (typeof token !== 'string') return <InvalidEmailLink invitation />;
  try {
    const [invitation, session] = await Promise.all([invitationPreview(token), getAuth().api.getSession({ headers: await headers() })]);
    return <InvitationForm token={token} invitation={invitation} currentEmail={session?.user.email} />;
  } catch (error) { if (error instanceof AppError) return <InvalidEmailLink invitation />; throw error; }
}
