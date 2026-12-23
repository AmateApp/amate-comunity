import { getT } from '@/i18n/server';
import { PasswordSetupForm } from '@/components/password-setup-form';
import { InvalidEmailLink } from '@/components/auth-frame';
import { resetPasswordPreview } from '@/lib/account-emails';
import { AppError } from '@/lib/errors';
export const dynamic = 'force-dynamic';
export async function generateMetadata() { const t = await getT(); return { title: t("Restablecer contraseña"), referrer: 'no-referrer' as const, robots: { index: false, follow: false } }; }
export default async function ResetPassword({ searchParams }: { searchParams: Promise<{ token?: string | string[]; error?: string }> }) {
  const { token, error } = await searchParams;
  if (error || typeof token !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(token)) return <InvalidEmailLink recovery />;
  try {
    await resetPasswordPreview(token);
    return <PasswordSetupForm purpose="recovery" token={token} />;
  } catch (cause) { if (cause instanceof AppError) return <InvalidEmailLink recovery />; throw cause; }
}
