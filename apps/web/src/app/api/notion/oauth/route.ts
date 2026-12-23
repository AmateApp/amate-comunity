import { randomBytes, randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { appLink, appUrl } from '@/lib/app-url';
import { getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { boundedBody, httpError, privateHeaders } from '@/lib/http';
import { exchangeToken, notionCallback, oauthAvailable } from '@/lib/notion/api';
import { assertConnection, connectionStatus, saveConnection } from '@/lib/notion/connection';
import { seal, unseal } from '@/lib/scriba/preferences';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const cookie = 'amate-notion-oauth';
const options = { path: notionCallback, httpOnly: true, secure: new URL(appUrl).protocol === 'https:', sameSite: 'lax' as const };
const target = z.strictObject({ workspaceId: z.uuid(), parentId: z.uuid().nullable() });
const member = target.extend({ userId: z.string(), sessionId: z.string(), expires: z.number() });
const attempt = member.extend({ expected: z.uuid().nullable(), state: z.string(), quick: z.boolean().default(false) });
const receipt = member.extend({ id: z.uuid(), connectionId: z.uuid() });
const receiptContext = 'notion-import-return';
const payload = z.union([target.extend({ quick: z.boolean().default(false) }), target.extend({ resume: z.uuid() })]);
const redirectUri = appLink(notionCallback);
const invalid = () => new AppError('notion_state', 'La autorización de Notion venció. Vuelve a conectarte desde el espacio.', 400);

export async function POST(request: NextRequest) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (!request.headers.get('content-type')?.includes('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const input = payload.parse(JSON.parse(await boundedBody(request, 1024)));
    const who = { workspaceId: input.workspaceId, parentId: input.parentId, userId: session.user.id, sessionId: session.session.id };
    if ('resume' in input) {
      // The redirect identifies the batch. Only the browser that completed consent has its receipt.
      const job = await unseal(request.cookies.get(cookie)?.value ?? '', receiptContext, receipt).catch(() => { throw invalid(); });
      if (job.id !== input.resume || job.workspaceId !== who.workspaceId || job.parentId !== who.parentId ||
        job.sessionId !== who.sessionId || job.userId !== who.userId || job.expires <= Date.now()) throw invalid();
      await assertConnection(who, job.connectionId);
      const response = NextResponse.json({ id: job.id, parentId: job.parentId, connectionId: job.connectionId }, { headers: privateHeaders });
      response.cookies.set(cookie, '', { ...options, maxAge: 0 });
      return response;
    }
    const { connection } = await connectionStatus(who);
    if (!oauthAvailable()) throw new AppError('notion_config', 'Falta configurar la conexión OAuth de Notion.', 503);
    const state = randomBytes(32).toString('base64url');
    const url = new URL('https://api.notion.com/v1/oauth/authorize');
    url.search = new URLSearchParams({ client_id: process.env.NOTION_CLIENT_ID!, response_type: 'code', owner: 'user', redirect_uri: redirectUri, state }).toString();
    const response = NextResponse.json({ url: url.href }, { headers: privateHeaders });
    response.cookies.set(cookie, await seal({ ...who, state, quick: input.quick, expected: connection?.id ?? null, expires: Date.now() + 600_000 }, cookie), { ...options, maxAge: 600 });
    return response;
  } catch (error) { return httpError(error); }
}

export async function GET(request: NextRequest) {
  try {
    const pending = await unseal(request.cookies.get(cookie)?.value ?? '', cookie, attempt).catch(() => { throw invalid(); });
    const session = await getAuth().api.getSession({ headers: request.headers });
    const params = request.nextUrl.searchParams;
    if (!session || pending.userId !== session.user.id || pending.sessionId !== session.session.id ||
      pending.expires <= Date.now() || params.get('state') !== pending.state) throw invalid();
    const back = new URL('/app', appUrl);
    back.searchParams.set('workspace', pending.workspaceId);
    if (pending.parentId) back.searchParams.set('document', pending.parentId);
    else back.searchParams.set('view', 'all');
    let result = params.get('error') === 'access_denied' ? 'cancelled' : 'failed';
    let importReceipt = '';
    if (!params.has('error')) {
      try {
        await assertConnection(pending, pending.expected);
        const code = z.string().min(1).max(4096).parse(params.get('code'));
        const tokens = await exchangeToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
        const connection = await saveConnection(pending, pending.expected, tokens.workspace_name ?? null,
          { access: tokens.access_token, refresh: tokens.refresh_token, notionWorkspaceId: tokens.workspace_id });
        if (pending.quick) {
          const id = randomUUID();
          importReceipt = await seal({ id, connectionId: connection.id, workspaceId: pending.workspaceId, parentId: pending.parentId,
            userId: pending.userId, sessionId: pending.sessionId, expires: Date.now() + 600_000 }, receiptContext);
          result = id;
        } else result = 'connected';
      } catch { /* Return to the importer without leaking the code or credentials. */ }
    }
    back.searchParams.set('notion', result);
    const response = NextResponse.redirect(back, { headers: { ...privateHeaders, 'Referrer-Policy': 'no-referrer' } });
    response.cookies.set(cookie, importReceipt, { ...options, maxAge: importReceipt ? 600 : 0 });
    return response;
  } catch (error) { return httpError(error); }
}
