import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { BrandWordmark } from '@/components/brand-mark';
import { getT } from '@/i18n/server';

export async function generateMetadata() {
  const t = await getT();
  return { title: t('Página no encontrada') };
}

export default async function NotFound() {
  const t = await getT();
  return (
    <main className="grid min-h-svh place-items-center bg-background px-6 py-12 text-foreground">
      <div className="w-full max-w-[32rem]">
        <div className="mb-8 flex items-center justify-between gap-6 border-b border-border pb-6">
          <BrandWordmark />
          <span className="font-mono text-base text-muted-foreground">404</span>
        </div>
        <h1 className="text-4xl leading-tight font-semibold tracking-tight">{t('Página no encontrada')}</h1>
        <p className="mt-3 text-base leading-relaxed text-muted-foreground">{t('Comprueba que el enlace esté completo.')}</p>
        <Link href="/app" className="button button-default mt-8">
          <ArrowLeft size={16} aria-hidden="true" />{t('Volver a Amate')}
        </Link>
      </div>
    </main>
  );
}
