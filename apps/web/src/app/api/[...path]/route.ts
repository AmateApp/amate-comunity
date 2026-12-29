import { createHash } from 'node:crypto';
import { shareRoles, workspaceRoles } from '@amate/db/roles';
import { requestLocale } from '@/i18n/locale';
import { z, ZodError } from 'zod';
import { getAuth, appUrl } from '@/lib/auth';
import { access, service, type Actor } from '@/lib/service';
import { databaseCreateInput, databaseUpdateInput } from '@amate/editor';
import { navigationLabelInput } from '@/lib/navigation-label';
import { confirmTemporal } from '@/lib/temporal/commands';
import { queryTemporal, temporalEvidence } from '@/lib/temporal/query';
import { sourceOptions, temporalPage } from '@/lib/temporal/source';
import { highlightDirectory, listHighlights, writeHighlight } from '@/lib/highlights';
import { AppError } from '@/lib/errors';
import { listInvitations, cancelInvitation } from '@/lib/account-emails';
import { listShares, shareDocument, changeShare, shareSuggestions } from '@/lib/sharing';
import { webStatus, tasks, workspaceTaskSettings } from '@/lib/document-tasks';
import { comments } from '@/lib/comments';
import { notificationService } from '@/lib/notifications';
import { sidebarItems } from '@/lib/sidebar-options';
import { getWorkspaceSidebar, setDocumentFavorite, setSidebarShortcut } from '@/lib/workspace-sidebar';
import { scheduleNotificationDelivery } from '@/lib/notification-delivery';
import { listMyAgents, setAgentAlias } from '@/lib/agent-profiles';
import { createWebhook, deleteWebhook, testWebhook } from '@/lib/agent-webhooks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const id = z.string().uuid();
const title = z.string().trim().min(1).max(200);
const role = z.enum(workspaceRoles);
const shareRole = z.enum(shareRoles);
const operation = { operationId: id, expectedRevision: z.number().int().nonnegative() };
const confirmation = z.object({ confirmation: z.string().min(1, 'Escribe el nombre para confirmar.').max(200) }).strict();
type Context = { params: Promise<{ path: string[] }> };
const noCache = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

async function handle(request: Request, context: Context) {
  try {
    const path = (await context.params).path;
    const bodyLimit = path[0] === 'skills' && path[1] === 'import' ? 17 * 1024 * 1024 : (path[0] === 'skills' && path[1] === 'update' || path[2] === 'skill-file') ? 6 * 1024 * 1024 : 3 * 1024 * 1024;
    const sessionRequest = request.method === 'POST' && path.length === 3 && path[0] === 'documents' && path[2] === 'session';
    if (!['GET', 'HEAD'].includes(request.method)) {
      if (request.headers.get('origin') !== new URL(appUrl).origin) throw new AppError('origin', 'Origen no permitido.', 403);
      if (!sessionRequest && !request.headers.get('content-type')?.includes('application/json')) throw new AppError('content_type', 'Se requiere JSON.', 415);
      if (Number(request.headers.get('content-length') ?? 0) > bodyLimit) throw new AppError('too_large', 'La solicitud supera el tamaño máximo.', 413);
    }
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) throw new AppError('unauthorized', 'Inicia sesión para continuar.', 401);
    const actor: Actor = { userId: session.user.id };
    const method = request.method;
    const url = new URL(request.url);
    const body = async () => {
      const reader = request.body?.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      if (reader) for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > bodyLimit) { await reader.cancel(); throw new AppError('too_large', 'La solicitud supera el tamaño máximo.', 413); }
        chunks.push(value);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      try { return JSON.parse(text); } catch { throw new AppError('invalid_json', 'JSON no válido.', 400); }
    };
    let result: unknown;
    if (path[0] === 'skills' && path.length === 2 && method === 'POST') {
      const { skillAction } = await import('@/lib/skills/http');
      result = await skillAction(actor, path[1], await body());
    } else if (path[0] === 'documents' && path.length === 3 && path[2] === 'skill-file' && method === 'GET') {
      const { resourceResponse } = await import('@/lib/skills/http');
      return await resourceResponse(actor, path[1], url);
    } else if (path[0] === 'documents' && path.length === 3 && path[2] === 'skill-file' && method === 'POST') {
      const input = z.object({ expectedRevision: z.string().length(64), expectedHash: z.string().length(64), operationId: z.uuid(), base64: z.base64().max(5_592_408) }).parse(await body());
      const { documentAccess } = await import('@/lib/service');
      const { callCollaboration } = await import('@/lib/collaboration');
      const { identity } = await documentAccess(actor,path[1],'editor');
      result = await callCollaboration(identity,'replace-binary',input);
    } else if (path[0] === 'documents' && path.length === 3 && path[2] === 'skill-export' && method === 'GET') {
      const { downloadPackage } = await import('@/lib/skills/http');
      return await downloadPackage(actor, path[1], url.searchParams.get('revision') ?? undefined);
    } else if (path.length === 1 && path[0] === 'companion' && method === 'PATCH') {
      const { renameCompanion } = await import('@/lib/scriba/companion-profile');
      result = await renameCompanion(actor.userId, await body());
    } else if (path[0] === 'workspaces' && path.length === 3 && path[2] === 'connect-setup' && method === 'PATCH') {
      const { configureConnect } = await import('@/lib/scriba/companion-profile');
      result = await configureConnect(actor, id.parse(path[1]), await body(), url.searchParams.has('settings') ? 'settings' : 'welcome');
    } else if (path[0] === 'workspaces' && path.length === 3 && path[2] === 'server-mail' && method === 'GET') {
      await access(actor, id.parse(path[1]), 'admin');
      const { serverMailStatus } = await import('@/lib/server-mail');
      result = await serverMailStatus();
    } else if (path[0] === 'workspaces' && path[2] === 'storage' && path.length === 3) {
      const { storageStatus, configureStorage } = await import('@/lib/workspace-storage');
      const workspace = id.parse(path[1]);
      if (method === 'GET') result = await storageStatus(actor, workspace);
      else if (method === 'PATCH') result = await configureStorage(actor, workspace, await body(), url.searchParams.has('welcome'));
      else if (method === 'POST' && url.searchParams.has('sync')) {
        if (!(await storageStatus(actor, workspace)).canManage) throw new AppError('forbidden', 'Acceso denegado.', 403);
        const { syncStorage } = await import('@/lib/cloud-sync');
        await syncStorage(workspace);
        result = await storageStatus(actor, workspace);
      } else throw new AppError('not_found', 'Ruta no encontrada.', 404);
    } else if (path[0] === 'workspaces' && path[2] === 'pair' && path.length === 3 && (method === 'GET' || method === 'POST' || method === 'DELETE')) {
      const { managePair } = await import('@/lib/community-invitations');
      result = await managePair(actor, id.parse(path[1]), method, method === 'DELETE' ? await body() : undefined);
    } else if (path[0] === 'workspaces' && path[2] === 'home' && path.length === 3 && method === 'PATCH') {
      const { documentId } = z.object({ documentId: id.nullable() }).strict().parse(await body());
      result = await service.setWorkspaceHome(actor, id.parse(path[1]), documentId);
    } else if (path[0] === 'workspaces' && path[2] === 'templates' && path.length === 3 && (method === 'GET' || method === 'POST')) {
      const { templateLibrary, saveTemplate } = await import('@/lib/workspace-templates');
      const workspaceId = id.parse(path[1]);
      result = method === 'GET' ? await templateLibrary(actor, workspaceId)
        : await saveTemplate(actor, workspaceId, z.strictObject({ sourceId: id, name: title, operationId: id }).parse(await body()));
    } else if (path[0] === 'workspaces' && path[2] === 'templates' && path.length === 4 && method === 'POST') {
      const { instantiateTemplate } = await import('@/lib/workspace-templates');
      const input = z.strictObject({ name: title, parentId: id.nullable(), visibility: z.enum(['private', 'public']),
        assigneeIds: z.array(z.string().min(1).max(200)).max(40), operationId: id }).parse(await body());
      result = await instantiateTemplate(actor, id.parse(path[1]), { ...input, templateId: id.parse(path[3]) });
    } else if (path[0] === 'workspaces' && path[2] === 'formats' && path.length === 3 && (method === 'GET' || method === 'PATCH')) {
      const { databaseFormats } = await import('@/lib/database-projection');
      result = await databaseFormats(actor, id.parse(path[1]), method === 'PATCH' ? await body() : undefined);
    } else if (method === 'GET' && path.length === 3 && path[0] === 'workspaces' && path[2] === 'usage') {
      const { communityUsage } = await import('@/lib/community-settings');
      result = await communityUsage(actor, id.parse(path[1]));
    } else if (method === 'GET' && path.length === 1 && path[0] === 'account-impact') {
      const { accountImpact } = await import('@/lib/community-settings');
      result = await accountImpact(actor);
    } else if ((path[0] === 'documents' || path[0] === 'workspaces') && path[2] === 'share-suggestions' && path.length === 3 && method === 'GET') {
      result = await shareSuggestions(actor, path[0], id.parse(path[1]), url.searchParams.get('q') ?? '');
    } else if (path[0] === 'workspaces' && path[2] === 'publish' && path.length === 3 && (method === 'GET' || method === 'PATCH')) {
      const { managePublication } = await import('@/lib/publication/publish-admin');
      result = await managePublication(actor, id.parse(path[1]), url.searchParams.get('target') ?? undefined, method === 'PATCH' ? await body() : undefined);
    } else if (path[0] === 'workspaces' && path[2] === 'notion' && path.length === 3) {
      const { connectionStatus, connectInternal, disconnect, withNotion } = await import('@/lib/notion/connection');
      const who = { userId: actor.userId, workspaceId: id.parse(path[1]) };
      if (method === 'GET' && url.searchParams.has('pages')) {
        const { findPages } = await import('@/lib/notion/api');
        const connection = id.parse(url.searchParams.get('connection'));
        const query = z.string().max(2048).parse(url.searchParams.get('q') ?? '');
        const cursor = z.string().min(1).max(2048).optional().parse(url.searchParams.get('cursor') ?? undefined);
        result = await withNotion(who, connection, token => findPages(token, query, cursor, request.signal));
      } else if (method === 'GET') {
        const { personalSettings } = await import('@/lib/scriba/personal-settings');
        const [status, settings] = await Promise.all([connectionStatus(who), personalSettings(actor, who.workspaceId)]);
        const model = settings.active.mode === 'workspace' ? settings.workspaceModel : settings.active.model;
        result = { ...status, model: settings.active.mode === 'off' ? null : model };
      }
      else if (method === 'POST') result = await connectInternal(who, await body());
      else if (method === 'DELETE') result = await disconnect(who, z.strictObject({ id }).parse(await body()).id);
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'workspaces' && path[2] === 'sidebar' && path.length === 3) {
      const workspaceId = id.parse(path[1]);
      if (method === 'GET') result = await getWorkspaceSidebar(actor, workspaceId, requestLocale(request.headers));
      else if (method === 'PATCH') {
        const change = z.union([
          z.strictObject({ shortcut: z.enum(sidebarItems), pinned: z.boolean() }),
          z.strictObject({ shortcut: z.enum(sidebarItems), visible: z.boolean() }),
        ]).parse(await body());
        if ('pinned' in change) result = await setSidebarShortcut(actor, workspaceId, change.shortcut, change.pinned);
        else {
          await setSidebarShortcut(actor, workspaceId, change.shortcut, change.visible);
          result = change;
        }
      } else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'documents' && path[2] === 'favorite' && path.length === 3 && method === 'PATCH') {
      const { favorite } = z.object({ favorite: z.boolean() }).strict().parse(await body());
      result = await setDocumentFavorite(actor, id.parse(path[1]), favorite);
    } else if (path[0] === 'workspaces' && path[2] === 'task-settings' && path.length === 3 && (method === 'GET' || method === 'PATCH')) {
      result = await workspaceTaskSettings(actor, id.parse(path[1]), method === 'PATCH' ? await body() : undefined);
    } else if (path[0] === 'workspaces' && path[2] === 'my-tasks' && path.length === 3 && method === 'GET') {
      result = await tasks.mine(actor, id.parse(path[1]), {
        completed: url.searchParams.get('completed') === 'true', cursor: url.searchParams.get('cursor') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      }, z.union([webStatus, z.literal('all')]).optional().parse(url.searchParams.get('status') ?? undefined), {
        q: z.string().trim().max(250).parse(url.searchParams.get('q') ?? ''), tag: z.string().max(60).parse(url.searchParams.get('tag') ?? ''), locale: requestLocale(request.headers),
      });
    } else if (path[0] === 'agents') {
      // Agents this person authorized: how they are named and where Amate wakes them.
      const clientId = z.string().min(1).max(2500);
      const webhookId = z.string().regex(/^(wh|sub)_[A-Za-z0-9]{8,64}$/);
      if (path.length === 1 && method === 'GET') result = await listMyAgents(actor);
      else if (path.length === 2 && path[1] === 'profile' && method === 'PATCH') {
        const { clientId: target, ...input } = z.object({ clientId }).passthrough().parse(await body());
        result = await setAgentAlias(actor, target, input);
      } else if (path.length === 2 && path[1] === 'webhooks' && method === 'POST') {
        const { clientId: target, ...input } = z.object({ clientId }).passthrough().parse(await body());
        result = await createWebhook(actor, target, input);
      } else if (path.length === 3 && path[1] === 'webhooks' && method === 'DELETE') result = await deleteWebhook(actor, webhookId.parse(path[2]));
      else if (path.length === 4 && path[1] === 'webhooks' && path[3] === 'test' && method === 'POST') result = await testWebhook(actor, webhookId.parse(path[2]));
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'notifications') {
      const sessionKey = createHash('sha256').update(session.session.id).digest('hex');
      if (path.length === 1 && method === 'GET') result = await notificationService.webList(actor, {
        filter: url.searchParams.get('filter') ?? undefined, cursor: url.searchParams.get('cursor') ?? undefined,
        state: url.searchParams.get('state') ?? undefined, agentId: url.searchParams.get('agentId') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined, unreadOnly: url.searchParams.get('unreadOnly') === 'true',
      }, sessionKey);
      else if (path.length === 2 && path[1] === 'summary' && method === 'GET') {
        const documentId = id.optional().parse(url.searchParams.get('document') ?? undefined);
        result = url.searchParams.get('sounds') === '1' ? await notificationService.webSummary(actor, documentId)
          : await notificationService.summary(actor, documentId);
      }
      else if (path.length === 2 && path[1] === 'read' && method === 'PATCH') result = await notificationService.webMark(actor, await body(), sessionKey);
      else if (path.length === 2 && path[1] === 'snooze' && method === 'PATCH') result = await notificationService.snooze(actor, await body());
      else if (path.length === 2 && path[1] === 'preferences' && method === 'GET') result = await notificationService.preferences(actor);
      else if (path.length === 2 && path[1] === 'preferences' && method === 'PATCH') result = await notificationService.savePreferences(actor, await body());
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'workspaces' && path.length === 1) {
      if (method === 'GET') result = await service.listWorkspaces(actor);
      else if (method === 'POST') result = await service.createWorkspace(actor, z.object({ name: title }).parse(await body()).name, requestLocale(request.headers));
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'workspaces' && path.length === 2) {
      if (method !== 'DELETE') throw new AppError('method_not_allowed', 'Método no permitido.', 405);
      result = await service.deleteWorkspace(actor, id.parse(path[1]), confirmation.parse(await body()).confirmation);
    } else if (path[0] === 'workspaces' && path[2] === 'leave' && path.length === 3) {
      if (method !== 'POST') throw new AppError('method_not_allowed', 'Método no permitido.', 405);
      result = await service.leaveWorkspace(actor, id.parse(path[1]), confirmation.parse(await body()).confirmation);
    } else if (path[0] === 'account' && path.length === 1) {
      if (method !== 'DELETE') throw new AppError('method_not_allowed', 'Método no permitido.', 405);
      const input = confirmation.extend({ expectedSpaces: z.array(id).optional() }).parse(await body());
      result = input.expectedSpaces
        ? await service.deleteAccount(actor, input.confirmation, input.expectedSpaces)
        : await service.deleteAccount(actor, input.confirmation);
    } else if (path[0] === 'workspaces' && path[2] === 'invitations' && path.length === 3) {
      const workspaceId = id.parse(path[1]);
      if (method === 'GET') result = await listInvitations(actor, workspaceId);
      else if (method === 'POST') { const data = z.object({ email: z.email().max(254), role }).parse(await body()); result = await service.addMember(actor, workspaceId, data.email, data.role, requestLocale(request.headers)); }
      else if (method === 'DELETE') { const data = z.object({ invitationId: id }).parse(await body()); result = await cancelInvitation(actor, workspaceId, data.invitationId); }
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'workspaces' && path[2] === 'members' && path.length === 3) {
      const workspaceId = id.parse(path[1]);
      if (method === 'GET') result = await service.listMembers(actor, workspaceId);
      else if (method === 'POST') { const data = z.object({ email: z.email().max(254), role }).parse(await body()); result = await service.addMember(actor, workspaceId, data.email, data.role, requestLocale(request.headers)); }
      else if (method === 'PATCH') { const data = z.object({ userId: z.string().min(1).max(200), role }).parse(await body()); result = await service.changeMember(actor, workspaceId, data.userId, data.role); }
      else if (method === 'DELETE') { const data = z.object({ userId: z.string().min(1).max(200) }).parse(await body()); result = await service.changeMember(actor, workspaceId, data.userId, null); }
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'trash' && path.length === 1 && method === 'GET') {
      result = await service.listTrash(actor, id.parse(url.searchParams.get('workspaceId')));
    } else if (path[0] === 'documents' && path.length === 1) {
      if (method === 'GET') result = await service.listDocuments(actor, id.parse(url.searchParams.get('workspaceId')));
      else if (method === 'POST') result = await service.createDocument(actor, z.object({ workspaceId: id, parentId: id.nullable().optional(), title, navigationLabel: navigationLabelInput.nullish(), kind: z.enum(['page', 'folder']).optional(), markdown: z.string().max(2 * 1024 * 1024).optional(), operationId: z.uuid().optional() }).parse(await body()));
      else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
    } else if (path[0] === 'documents' && path.length >= 2) {
      const documentId = id.parse(path[1]);
      if (path[2] === 'temporal' && path.length === 3) {
        if (method === 'POST') result = await confirmTemporal(actor, documentId, await body());
        else if (method === 'GET') {
          const page = await temporalPage(actor, documentId, 'reader');
          const filters = Object.fromEntries(url.searchParams);
          result = await queryTemporal(actor, { ...filters, workspaceId: page.workspaceId, documentId,
            limit: filters.limit ? Number(filters.limit) : undefined });
        } else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
      } else if (path[2] === 'temporal' && path.length === 4 && method === 'GET') {
        const options = Object.fromEntries(url.searchParams);
        result = path[3] === 'source' ? await sourceOptions(actor, documentId, options)
          : await temporalEvidence(actor, documentId, { ...options, eventId: path[3] });
      } else if (path[2] === 'highlights' && path.length === 3) {
        const locale = requestLocale(request.headers);
        if (method === 'POST') result = await writeHighlight(actor, documentId, await body());
        else if (method === 'GET' && url.searchParams.has('q')) result = await highlightDirectory(actor, documentId, url.searchParams.get('q')!, locale);
        else if (method === 'GET') result = await listHighlights(actor, documentId, {
          limit: 100, offset: Number(url.searchParams.get('offset') ?? 0),
          expectedContentRevision: url.searchParams.get('contentRevision') ?? undefined,
          expectedAnnotationsRevision: url.searchParams.has('annotationsRevision') ? Number(url.searchParams.get('annotationsRevision')) : undefined,
        }, locale);
        else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
      } else if (path[2] === 'applications' && path.length === 3 && method === 'POST') {
        const { appRequest } = await import('@amate/editor/application');
        const { applicationRuntime } = await import('@/lib/applications/config');
        const input = appRequest.parse(await body());
        const runtime = applicationRuntime(new URL(appUrl).origin);
        if (!runtime && ['read-state', 'write-state', 'consent', 'read-shared', 'write-shared'].includes(input.action))
          throw new AppError('configuration', 'La ejecución de aplicaciones no está configurada.', 503);
        const value = await service.application(actor, documentId, input);
        result = input.action === 'describe' ? { ...value as object, runtime } : value;
      } else if (path[2] === 'tasks') {
        if (path.length === 3 && method === 'GET') {
          const page = await tasks.list(actor, documentId, {
            cursor: url.searchParams.get('cursor') ?? undefined, limit: url.searchParams.get('limit') ?? undefined,
          });
          result = url.searchParams.get('includeLinkedTask') === 'true'
            ? { ...page, linkedTask: await tasks.linkedToDocument(actor, documentId) } : page;
        }
        else if (path.length === 3 && method === 'POST') result = await tasks.create(actor, documentId, await body(), true);
        else if (path.length === 5 && path[4] === 'detail-document' && method === 'POST') result = await tasks.attachDocument(actor, documentId, id.parse(path[3]), await body());
        else if (path.length === 4 && method === 'GET') result = await tasks.read(actor, documentId, id.parse(path[3]));
        else if (path.length === 4 && method === 'PATCH') result = await tasks.update(actor, documentId, id.parse(path[3]), await body(), undefined, true);
        else if (path.length === 4 && method === 'DELETE') result = await tasks.remove(actor, documentId, id.parse(path[3]), await body());
        else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
        if (method === 'POST' || method === 'PATCH') await scheduleNotificationDelivery();
      } else if (path[2] === 'comments' && path.length >= 3) {
        if (path.length === 3 && method === 'GET') result = await comments.list(actor, documentId, {
          rootId: url.searchParams.get('rootId') ?? undefined, cursor: url.searchParams.get('cursor') ?? undefined,
          limit: url.searchParams.get('limit') ?? undefined,
        });
        else if (path.length === 3 && method === 'POST') result = await comments.create(actor, documentId, await body());
        else if (path.length === 4 && path[3] === 'mentions' && method === 'GET') result = await comments.mentionTargets(actor, documentId, url.searchParams.get('q') ?? '');
        else if (path.length === 4 && method === 'GET') result = await comments.read(actor, documentId, id.parse(path[3]));
        else if (path.length === 4 && method === 'PATCH') result = await comments.edit(actor, documentId, id.parse(path[3]), await body());
        else if (path.length === 4 && method === 'DELETE') result = await comments.remove(actor, documentId, id.parse(path[3]));
        else if (path.length === 5 && path[4] === 'reactions' && method === 'POST') result = await comments.react(actor, documentId, id.parse(path[3]), await body());
        else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
        if (method === 'POST' || method === 'PATCH') await scheduleNotificationDelivery();
      }
      else if (path.length === 2 && method === 'GET') result = await service.documentDetails(actor, documentId, requestLocale(request.headers));
      else if (path[2] === 'databases' && path.length === 3 && method === 'GET') result = await service.readDatabases(actor, documentId, { offset: 0, limit: 1 });
      else if (path[2] === 'databases' && path.length === 3 && method === 'POST') result = await service.createDatabase(actor, documentId, databaseCreateInput.parse(await body()));
      else if (path[2] === 'databases' && path.length === 4 && method === 'GET') {
        const { databaseProjection } = await import('@/lib/database-projection');
        result = await databaseProjection(actor, { documentId, blockId: databaseUpdateInput.shape.blockId.parse(path[3]) }, url.searchParams.get('display') === '1' ? 'display' : 'data');
      }
      else if (path[2] === 'databases' && path.length === 4 && method === 'PATCH') {
        const input = databaseUpdateInput.omit({ blockId: true }).parse(await body());
        result = await service.updateDatabase(actor, documentId, { blockId: databaseUpdateInput.shape.blockId.parse(path[3]), ...input });
      }
      else if (path[2] === 'export' && path.length === 3 && method === 'GET') result = await service.readDocument(actor, documentId, requestLocale(request.headers));
      else if (path.length === 2 && method === 'PATCH') result = await service.updateDocument(actor, { id: documentId, ...z.object({ ...operation, title: title.optional(), parentId: id.nullable().optional(), navigationLabel: navigationLabelInput.nullish() }).refine(v => v.title !== undefined || v.parentId !== undefined || v.navigationLabel !== undefined).parse(await body()) });
      else if (path.length === 2 && method === 'DELETE') result = await service.deleteDocument(actor, { id: documentId, ...z.object(operation).parse(await body()) });
      else if (path[2] === 'trashed' && path.length === 3 && method === 'GET') result = await service.readTrash(actor, documentId);
      else if (path[2] === 'recover' && path.length === 3 && method === 'POST') result = await service.recoverDocument(actor, { id: documentId, ...z.object(operation).parse(await body()) });
      else if (path[2] === 'purge' && path.length === 3 && method === 'POST') result = await service.recoverDocument(actor, { id: documentId, ...z.object(operation).parse(await body()) }, true);
      else if (path[2] === 'session' && path.length === 3 && method === 'POST') result = await service.documentSession(actor, documentId);
      else if (path[2] === 'block-editors' && path.length === 3 && method === 'GET') result = await service.listBlockEditors(actor, documentId);
      else if (path[2] === 'block-edits' && path.length === 4 && method === 'GET') result = await service.readBlockEdit(actor, documentId, id.parse(path[3]));
      else if (path[2] === 'versions' && path.length === 3 && method === 'GET') result = await service.listVersions(actor, documentId);
      else if (path[2] === 'versions' && path.length === 4 && method === 'GET') result = await service.readVersion(actor, documentId, id.parse(path[3]));
      else if (path[2] === 'shares' && path.length === 3) {
        if (method === 'GET') result = await listShares(actor, documentId);
        else if (method === 'POST') { const data = z.object({ email: z.email().max(254), role: shareRole }).strict().parse(await body()); result = await shareDocument(actor, documentId, data.email, data.role, requestLocale(request.headers)); }
        else if (method === 'PATCH') { const data = z.object({ shareId: id, role: shareRole }).strict().parse(await body()); result = await changeShare(actor, documentId, data.shareId, data.role); }
        else if (method === 'DELETE') { const data = z.object({ shareId: id }).strict().parse(await body()); result = await changeShare(actor, documentId, data.shareId, null); }
        else throw new AppError('method_not_allowed', 'Método no permitido.', 405);
      }
      else if (path[2] === 'restore' && path.length === 3 && method === 'POST') { const data = z.object({ versionId: id, expectedRevision: z.string().min(1).max(200), operationId:z.uuid().optional() }).parse(await body()); result = await service.restoreVersion(actor, documentId, data.versionId, data.expectedRevision,data.operationId); }
      else throw new AppError('not_found', 'Ruta no encontrada.', 404);
    } else if (path[0] === 'search' && path.length === 1 && method === 'GET') {
      const query = z.string().trim().min(1).max(200).parse(url.searchParams.get('q'));
      const workspaceId = url.searchParams.get('workspaceId');
      result = await service.searchDocuments(actor, query, workspaceId ? id.parse(workspaceId) : undefined);
    } else throw new AppError('not_found', 'Ruta no encontrada.', 404);
    return Response.json(result, { headers: noCache });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: { code: 'validation', message: error.issues[0]?.message ?? 'Solicitud no válida.' } }, { status: 400, headers: noCache });
    if (error instanceof AppError) return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: noCache });
    if (error instanceof Error && 'code' in error && error.code === 'invalid_markdown') return Response.json({ error: { code: 'invalid_markdown', message: error.message } }, { status: 400, headers: noCache });
    const databaseCode = (error as { cause?: { code?: string } })?.cause?.code;
    if (databaseCode === 'P4001') return Response.json({ error: { code: 'storage_limit', message: 'Se alcanzó el límite de almacenamiento del espacio.' } }, { status: 413, headers: noCache });
    if (databaseCode === '23505') return Response.json({ error: { code: 'conflict', message: 'El identificador de operación ya se utilizó. Actualiza y vuelve a intentar.' } }, { status: 409, headers: noCache });
    // Log only the category: database connection strings and credentials must not escape.
    console.error('Request failed', error instanceof Error ? error.name : 'UnknownError');
    return Response.json({ error: { code: 'internal', message: 'No se pudo completar la operación. Intenta de nuevo.' } }, { status: 500, headers: noCache });
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
