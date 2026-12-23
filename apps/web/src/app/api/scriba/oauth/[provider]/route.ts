import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requestLocale } from '@/i18n/locale';
import { appUrl } from '@/lib/app-url';
import { getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { boundedBody, privateHeaders, httpError } from '@/lib/http';
import { scribaPath } from '@/lib/workspace-links';
import {
  attemptSchema,
  beginOAuth,
  finishOAuth,
  googleProject,
  oauthPath,
  oauthProvider,
} from '@/lib/scriba/oauth';
import { seal, unseal } from '@/lib/scriba/preferences';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ provider: string }> };
const origin = new URL(appUrl).origin;
const returnPath = z.string().max(1800).regex(/^\/app(?:[?#]|$)/).refine(value => {
  const target = new URL(value, origin);
  return target.origin === origin && target.pathname === '/app';
});
const cookieOptions = (provider: 'openai' | 'google') => ({
  httpOnly: true,
  secure: origin.startsWith('https:'),
  sameSite: 'lax' as const,
  path: oauthPath(provider),
});
const cookieName = (provider: string) => 'amate-scriba-' + provider;
export async function POST(request: NextRequest, ctx: Context) {
  try {
    if (request.headers.get('origin') !== origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (!request.headers.get('content-type')?.includes('application/json'))
      throw new AppError('content_type', 'Se requiere JSON.', 415);
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const provider = oauthProvider.parse((await ctx.params).provider);
    const { workspaceId, revision, project, returnTo } = z
      .strictObject({
        workspaceId: z.uuid(),
        revision: z.number().int().nonnegative(),
        project: googleProject.nullish(),
        returnTo: returnPath.optional(),
      })
      .parse(JSON.parse(await boundedBody(request, 3072)));
    const { url, attempt } = await beginOAuth(
      { userId: session.user.id, workspaceId },
      provider,
      revision,
      session.session.id,
      project ?? null,
      requestLocale(request.headers),
    );
    const name = cookieName(provider);
    const response = NextResponse.json({ url }, { headers: privateHeaders });
    response.cookies.set(name, await seal({ ...attempt, returnTo }, name), { ...cookieOptions(provider), maxAge: 600 });
    return response;
  } catch (error) {
    return httpError(error);
  }
}
export async function GET(request: NextRequest, ctx: Context) {
  try {
    const provider = oauthProvider.parse((await ctx.params).provider);
    const params = request.nextUrl.searchParams;
    // Dynamic clients return to 127.0.0.1. Resume the original localhost session on its canonical origin.
    if (
      provider === 'openai' &&
      new URL(origin).hostname === 'localhost' &&
      request.headers.get('host')?.split(':')[0] === '127.0.0.1'
    ) {
      const target = new URL(oauthPath(provider), origin);
      target.search = params.toString();
      return NextResponse.redirect(target, {
        headers: { ...privateHeaders, 'Referrer-Policy': 'no-referrer' },
      });
    }
    const name = cookieName(provider);
    const invalid = new AppError('scriba_oauth', 'La solicitud de conexión venció o no es válida.');
    const attempt = await unseal(request.cookies.get(name)?.value ?? '', name, attemptSchema).catch(() => {
      throw invalid;
    });
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (
      !session ||
      attempt.provider !== provider ||
      attempt.userId !== session.user.id ||
      attempt.sessionId !== session.session.id ||
      attempt.expires < Date.now() ||
      attempt.state !== params.get('state')
    )
      throw invalid;
    let status = 'cancelled';
    if (!params.has('error')) {
      try {
        status = await finishOAuth(attempt, params);
      } catch (error) {
        status =
          error instanceof AppError &&
          ['scriba_consent', 'scriba_changed', 'scriba_catalog'].includes(error.code)
            ? error.code
            : 'failed';
      }
    }
    const target = new URL(attempt.returnTo ?? scribaPath(attempt.workspaceId), origin);
    if (attempt.returnTo) target.searchParams.set('setupProvider', provider);
    target.searchParams.set('connection', status);
    const response = NextResponse.redirect(target, {
      headers: { ...privateHeaders, 'Referrer-Policy': 'no-referrer' },
    });
    response.cookies.set(name, '', { ...cookieOptions(provider), maxAge: 0 });
    return response;
  } catch (error) {
    return httpError(error);
  }
}
