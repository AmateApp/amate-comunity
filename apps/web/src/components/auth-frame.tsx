"use client";

import { LanguageToggle, useT } from "@/i18n/client";
import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandWordmark } from './brand-mark';
import { BrandEntrance } from './brand-motion/brand-entrance';

export const authInputClass = 'mt-1 block w-full rounded-md border border-muted-foreground bg-surface px-3 py-2';
export const authButtonClass = 'w-full rounded-md bg-primary px-4 py-2.5 text-base font-medium text-primary-foreground disabled:opacity-50';

export function AuthFrame({ title, description, children, entrance = false }: { title: string; description: string; children: ReactNode; entrance?: boolean }) {
  return <main className="flex min-h-screen items-center justify-center bg-background px-6 py-10 text-foreground"><div className="w-full max-w-[380px]">
    <div className="mb-10 flex items-center justify-between gap-4"><Link href="/" className="wordmark">{entrance ? <BrandEntrance size={38} /> : <BrandWordmark />}</Link><LanguageToggle /></div>
    <h1 className="text-[28px] font-semibold">{title}</h1><p className="mb-8 mt-2 text-base text-muted-foreground">{description}</p>{children}
  </div></main>;
}

export function InvalidEmailLink({ recovery = false, invitation = false }: { recovery?: boolean; invitation?: boolean }) {
  const t = useT();
  return <AuthFrame title={t("Este enlace ya no está disponible.")} description={invitation ? t("La invitación venció, fue cancelada o ya se aceptó. Pide a un administrador que te envíe otra.") : t("El enlace venció o ya fue utilizado. Puedes solicitar uno nuevo.")}>
    <Link className="block text-center underline underline-offset-4" href={recovery ? '/forgot-password' : invitation ? '/sign-in' : '/sign-up'}>{recovery ? t("Solicitar otro enlace") : invitation ? t("Ir al inicio de sesión") : t("Solicitar un enlace de activación")}</Link>
  </AuthFrame>;
}
