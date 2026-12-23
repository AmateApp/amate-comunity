import { createHash } from 'node:crypto';
import { z } from 'zod';
import { appUrl, getAuth } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { boundedBody, httpError, privateHeaders } from '@/lib/http';
import { assertMessagingSession, enroll, linkedDevices, members, stock, targets, unlinkDevice } from '@/lib/scriba/exchanges/directory';
import { acknowledge, history, inbox, summary } from '@/lib/scriba/exchanges/inbox';
import { access, documentAccess, service } from '@/lib/service';
import { sendExchange } from '@/lib/scriba/exchanges/send';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ workspaceId: string }> };
async function handle(req: Request, context: Context) {
  try {
    const session = await getAuth().api.getSession({ headers: req.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const actor = { userId: session.user.id }, w = z.uuid().parse((await context.params).workspaceId);
    const q = new URL(req.url).searchParams;
    const sessionKey = createHash('sha256').update(session.session.id).digest('hex');
    const forDevice = z.uuid().optional().parse(q.get('forDevice') ?? undefined);
    await assertMessagingSession(actor, w, sessionKey, forDevice);
    let result;
    if (req.method === 'GET') {
      if (q.has('source')) {
        await access(actor, w);
        const scoped = { ...actor, allowedWorkspaceIds: [w] }, id = z.uuid().parse(q.get('source'));
        await documentAccess(scoped, id, 'editor');
        const d = await service.readDocument(scoped, id);
        result = { title: d.title, kind: d.kind, revision: d.metadataRevision, parentId: d.parentId, sections: d.sections };
      } else if (q.has('members')) result = await members(actor, w);
      else if (q.has('devices')) result = await linkedDevices(actor, w);
      else if (q.has('stock')) result = await stock(actor, w, z.uuid().parse(q.get('stock')), sessionKey);
      else if (q.has('targets')) result = await targets(actor, w, z.string().min(1).max(200).parse(q.get('targets')), z.uuid().parse(q.get('device')));
      else if (q.has('thread')) result = await history(actor, w, z.uuid().parse(q.get('thread')), q.has('before') ? z.coerce.number().int().positive().parse(q.get('before')) : undefined, forDevice);
      else if (q.has('summary')) result = await summary(actor, w, forDevice);
      else result = await inbox(actor, w, z.uuid().optional().parse(q.get('cursor') ?? undefined), forDevice, z.uuid().optional().parse(q.get('item') ?? undefined));
    } else {
      if (req.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
      if (!req.headers.get('content-type')?.includes('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
      let value: unknown;
      const raw = await boundedBody(req, 2000000);
      try { value = JSON.parse(raw); } catch { throw new AppError('input', 'JSON no válido.'); }
      if (q.has('enroll')) {
        const ua = req.headers.get('user-agent') ?? '';
        const label = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
        await enroll(actor, w, value, sessionKey, label); result = { ok: true };
      } else if (q.has('unlink')) {
        const { id } = z.strictObject({ id: z.uuid() }).parse(value);
        await unlinkDevice(actor, w, id); result = { ok: true };
      }
      else if (q.has('read')) {
        const input = z.strictObject({ id: z.uuid(), events: z.array(z.uuid()).min(1).max(40) }).parse(value);
        result = await acknowledge(actor, w, input.id, input.events, forDevice);
      } else result = await sendExchange(actor, w, value);
    }
    return Response.json(result, { headers: privateHeaders });
  } catch (err) { return httpError(err); }
}
export { handle as GET, handle as POST };
