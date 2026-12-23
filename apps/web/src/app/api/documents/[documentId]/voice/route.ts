import { z } from 'zod';
import { MAX_VOICE_BYTES } from '@amate/editor';
import { appUrl, getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { boundedBytes, httpError, privateHeaders } from '@/lib/http';
import { service } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ documentId: string }> }) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const documentId = z.uuid().parse((await context.params).documentId);
    const operationId = z.uuid().parse(request.headers.get('x-operation-id'));
    const actor = { userId: session.user.id };
    await service.imageDirectory(actor, documentId, 'editor');
    if (request.headers.get('content-type') !== 'application/octet-stream') throw new AppError('content_type', 'Formato de audio no compatible.', 415);
    const source = await service.uploadVoice(actor, documentId, await boundedBytes(request, MAX_VOICE_BYTES), operationId);
    return Response.json(source, { status: 201, headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
