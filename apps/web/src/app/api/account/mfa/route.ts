import { isAPIError } from 'better-auth/api';
import { z } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { limitEmailRequests } from '@/lib/email-rate-limit';
import { boundedBody, privateHeaders, httpError } from '@/lib/http';

const disableInput = z.object({
  code: z.string().trim().regex(/^[a-z0-9-]{6,32}$/i),
  password: z.string().max(128).optional(),
}).strict();

export async function DELETE(request: Request) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
    const auth = getAuth();
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user.twoFactorEnabled) throw new AppError('unauthorized', 'La verificación en dos pasos no está activa.', 401);
    const raw = await boundedBody(request, 2048);
    let data: unknown;
    try { data = JSON.parse(raw); } catch { throw new AppError('input', 'Revisa los datos enviados.', 400); }
    const { code, password } = disableInput.parse(data);
    await limitEmailRequests('disable-mfa', session.user.id, 5, 60);
    if (/^[0-9]{6}$/.test(code)) {
      await auth.api.verifyTOTP({ body: { code }, headers: request.headers });
    } else {
      await auth.api.verifyBackupCode({ body: { code, disableSession: true }, headers: request.headers });
    }
    const { headers } = await auth.api.disableTwoFactor({ body: { password }, headers: request.headers, returnHeaders: true });
    const response = new Headers(privateHeaders);
    for (const value of headers.getSetCookie()) response.append('set-cookie', value);
    return new Response(null, { status: 204, headers: response });
  } catch (error) {
    if (isAPIError(error)) {
      return httpError(new AppError('invalid_code', 'El código o la contraseña no son válidos.', 400));
    }
    return httpError(error);
  }
}
