import { appName } from '@/lib/app-name';
import type { MetadataRoute } from "next";
import { getLocale } from "@/i18n/server";
import { format } from "@/i18n/messages";
import colors from "@/lib/amate-colors.json";
import icon192 from "../../public/brand/icon-192.png";
import icon512 from "../../public/brand/icon-512.png";

export const dynamic = "force-dynamic";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const locale = await getLocale();
  return {
    lang: locale,
    name: appName,
    short_name: appName,
    description: format(locale, "Escritura y conocimiento compartido entre personas y agentes."),
    start_url: "/app",
    display: "standalone",
    background_color: colors.light.background,
    theme_color: colors.light.background,
    icons: [
      { src: icon192.src, sizes: "192x192", type: "image/png" },
      { src: icon512.src, sizes: "512x512", type: "image/png" },
    ],
  };
}
