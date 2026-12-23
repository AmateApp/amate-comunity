import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, serverMail } from '@amate/db';
import type { Locale } from '../i18n/locale';
import { format } from '../i18n/messages';
import { serverMode } from './community';
import { deliverMail } from './email';
import { AppError } from './errors';
import { seal } from './private-credentials';
import { environmentMail, mailConnection, mailContext, transportFor } from './server-mail';

const setup = z.strictObject({ code: z.string().trim().pipe(z.uuid()), recipient: z.email().max(254), connection: mailConnection });

export async function configureServerMail(raw: unknown, locale: Locale) {
  if (serverMode() !== 'production' || environmentMail()) {
    throw new AppError('mail_managed', 'El servidor ya gestiona el correo mediante su configuración.', 409);
  }
  const { code, connection, recipient } = setup.parse(raw);
  const hash = createHash('sha256').update(code).digest('hex');
  const credentials = await seal(connection, mailContext);
  const subject = format(locale, 'Prueba de correo de Amate');
  const text = format(locale, 'Amate Server envió este mensaje para comprobar el servicio de correo de tu instalación.');
  // Claim the one-time code before any outbound connection. A failed test rolls
  // back both the credential change and the claim, so the operator can retry.
  await getDb().transaction(async tx => {
    const [claimed] = await tx.update(serverMail).set({ credentials, setupHash: null, expiresAt: null })
      .where(and(eq(serverMail.id, 1), eq(serverMail.setupHash, hash), gt(serverMail.expiresAt, new Date())))
      .returning({ id: serverMail.id });
    if (!claimed) throw new AppError('mail_code', 'El código no es válido o ya venció. Ejecuta make mail-code para generar otro.', 403);
    try {
      await deliverMail(transportFor(connection), {
        from: connection.from, to: recipient, subject, text, html: '<p>' + text + '</p>',
      }, 'server-mail/' + randomUUID(), 1);
    } catch {
      throw new AppError('mail_test', 'No se pudo enviar la prueba. Revisa el remitente, las credenciales y el servicio de correo.', 422);
    }
  });
}
