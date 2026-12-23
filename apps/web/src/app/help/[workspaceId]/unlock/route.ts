import { NextResponse } from 'next/server';
import { verifyPassword } from 'better-auth/crypto';
import { z } from 'zod';
import { AppError } from '@/lib/errors';
import { boundedBody, httpError, privateHeaders } from '@/lib/http';
import { limitEmailRequests } from '@/lib/email-rate-limit';
import { findSite, visitorPass, cookieName } from '@/lib/publication/site-access';

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  try {
    const { workspaceId } = await context.params;
    const result = await findSite(workspaceId, request.headers.get('host'), request.headers.get('x-amate-publish') === 'separate');
    if (!result?.site.passwordHash) throw new AppError('missing', 'No se encontró la página.', 404);
    const { target, site } = result;
    if (request.headers.get('origin') !== target.origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AppError('input', 'Se requiere JSON.', 415);
    const body = await boundedBody(request, 1024);
    const { password } = z.strictObject({ password: z.string().min(1).max(128) }).parse(JSON.parse(body));
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown';
    await limitEmailRequests('publish:' + site.id, ip, 10, 300);
    await limitEmailRequests('publish-total', site.id, 100, 300);
    if (!await verifyPassword({ hash: result.site.passwordHash, password }))
      throw new AppError('password', 'Contraseña incorrecta.', 403);
    const response = NextResponse.json({ ok: true }, { headers: privateHeaders });
    response.cookies.set(cookieName(site.id), await visitorPass(site), {
      httpOnly: true, secure: target.origin.startsWith('https:'), sameSite: 'strict', maxAge: 7200, path: '/',
    });
    return response;
  } catch (error) { return httpError(error); }
}
