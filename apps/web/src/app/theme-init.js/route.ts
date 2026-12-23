import { themeInitScript } from "@/lib/theme";

export const dynamic = "force-static";

export function GET() {
  return new Response(themeInitScript, {
    headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff" },
  });
}
