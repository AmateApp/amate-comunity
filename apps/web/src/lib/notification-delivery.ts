import { isLocalIdentity } from './local-identity';
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { Resend } from 'resend';
import { getDb, notificationEmails as jobs, notificationEmailBudgets as budgets, notificationPreferences as preferences, notifications, documents, user } from '@amate/db';
import { sendNativeMail } from './mail-transport';
import { serverMode } from './community';
import { mailConfiguration, type MailConfiguration } from './server-mail';
import { renderEmail } from './email';
import { notificationLink } from './notification-types';
import { visibleNotification } from './notifications';

function deliveryCaps(provider: MailConfiguration['provider']) {
  if (provider === 'resend') return { daily: 50, monthly: 1500 };
  const daily = Number(process.env.MAIL_DAILY_CAP ?? 10000);
  const monthly = Number(process.env.MAIL_MONTHLY_CAP ?? 300000);
  if (![daily, monthly].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid notification mail limits');
  return { daily, monthly };
}
const leaseMs = 60_000;
const later = (ms: number) => new Date(Date.now() + ms);

async function claim() {
  return getDb().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('amate-notification-mail'))`);
    const [active] = await tx.select({ id: jobs.notificationId }).from(jobs).where(and(eq(jobs.status, 'sending'), gt(jobs.leaseUntil, new Date()))).limit(1);
    if (active) return;
    const [job] = await tx.select().from(jobs).where(and(eq(jobs.deliveryMode, serverMode()), inArray(jobs.status, ['pending', 'sending']), lte(jobs.nextAttemptAt, new Date()),
      or(isNull(jobs.leaseUntil), lte(jobs.leaseUntil, new Date())))).orderBy(asc(jobs.nextAttemptAt)).limit(1).for('update');
    if (!job) return;
    // A unique lease value also fences a slow/stale function after another worker reclaims it.
    const leaseUntil = later(leaseMs);
    await tx.update(jobs).set({ status: 'sending', leaseUntil }).where(eq(jobs.notificationId, job.notificationId));
    return { ...job, leaseUntil };
  });
}
type Job = NonNullable<Awaited<ReturnType<typeof claim>>>;
async function settle(job: Job, data: Partial<typeof jobs.$inferInsert>) {
  await getDb().update(jobs).set({ leaseUntil: null, ...data }).where(and(eq(jobs.notificationId, job.notificationId), eq(jobs.leaseUntil, job.leaseUntil), eq(jobs.status, 'sending')));
}
async function reserve(now: Date, provider: MailConfiguration['provider']) {
  const day = `day:${now.toISOString().slice(0, 10)}`, month = `month:${now.toISOString().slice(0, 7)}`;
  return getDb().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('amate-notification-budget'))`);
    await tx.insert(budgets).values([{ period: day }, { period: month }]).onConflictDoNothing();
    const rows = await tx.select().from(budgets).where(inArray(budgets.period, [day, month]));
    const caps = deliveryCaps(provider);
    if (rows.some(row => row.attempts >= (row.period === day ? caps.daily : caps.monthly))) return false;
    await tx.update(budgets).set({ attempts: sql`${budgets.attempts} + 1` }).where(inArray(budgets.period, [day, month]));
    return true;
  });
}
async function deliver(job: Job, config: MailConfiguration) {
  const resend = config.provider === 'resend' ? new Resend(config.key) : null;
  const [target] = await getDb().select({ email: user.email, locale: preferences.locale, workspaceId: documents.workspaceId,
    emailMentions: preferences.emailMentions, emailAgentMentions: preferences.emailAgentMentions, kind: notifications.recipientKind,
    documentId: notifications.documentId, commentId: notifications.commentId, taskId: notifications.taskId,
    event: notifications.kind, emailTaskReminders: preferences.emailTaskReminders,
  }).from(notifications).innerJoin(documents, eq(documents.id, notifications.documentId))
    .innerJoin(user, eq(user.id, notifications.userId))
    .innerJoin(preferences, eq(preferences.userId, notifications.userId))
    .where(and(eq(notifications.id, job.notificationId), isNull(notifications.readAt), visibleNotification()));
  if (!target || isLocalIdentity(target.email) || !(target.event === 'task_reminder' ? target.emailTaskReminders : target.kind === 'human' ? target.emailMentions : target.emailAgentMentions)) {
    await settle(job, { status: 'cancelled', payload: null }); return;
  }
  // Never retry an uncertain send outside Resend's 24h idempotency window.
  if ((!resend && job.firstAttemptAt) || job.attempts >= 8 || (job.firstAttemptAt && Date.now() - job.firstAttemptAt.getTime() >= 23 * 3600_000)) {
    await settle(job, { status: 'failed', payload: null }); return;
  }
  // A private server can use a sending-only key. Local delivery caps still apply.
  if (resend && process.env.AMATE_CHECK_RESEND_USAGE === 'true') {
    const { data: usage, error: usageError } = await resend.usage.get({ signal: AbortSignal.timeout(8000) });
    if (usageError || !usage) {
      // Sending-only keys cannot inspect usage. Fail closed; the internal inbox is independent.
      await settle(job, { status: 'pending', nextAttemptAt: later(3600_000) }); return;
    }
    const daily = usage.emails.daily, monthly = usage.emails.monthly;
    if (daily.used >= Math.max(0, Math.min(100, daily.limit ?? 100) - 10) || monthly.used >= Math.max(0, Math.min(3000, monthly.limit ?? 3000) - 100)) {
      await settle(job, { status: 'pending', nextAttemptAt: later(3600_000) }); return;
    }
  }
  if (!await reserve(new Date(), config.provider)) {
    await settle(job, { status: 'pending', nextAttemptAt: later(3600_000) }); return;
  }
  const reminder = target.event === 'task_reminder';
  const idempotencyKey = `${reminder ? 'reminder' : 'mention'}/${job.notificationId}`;
  const payload = job.payload ?? renderEmail({
    to: target.email, locale: target.locale, idempotencyKey,
    subject: reminder ? 'Recordatorio de Amate' : 'Te mencionaron en Amate',
    title: reminder ? 'Tienes una tarea pendiente' : 'Tienes una nueva mención',
    description: reminder ? 'Llegó la hora de un recordatorio para ti o para uno de tus agentes.' : 'Hay un comentario para ti o para uno de tus agentes. Abre Amate para leerlo.',
    action: reminder ? 'Abrir tarea' : 'Ver comentario', url: new URL(notificationLink(target), process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').href,
    expiry: reminder ? 'Puedes desactivar estos correos en Configuración → Notificaciones.' : 'Recibes este correo porque activaste las menciones por correo. Puedes desactivarlas en Configuración → Notificaciones.',
  }, config.from);
  // Freeze the exact provider payload before the first network attempt, including its destination.
  if (job.payload && (job.payload.to !== target.email || job.payload.from !== config.from)) { await settle(job, { status: 'cancelled', payload: null }); return; }
  const firstAttemptAt = job.firstAttemptAt ?? new Date();
  const updated = await getDb().update(jobs).set({ payload, firstAttemptAt, attempts: job.attempts + 1 }).where(and(
    eq(jobs.notificationId, job.notificationId), eq(jobs.leaseUntil, job.leaseUntil), eq(jobs.status, 'sending'),
  )).returning({ id: jobs.notificationId });
  if (!updated.length) return;
  if (config.provider !== 'resend') {
    // SMTP and SES cannot deduplicate a send after a lost receipt. Mark the attempt before delivery.
    try { await sendNativeMail(payload, config); }
    catch { await settle(job, { status: 'failed', payload: null }); return; }
    await settle(job, { status: 'sent', payload: null });
    return;
  }
  const { data, error } = await resend!.emails.send(payload, { idempotencyKey, signal: AbortSignal.timeout(10000) });
  if (data?.id && !error) { await settle(job, { status: 'sent', payload: null }); return; }
  const retryable = !error || error.statusCode === null || error.statusCode === 429 || (error.statusCode ?? 0) >= 500
    || ['internal_server_error', 'application_error', 'rate_limit_exceeded', 'daily_quota_exceeded', 'monthly_quota_exceeded', 'concurrent_idempotent_requests'].includes(error.name);
  await settle(job, { status: retryable ? 'pending' : 'failed', payload: retryable ? payload : null,
    nextAttemptAt: later(Math.min(3600_000, 60_000 * 2 ** job.attempts)) });
}
/** Bounded work, safe across concurrent requests and restarts; no new queue service. */
export async function dispatchNotificationEmails() {
  const config = await mailConfiguration();
  if (!config) return { processed: 0 };
  let processed = 0;
  const deadline = Date.now() + 25_000;
  while (processed < 3 && Date.now() < deadline) {
    const job = await claim(); if (!job) break;
    try { await deliver(job, config); }
    catch { await settle(job, { status: 'pending', nextAttemptAt: later(5 * 60_000) }); console.warn('Notification email retry scheduled'); }
    processed++;
    if (processed < 3) await new Promise(resolve => setTimeout(resolve, 650));
  }
  return { processed };
}
/** Emails and agent webhooks share the trigger; one failing never blocks the other. */
export async function dispatchNotifications() {
  const { dispatchAgentWebhooks } = await import('./agent-webhooks');
  const [emails, webhooks] = await Promise.allSettled([dispatchNotificationEmails(), dispatchAgentWebhooks()]);
  return { processed: emails.status === 'fulfilled' ? emails.value.processed : 0, webhooks: webhooks.status === 'fulfilled' ? webhooks.value.processed : 0 };
}
export async function scheduleNotificationDelivery() {
  try { (await import('next/server')).after(async () => { await dispatchNotifications(); }); }
  catch { /* The persistent queue will be retried by the existing collaboration service. */ }
}
