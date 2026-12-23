import { PairForm } from '@/components/pair-form';

export const dynamic = 'force-dynamic';
export const metadata = { referrer: 'no-referrer', robots: { index: false, follow: false } };

export default function PairPage() {
  return <PairForm />;
}
