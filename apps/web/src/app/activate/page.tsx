import { getT } from '@/i18n/server';
import { PasswordSetupForm } from '@/components/password-setup-form';
import { InvalidEmailLink } from '@/components/auth-frame';
import { registrationPreview } from '@/lib/account-emails';
import { AppError } from '@/lib/errors';
export const dynamic = 'force-dynamic';
export async function generateMetadata() { const t = await getT(); return { title: t("Activar cuenta"), referrer: 'no-referrer' as const, robots: { index: false, follow: false } }; }
export default async function Activate({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  if (typeof token !== 'string') return <InvalidEmailLink />;
  try {
    const preview = await registrationPreview(token);
    return <PasswordSetupForm purpose="activation" token={token} email={preview.email} />;
  } catch (error) { if (error instanceof AppError) return <InvalidEmailLink />; throw error; }
}
