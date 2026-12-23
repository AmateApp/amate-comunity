import { TwoFactorForm } from '@/components/two-factor-form';

export const metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' as const };

export default function TwoFactorPage() {
  return <TwoFactorForm />;
}
