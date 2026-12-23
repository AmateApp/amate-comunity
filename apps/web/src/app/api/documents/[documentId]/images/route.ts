import { z } from 'zod';
import { getAuth, appUrl } from '@/lib/auth';
import { service } from '@/lib/service';
import { AppError } from '@/lib/errors';
import { imageError, imageHeaders, readImageUpload } from '@/lib/image-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ documentId: string }> }) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const { documentId } = await context.params;
    if (!z.uuid().safeParse(documentId).success) throw new AppError('not_found', 'No se encontró el documento.', 404);
    const actor = { userId: session.user.id };
    await service.imageDirectory(actor, documentId, 'editor');
    const file = await readImageUpload(request);
    const result = await service.uploadImage(actor, documentId, new Uint8Array(await file.arrayBuffer()), file.type);
    return Response.json(result, { status: 201, headers: imageHeaders });
  } catch (error) { return imageError(error); }
}
