import { z } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { boundedBytes, httpError, privateHeaders } from '@/lib/http';
import { access } from '@/lib/service';
import { conversationId } from '@/lib/scriba/conversations';
import { discardDraft, stageFile } from '@/lib/scriba/files';
import { fileLimit } from '@/lib/scriba/file-policy';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function handle(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  try {
    if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const w = z.uuid().parse((await context.params).workspaceId);
    const actor = { userId: session.user.id };
    const params = new URL(request.url).searchParams;
    const conversation = conversationId.parse(params.get('conversation'));
    if (request.method === 'DELETE') {
      await discardDraft(actor, w, conversation, z.uuid().parse(params.get('id')));
      return new Response(null, { status: 204, headers: privateHeaders });
    }
    await access(actor, w);
    if (request.headers.get('content-type') !== 'application/octet-stream') throw new AppError('content_type', 'Envía el archivo binario.', 415);
    let filename;
    try { filename = decodeURIComponent(request.headers.get('x-amate-filename') ?? '').normalize('NFC'); }
    catch { throw new AppError('file_name', 'Selecciona un archivo compatible.'); }
    const name = z.string().trim().min(1).max(160).parse(filename);
    const file = await stageFile(actor, w, conversation, name, await boundedBytes(request, fileLimit));
    return Response.json(file, { status: 201, headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
export { handle as POST, handle as DELETE };
