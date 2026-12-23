import { isLocalIdentity } from './local-identity';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appName } from './app-name';
import { format } from '../i18n/messages';
import type { Locale } from '../i18n/locale';
import { Resend } from 'resend';
import colors from './amate-colors.json';
import { appLink } from './app-url';
import { AppError } from './errors';

import { sendNativeMail, type Payload } from './mail-transport';
import { emailFrom, mailConfiguration, type MailConfiguration } from './server-mail';
export { emailFrom };
type Message = { locale?: Locale; to: string; subject: string; title: string; description: string; action: string; url: string; expiry: string; idempotencyKey: string };

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

let logos: Payload['attachments'];
function inlineLogos() {
  const brand = existsSync('apps/web/public/brand') ? 'apps/web/public/brand' : 'public/brand';
  return logos ??= [
    { filename: 'amate_horizontal.png', contentId: 'amate-logo-light' },
    { filename: 'amate_horizontal_oscuro.png', contentId: 'amate-logo-dark' },
  ].map(logo => ({ ...logo, content: readFileSync(join(brand, logo.filename)).toString('base64'), contentType: 'image/png' }));
}

export function renderEmail(message: Message, from = emailFrom) {
  const locale = message.locale ?? 'es';
  const t = (text: string) => format(locale, text);
  const { url } = message;
  const title = t(message.title), description = t(message.description), action = t(message.action), expiry = t(message.expiry);
  const text = `${title}\n\n${description}\n\n${action}:\n${url}\n\n${expiry}\n${t("Si no solicitaste este correo, puedes ignorarlo.")}\n\n${t("El equipo de Amate")}`;
  const palette = colors.light;
  const dark = colors.dark;
  const html = `<!doctype html><html lang="${locale}"><head>
<meta name="color-scheme" content="light dark"><style>
@font-face{font-family:Manrope;src:url('${escapeHtml(appLink('/brand/fonts/manrope.woff2'))}') format('woff2');font-weight:400 600;font-display:swap}
@media(prefers-color-scheme:dark){
  body{background:${dark.background}!important;color:${dark.foreground}!important}
  .card{background:${dark.surface}!important;border-color:${dark['border-subtle']}!important}
  .action{background:${dark.brand}!important;color:${dark['on-brand']}!important}
  .muted{color:${dark.muted}!important}.link{color:${dark['accent-text']}!important}hr{border-color:${dark['border-subtle']}!important}
  .logo-light{display:none!important}.logo-dark{display:block!important;max-height:none!important}
}
</style></head><body style="margin:0;background:${palette.background};color:${palette.foreground};font-family:Manrope,Arial,sans-serif">
<table role="presentation" style="width:100%;padding:40px 16px"><tr><td align="center">
<table role="presentation" class="card" style="width:100%;max-width:520px;background:${palette.surface};border:1px solid ${palette['border-subtle']};border-radius:16px;padding:32px"><tr><td>
<img class="logo-light" src="cid:amate-logo-light" width="144" alt="${appName}" style="display:block;height:auto;margin:0 0 32px">
<img class="logo-dark" src="cid:amate-logo-dark" width="144" alt="${appName}" style="display:none;max-height:0;mso-hide:all;height:auto;margin:0 0 32px">
<h1 style="font-size:24px;line-height:1.3;font-weight:600">${escapeHtml(title)}</h1><p style="line-height:1.6">${escapeHtml(description)}</p>
<p style="margin:32px 0"><a class="action" href="${escapeHtml(url)}" style="display:inline-block;background:${palette.brand};color:${palette['on-brand']};padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:500">${escapeHtml(action)}</a></p>
<p class="muted" style="font-size:13px;color:${palette.muted};line-height:1.6">${escapeHtml(expiry)}<br>${t("Si no solicitaste este correo, puedes ignorarlo.")}</p>
<hr style="border:0;border-top:1px solid ${palette['border-subtle']};margin:28px 0">
<p class="muted" style="font-size:12px;color:${palette.muted};line-height:1.6">${t("Si el botón no funciona, copia este enlace en tu navegador:")}<br><a class="link" href="${escapeHtml(url)}" style="color:${palette['accent-text']};word-break:break-all">${escapeHtml(url)}</a></p>
<p class="muted" style="font-size:13px;color:${palette.muted}">${t("El equipo de Amate")}</p></td></tr></table></td></tr></table></body></html>`;
  return { from, to: message.to, subject: t(message.subject).replace(/[\r\n]+/g, ' '), html, text, attachments: inlineLogos() };
}

export async function sendEmail(message: Message) {
  if (isLocalIdentity(message.to)) return;
  const config = await mailConfiguration();
  if (!config) throw new AppError('email_unavailable', 'Falta configurar el correo de Amate Server.', 503);
  await deliverMail(config, renderEmail(message, config.from), message.idempotencyKey);
}

export async function deliverMail(config: MailConfiguration, payload: Payload, idempotencyKey: string, attempts = 3) {
  if (config.provider !== 'resend') {
    try { return await sendNativeMail(payload, config); }
    catch { throw new AppError('email_unavailable', 'No pudimos enviar el correo. Intenta de nuevo en unos minutos.', 503); }
  }
  const resend = new Resend(config.key);
  for (let attempt = 0; attempt < attempts; attempt++) {
    const { data, error } = await resend.emails.send(payload, { idempotencyKey, signal: AbortSignal.timeout(10000) });
    if (!error && data?.id) return;
    if (attempt + 1 < attempts && (error?.name === 'rate_limit_exceeded' || (error?.statusCode ?? 0) >= 500 || error?.name === 'internal_server_error' || (error?.name === 'application_error' && error.statusCode === null))) {
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
      continue;
    }
    // Provider messages can contain recipient data; expose only a safe application error.
    console.error('Transactional email failed', error?.name ?? 'empty_response');
    throw new AppError('email_unavailable', 'No pudimos enviar el correo. Intenta de nuevo en unos minutos.', 503);
  }
}
