import { z } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { access } from '@/lib/service';
import { boundedBytes, httpError, privateHeaders } from '@/lib/http';
import { requestLocale } from '@/i18n/locale';
import { dictationRate, dictationSeconds } from '@/lib/scriba/file-policy';
import { transcribeDictation } from '@/lib/scriba/transcription';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const w = z.uuid().parse((await context.params).workspaceId);
    await access({ userId: session.user.id }, w);
    if (request.headers.get('content-type') !== 'application/octet-stream') throw new AppError('content_type', 'Formato de audio no compatible.', 415);
    const pcm = await boundedBytes(request, dictationRate * dictationSeconds * 2);
    const text = await transcribeDictation(pcm, requestLocale(request.headers));
    return Response.json({ text }, { headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
