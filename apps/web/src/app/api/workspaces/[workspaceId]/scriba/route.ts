import { z } from 'zod';
import { getAuth, appUrl } from '@/lib/auth';
import { requestLocale } from '@/i18n/locale';
import { AppError } from '@/lib/errors';
import { boundedBody, privateHeaders, httpError } from '@/lib/http';
import { configureScriba, scribaHistory, scribaHistoryPage, scribaSettings, sendToScriba, setConversationMemory, stopScribaTurn } from '@/lib/scriba/service';
import { usesLocalCodex } from '@/lib/scriba/runtime';
import { checkModelConnection, gatewayCatalog, listPersonalModels, personalSettings, savePersonalSettings } from '@/lib/scriba/personal-settings';
import { deliverLocalReply } from '@/lib/scriba/browser-step';
import { conversationId, conversationPage, latestConversationId, listConversations, recentConversationCount, renameConversation, updateSession } from '@/lib/scriba/conversations';
import { editMemoryPage, memoryFolder, memoryPage, readMemoryPage } from '@/lib/scriba/memory';
import { access } from '@/lib/service';
import { scribaStream } from '@/lib/scriba/turn-stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;
type Context = { params: Promise<{ workspaceId: string }> };

async function handle(request: Request, context: Context) {
  try {
    const params = new URL(request.url).searchParams;
    if (request.method !== 'GET') {
      if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
      if (!request.headers.get('content-type')?.includes('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
    }
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const w = z.uuid().parse((await context.params).workspaceId);
    const actor = { userId: session.user.id };
    const country = request.headers.get('x-vercel-ip-country') || 'US';
    const locale = requestLocale(request.headers);
    let result;
    if (request.method === 'GET') {
      if (params.has('connection')) result = await checkModelConnection(actor, w, usesLocalCodex(request.url, appUrl));
      else if (params.has('receipt')) {
        const { reviewChange } = await import('@/lib/scriba/receipts');
        result = await reviewChange(actor, w, z.uuid().parse(params.get('receipt')), z.coerce.number().int().nonnegative().parse(params.get('step')));
      } else if (params.has('memory')) {
        const entry = params.get('memory');
        result = entry ? await readMemoryPage(actor, w, locale, memoryPage.parse(entry)) : await memoryFolder(actor, w, locale);
      } else if (params.has('before')) {
        result = await scribaHistoryPage(actor, w, conversationId.parse(params.get('conversation')), z.uuid().parse(params.get('before')));
      } else if (params.has('sessions')) {
        result = await conversationPage(actor, w, { cursor: params.get('cursor') ?? undefined,
          query: z.string().trim().max(200).parse(params.get('q') ?? ''),
          from: z.iso.datetime().optional().parse(params.get('from') ?? undefined),
          until: z.iso.datetime().optional().parse(params.get('until') ?? undefined) });
      } else if (params.has('conversations')) {
        const conversations = params.has('recent')
          ? (await conversationPage(actor, w, { limit: recentConversationCount })).items
          : await listConversations(actor, w);
        const selected = conversationId.parse(params.get('conversation') ?? conversations[0]?.id ?? 'default');
        const recent = conversations.find(c => c.id === selected);
        const [history, current, latest] = await Promise.all([scribaHistoryPage(actor, w, selected),
          !recent && params.has('conversation') ? conversationPage(actor, w, { id: selected, limit: 1 }).then(p => p.items[0]) : recent,
          params.has('recent') ? latestConversationId(actor, w) : undefined]);
        result = { conversations, selected, current, latest, ...history };
      } else if (params.has('personal')) result = await personalSettings(actor, w, params.has('welcome'));
      else if (params.has('gateway')) result = await gatewayCatalog(actor, w, country);
      else if (params.has('settings')) result = await scribaSettings(actor, w, country);
      else result = await scribaHistory(actor, w);
    } else {
      const text = await boundedBody(request, params.has('localStep') ? 1100000 : params.has('draft') ? 440000 : params.has('memory') ? 48000 : 24000);
      let input: unknown;
      try { input = JSON.parse(text); } catch { throw new AppError('input', 'JSON no válido.'); }
      if (request.method === 'POST' && params.has('undo')) {
        const { reviewChange } = await import('@/lib/scriba/receipts');
        const change = z.strictObject({ requestId: z.uuid(), step: z.number().int().nonnegative() }).parse(input);
        result = await reviewChange(actor, w, change.requestId, change.step, true);
      } else if (request.method === 'POST' && params.has('stop')) {
        const { requestId } = z.strictObject({ requestId: z.uuid() }).parse(input);
        result = await stopScribaTurn(actor, w, requestId);
      } else if (request.method === 'PATCH' && params.has('conversation')) {
        const change = z.union([z.strictObject({ title: z.string().trim().min(1).max(80) }),
          z.strictObject({ pinned: z.boolean() }), z.strictObject({ memoryEnabled: z.boolean() })]).parse(input);
        const id = conversationId.parse(params.get('conversation'));
        if ('memoryEnabled' in change) result = await setConversationMemory(actor, w, id, change.memoryEnabled);
        else if ('title' in change) result = await renameConversation(actor, w, id, change.title);
        else result = await updateSession(actor, w, id, { conversationPinned: change.pinned });
      } else if (request.method === 'DELETE') {
        result = await updateSession(actor, w, conversationId.parse(params.get('conversation')), { conversationDeleted: true });
      } else if (request.method === 'PATCH' && params.has('memory')) result = await editMemoryPage(actor, w, locale, input);
      else if (request.method === 'PATCH') result = params.has('personal') ? await savePersonalSettings(actor, w, input, params.has('welcome')) : await configureScriba(actor, w, input);
      else if (params.has('models')) result = await listPersonalModels(actor, w, input);
      else if (params.has('localStep')) result = await deliverLocalReply(actor, w, input);
      else {
        const options = { locale, local: usesLocalCodex(request.url, appUrl) };
        if (request.headers.get('accept') === 'application/x-ndjson') {
          await access(actor, w);
          const interactive = request.headers.get('x-amate-interface') === '1';
          return scribaStream(request.signal, (transport, onEvent) => sendToScriba(actor, w, input, { ...options, transport, interactive, onEvent, onAccepted: () => onEvent({ type: 'accepted' }) }));
        }
        result = await sendToScriba(actor, w, input, options);
      }
    }
    return Response.json(result, { headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
