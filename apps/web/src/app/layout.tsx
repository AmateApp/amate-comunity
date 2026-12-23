import { appName } from '@/lib/app-name';
import type { Metadata, Viewport } from "next";
import "katex/dist/katex.min.css";
import "./globals.css";
import "@/components/brand-motion/motion.css";
import colors from "@/lib/amate-colors.json";
import "@/components/publication/publication.css";
import "@/components/usage/billing.css";
import { CommunityProvider } from '@/components/community';
import { communitySettings } from '@/lib/community';
import { ThemeRestore } from "@/components/theme-restore";
import { LanguageProvider } from "@/i18n/client";
import { getLocale, getT } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return {
    title: { default: t("Amate · Escritura y conocimiento compartido"), template: `%s · ${appName}` },
    applicationName: appName,
    description: t("Escritura y conocimiento compartido entre personas y agentes."),
  };
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: colors.light.background },
    { media: "(prefers-color-scheme: dark)", color: colors.dark.background },
  ],
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale();
  return (
    <html lang={locale} suppressHydrationWarning>
      <head><script src="/theme-init.js" async blocking="render" /></head>
      <body>
        <ThemeRestore />
        <LanguageProvider locale={locale}>
          <CommunityProvider settings={communitySettings()}>{children}</CommunityProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
