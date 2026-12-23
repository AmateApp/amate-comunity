import { SignJWT } from 'jose';
import { EDITOR_PROTOCOL_VERSION } from '@amate/editor';
import { AppError } from './errors';
import { collaborationConnectionTimeoutMs } from './collaboration-timeout';
export type CollaborationIdentity = { userId: string; name: string; documentId: string; workspaceId: string; role: string; agentClientId?: string; companionHighlight?: true; applicationService?: true; databaseDisplay?: true; companionWriter?: true; scribaApproval?: import('@amate/db').ScribaApproval };

async function collaborationHealth(): Promise<Record<string, unknown>> {
  const url = process.env.COLLABORATION_HTTP_URL;
  if (!url) throw new AppError('configuration', 'Falta configurar el servicio de colaboración.', 503);
  const unavailable = (status = 503) => new AppError('collaboration_unavailable', 'No se pudo conectar con el servicio de colaboración. Vuelve a intentarlo.', status);
  let health: unknown;
  try {
    const response = await fetch(`${url.replace(/\/$/, '')}/health`, {
      method: 'GET', signal: AbortSignal.timeout(collaborationConnectionTimeoutMs), cache: 'no-store',
    });
    if (response.status !== 200) throw unavailable(response.status === 408 || response.status === 504 ? 504 : 503);
    health = await response.json();
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw unavailable(cause instanceof Error && cause.name === 'TimeoutError' ? 504 : 503);
  }
  // A failed health check or an unexpected proxy response is not version skew.
  if (!health || typeof health !== 'object' || !('status' in health) || health.status !== 'ok') throw unavailable();
  return health as Record<string, unknown>;
}

/** Check before issuing a session, without opening or changing the local Yjs cache. */
export async function assertCollaborationCompatible(): Promise<void> {
  const health = await collaborationHealth();
  if (health.editorProtocol !== EDITOR_PROTOCOL_VERSION) {
    throw new AppError('collaboration_version_mismatch', 'El servidor de colaboración necesita actualizarse antes de abrir este documento. Cerrar sesión no lo resuelve. Tus cambios locales se conservan.', 503);
  }
}

/**
 * A collaboration server from before page and folder sharing authorizes by
 * membership only: a share granted against it would look valid and never open.
 */
export async function assertCollaborationSharing(): Promise<void> {
  const health = await collaborationHealth();
  if (!Array.isArray(health.features) || !health.features.includes('document-shares')) {
    throw new AppError('collaboration_version_mismatch', 'El servidor de colaboración necesita actualizarse antes de compartir páginas o carpetas.', 503);
  }
}

export async function collaborationToken(identity: CollaborationIdentity, expires = '60s') {
  const secret = process.env.COLLABORATION_SECRET;
  if (!secret || secret.length < 32) throw new AppError('configuration', 'COLLABORATION_SECRET requiere al menos 32 caracteres.', 503);
  return new SignJWT({ ...identity, color: userColor(identity.userId) }).setProtectedHeader({ alg: 'HS256' }).setSubject(identity.userId).setAudience('amate-collab').setIssuedAt().setExpirationTime(expires).sign(new TextEncoder().encode(secret));
}
export function userColor(id: string) {
  const colors = ['#b06a4a', '#6d7d62', '#687ca0', '#a06f93', '#a17d3a', '#558a8a'];
  return colors[Array.from(id).reduce((n, c) => n + c.charCodeAt(0), 0) % colors.length];
}
export async function invalidatePermissions(workspaceId: string, userId: string) {
  const secret = process.env.COLLABORATION_SECRET;
  const url = process.env.COLLABORATION_HTTP_URL;
  if (!url || !secret || secret.length < 32) throw new AppError('configuration', 'Falta configurar el servicio de colaboración.', 503);
  const token = await new SignJWT({ workspaceId }).setProtectedHeader({ alg: 'HS256' }).setIssuer('amate-web').setSubject(userId).setAudience('amate-permissions').setIssuedAt().setExpirationTime('60s').sign(new TextEncoder().encode(secret));
  try {
    const response = await fetch(`${url.replace(/\/$/, '')}/permissions/${encodeURIComponent(workspaceId)}/invalidate`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000), cache: 'no-store' });
    if (!response.ok) throw new Error('Invalidation not acknowledged');
  } catch { throw new AppError('notification_unavailable', 'Los permisos se actualizaron, pero no se pudo confirmar el cierre de las sesiones. Actualiza la página para revisar el estado.', 503); }
}
export async function callCollaboration<T>(identity: CollaborationIdentity, action: string, body: unknown = {}): Promise<T> {
  const url = process.env.COLLABORATION_HTTP_URL;
  if (!url) throw new AppError('configuration', 'Falta configurar el servicio de colaboración.', 503);
  let response: Response;
  try {
    response = await fetch(`${url.replace(/\/$/, '')}/documents/${encodeURIComponent(identity.documentId)}/${action}`, {
      method: 'POST', headers: { Authorization: `Bearer ${await collaborationToken(identity)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(action === 'register-skill' ? 60000 : 15000), cache: 'no-store',
    });
  } catch { throw new AppError('collaboration_unavailable', 'No se pudo conectar con el servicio de colaboración.', 503); }
  const data = await response.json();
  if (!response.ok) throw new AppError(data.code ?? data.error?.code ?? 'collaboration_error', data.message ?? data.error?.message ?? 'No se pudo completar la operación.', response.status, data.candidates);
  return data as T;
}
