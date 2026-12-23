import { z } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { limitEmailRequests } from '@/lib/email-rate-limit';
import { AppError } from '@/lib/errors';
import { boundedBody, privateHeaders, httpError } from '@/lib/http';
import { addPublicComment, listPublicComments, removePublicComment } from '@/lib/publication/public-comments';
import { publicCommentMaxLength } from '@/lib/publication/public-comment-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const pageIds = z.object({ workspaceId: z.uuid(), documentId: z.uuid() });
const comment = z.object({ id: z.uuid(), body: z.string().trim().min(1).max(publicCommentMaxLength) }).strict();
const commentId = z.object({ id: z.uuid() }).strict();
const cursor = z.string().regex(/^[1-9][0-9]{0,18}$/).transform(value => BigInt(value)).refine(value => value <= 9223372036854775807n);
type Context = { params: Promise<z.infer<typeof pageIds>> };

async function handle(request: Request, context: Context) {
  try {
    const page = pageIds.parse(await context.params);
    const session = await getAuth().api.getSession({ headers: request.headers });
    const registered = session?.user.emailVerified ? session.user.id : undefined;
    if (request.method === 'GET') {
      const before = new URL(request.url).searchParams.get('before');
      return Response.json(await listPublicComments(page, registered, before === null ? undefined : cursor.parse(before)), { headers: privateHeaders });
    }
    if (!registered) throw new AppError('unauthorized', 'Inicia sesión o crea una cuenta para comentar.', 401);
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
    const raw = await boundedBody(request, 16384);
    let data: unknown;
    try { data = JSON.parse(raw); } catch { throw new AppError('input', 'Revisa los datos enviados.', 400); }
    if (request.method === 'POST') {
      const input = comment.parse(data);
      await limitEmailRequests('public-comment', registered, 10, 60);
      return Response.json(await addPublicComment(page, registered, input), { status: 201, headers: privateHeaders });
    }
    await removePublicComment(page, registered, commentId.parse(data).id);
    return new Response(null, { status: 204, headers: privateHeaders });
  } catch (error) { return httpError(error); }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
