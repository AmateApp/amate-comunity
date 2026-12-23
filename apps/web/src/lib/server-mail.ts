import { z } from 'zod';
import { getDb, serverMail, user } from '@amate/db';
import { appName } from './app-name';
import { serverMode } from './community';
import { unseal } from './private-credentials';

export const mailContext = 'server-mail-v1';
export const emailFrom = process.env.MAIL_FROM || `${appName} <noreply@amate.localhost>`;
const from = z.email().max(254);
const smtpHost = z.hostname().max(253).refine(host =>
  !/^(?:mail|mailpit|localhost|.*\.localhost|127\..*|0\.0\.0\.0)\.?$/i.test(host));
const credential = z.string().max(1024).regex(/^[^\r\n\0]*$/);
export const mailConnection = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('resend'), from, key: z.string().trim().max(512).regex(/^re_[a-zA-Z0-9_-]+$/) }),
  z.strictObject({
    provider: z.literal('smtp'), from, host: smtpHost, port: z.int().min(1).max(65535),
    secure: z.boolean(), user: credential, password: credential,
  }).refine(value => Boolean(value.user) === Boolean(value.password)),
]);
type Connection = z.infer<typeof mailConnection>;
export type MailConfiguration =
  | { provider: 'resend'; from: string; key: string }
  | { provider: 'ses'; from: string }
  | { provider: 'smtp'; from: string; smtp: string | {
      host: string; port: number; secure: boolean; requireTLS: boolean;
      auth?: { user: string; pass: string };
      connectionTimeout: number; greetingTimeout: number; socketTimeout: number;
    } };

export function transportFor(value: Connection): MailConfiguration {
  if (value.provider === 'resend') return value;
  return {
    provider: 'smtp', from: value.from,
    smtp: {
      host: value.host, port: value.port, secure: value.secure, requireTLS: !value.secure,
      auth: value.user ? { user: value.user, pass: value.password } : undefined,
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    },
  };
}

// Rebuild the transport from validated options. URL query parameters cannot turn off TLS.
export function environmentMail(): MailConfiguration | null {
  const sender = process.env.MAIL_FROM?.trim();
  if (!sender || /[\r\n]/.test(sender)) return null;
  const address = sender.match(/^[^<>,;]+<([^<>]+)>$/)?.[1] ?? sender;
  const key = process.env.RESEND_API_KEY;
  const provider = process.env.AMATE_MAIL_PROVIDER || (key ? 'resend' : 'smtp');
  let input: unknown = { provider, from: address, key };
  if (provider === 'smtp') {
    try {
      const url = new URL(process.env.SMTP_URL ?? '');
      if (!['smtp:', 'smtps:'].includes(url.protocol) || url.search || url.hash || (url.pathname && url.pathname !== '/')) return null;
      const secure = url.protocol === 'smtps:';
      input = {
        provider, from: address, host: url.hostname, port: Number(url.port || (secure ? 465 : 587)),
        secure, user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
      };
    } catch { return null; }
  }
  const parsed = mailConnection.safeParse(input);
  return parsed.success ? { ...transportFor(parsed.data), from: sender } : null;
}

async function storedMail() {
  const [row] = await getDb().select({ credentials: serverMail.credentials }).from(serverMail).limit(1);
  if (!row?.credentials) return null;
  try { return transportFor(await unseal(row.credentials, mailContext, mailConnection)); }
  catch { return null; } // The operator can reconfigure after losing the installation secret.
}

// Only the public sender and provider belong in the settings response.
export async function serverMailStatus() {
  const mode = serverMode();
  if (mode !== 'production') return { state: mode, provider: null, from: null } as const;
  const environment = environmentMail();
  const mail = environment ?? await storedMail();
  if (!mail) return { state: 'missing', provider: null, from: null } as const;
  return { state: environment ? 'environment' : 'configured', provider: mail.provider, from: mail.from } as const;
}
export type ServerMailStatus = Awaited<ReturnType<typeof serverMailStatus>>;

export async function mailSetupState() {
  return (await serverMailStatus()).state;
}

export async function needsInitialMail() {
  if (await mailSetupState() !== 'missing') return false;
  return !(await getDb().select({ id: user.id }).from(user).limit(1)).length;
}

export async function mailConfiguration(): Promise<MailConfiguration | null> {
  const mode = serverMode();
  if (mode === 'development') {
    const local = 'smtp://127.0.0.1:11025';
    return { provider: 'smtp', from: 'Amate <amate@localhost.test>', smtp: process.env.SMTP_URL === local ? local : 'smtp://mail:1025' };
  }
  return environmentMail() ?? storedMail();
}
