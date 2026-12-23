import type { NotificationEmailPayload } from '@amate/db';
import type { MailConfiguration } from './server-mail';
import { createTransport } from 'nodemailer';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

export type Payload = NotificationEmailPayload;
let ses: SESv2Client | undefined;
export async function sendNativeMail(message: Payload, config: Exclude<MailConfiguration, { provider: 'resend' }>) {
  if (config.provider === 'ses') {
    ses ??= new SESv2Client({ maxAttempts: 1 });
    const part = (Data: string) => ({ Data, Charset: 'UTF-8' });
    const result = await ses.send(
      new SendEmailCommand({
        FromEmailAddress: message.from,
        Destination: { ToAddresses: [message.to] },
        Content: {
          Simple: {
            Subject: part(message.subject),
            Body: { Text: part(message.text), Html: part(message.html) },
            Attachments: message.attachments?.map(({ filename, content, contentType, contentId }) => ({
              FileName: filename,
              RawContent: Buffer.from(content, 'base64'),
              ContentType: contentType,
              ContentId: contentId,
              ContentDisposition: 'INLINE',
              ContentTransferEncoding: 'BASE64',
            })),
          },
        },
      }),
      { abortSignal: AbortSignal.timeout(12000) },
    );
    if (!result.MessageId) throw new Error('Missing SES receipt');
    return;
  }
  const transport = createTransport(config.smtp, {
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({
      ...message,
      attachments: message.attachments?.map(({ contentId, ...attachment }) => ({
        ...attachment, cid: contentId, encoding: 'base64',
      })),
      signal: AbortSignal.timeout(12000),
    });
  } finally {
    transport.close();
  }
}
