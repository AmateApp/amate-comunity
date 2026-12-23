import { requestLocale } from '@/i18n/locale';
import { appUrl } from '@/lib/app-url';
import { limitEmailRequests } from '@/lib/email-rate-limit';
import { AppError } from '@/lib/errors';
import { boundedBody, httpError, privateHeaders } from '@/lib/http';
import { configureServerMail } from '@/lib/mail-setup';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new AppError('input', 'Revisa los datos enviados.', 415);
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    await limitEmailRequests('setup-mail', ip, 10);
    const body = await boundedBody(request, 8192);
    let input: unknown;
    try { input = JSON.parse(body); }
    catch { throw new AppError('input', 'Revisa los datos enviados.'); }
    await configureServerMail(input, requestLocale(request.headers));
    return Response.json({ success: true }, { headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
