import { z } from 'zod';
import { getAuth } from '@/lib/auth';
import { service } from '@/lib/service';
import { AppError } from '@/lib/errors';
import { IMAGE_FILE_NAME } from '@/lib/image-policy';
import { loadImage } from '@/lib/image-storage';
import { imageError, imageHeaders } from '@/lib/image-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ documentId: string; file: string }> }) {
  try {
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const { documentId, file } = await context.params;
    if (!z.uuid().safeParse(documentId).success || !IMAGE_FILE_NAME.test(file)) throw new AppError('not_found', 'No se encontró la imagen.', 404);
    const directory = await service.imageDirectory({ userId: session.user.id }, documentId, 'viewer', file);
    const result = await loadImage(`${directory}/${file}`);
    if (!result || result.statusCode !== 200) throw new AppError('not_found', 'No se encontró la imagen.', 404);
    return new Response(result.stream, { headers: {
      ...imageHeaders,
      'Content-Type': result.blob.contentType,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': `inline; filename="${file}"`,
    } });
  } catch (error) { return imageError(error); }
}
