import { z } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { httpError, privateHeaders } from '@/lib/http';
import { loadVoiceNote, transcribeVoiceNote, voicePlayback } from '@/lib/voice-notes';
import { voiceWaveform } from '@/lib/voice-audio';
import { requestLocale } from '@/i18n/locale';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const routeParams = z.object({ documentId: z.uuid(), assetId: z.uuid() });
type Context = { params: Promise<z.infer<typeof routeParams>> };

async function actorFor(request: Request) {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
  return { userId: session.user.id };
}

export async function GET(request: Request, context: Context) {
  try {
    const actor = await actorFor(request);
    const { documentId, assetId } = routeParams.parse(await context.params);
    const wav = await loadVoiceNote(actor, documentId, assetId);
    if (new URL(request.url).searchParams.get('view') === 'waveform') {
      return Response.json(voiceWaveform(wav), { headers: privateHeaders });
    }
    return voicePlayback(wav, request.headers.get('range'));
  } catch (error) { return httpError(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    const actor = await actorFor(request);
    const { documentId, assetId } = routeParams.parse(await context.params);
    const text = await transcribeVoiceNote(actor, documentId, assetId, requestLocale(request.headers));
    return Response.json(text, { headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
