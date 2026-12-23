import { requestLocale } from '@/i18n/locale';
import { z, ZodError } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { requestRegistration, activateAccount, acceptInvitation } from '@/lib/account-emails';
import { limitEmailRequests } from '@/lib/email-rate-limit';
import { AppError } from '@/lib/errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const credentials = { name: z.string(), password: z.string(), confirmPassword: z.string() };

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (!request.headers.get('content-type')?.includes('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
    if (Number(request.headers.get('content-length') ?? 0) > 8192) throw new AppError('too_large', 'La solicitud supera el tamaño máximo.', 413);
    const reader = request.body?.getReader();
    if (!reader) throw new AppError('invalid_json', 'JSON no válido.', 400);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 8192) { await reader.cancel(); throw new AppError('too_large', 'La solicitud supera el tamaño máximo.', 413); }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new AppError('invalid_json', 'JSON no válido.', 400); }
    const { action } = await context.params;
    if (!['register', 'activate', 'accept-invitation', 'pair', 'pair-preview'].includes(action)) throw new AppError('not_found', 'Ruta no encontrada.', 404);
    // Vercel overwrites X-Forwarded-For with the client address. Never accept an IP in the body.
    const address = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    await limitEmailRequests(`ip:${action}`, address, action === 'register' ? 10 : 20, action === 'register' ? 900 : 60);
    const locale = requestLocale(request.headers);
    let result: unknown;
    if (action === 'pair-preview') {
      const { previewPair } = await import('@/lib/community-invitations');
      result = await previewPair(body);
    } else if (action === 'pair') {
      const { redeemPair } = await import('@/lib/community-invitations');
      const session = await getAuth().api.getSession({ headers: request.headers });
      result = await redeemPair(body, session?.user.id, locale);
    } else if (action === 'register') {
      const data = z.object({ email: z.string(), loginSearch: z.string().max(4096).optional() }).parse(body);
      result = await requestRegistration(data.email, data.loginSearch, locale);
    } else if (action === 'activate') {
      const data = z.object({ token: z.string().max(200), ...credentials }).parse(body);
      result = await activateAccount(data.token, data, locale);
    } else {
      const data = z.object({ token: z.string().max(200), credentials: z.object(credentials).optional() }).parse(body);
      const session = await getAuth().api.getSession({ headers: request.headers });
      result = await acceptInvitation(data.token, session?.user.id, data.credentials, locale);
    }
    return Response.json(result, { headers: noCache });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: { code: 'validation', message: error.issues[0]?.code === 'custom' ? error.issues[0].message : 'Revisa los datos del formulario.' } }, { status: 400, headers: noCache });
    if (error instanceof AppError) return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: noCache });
    console.error('Account email request failed', error instanceof Error ? error.name : 'UnknownError');
    return Response.json({ error: { code: 'internal', message: 'No se pudo completar la operación. Intenta de nuevo.' } }, { status: 500, headers: noCache });
  }
}
