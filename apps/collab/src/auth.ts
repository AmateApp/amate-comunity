import { activeScribaApproval, type ScribaApproval, getDb, oauthClient, oauthConsent, oauthWorkspaceGrant, resolveDocumentRole, type Database } from '@amate/db';
import { and, eq } from 'drizzle-orm';
import { jwtVerify } from 'jose';
import { z } from 'zod';
import { hasRole, workspaceRoles, type Role } from '@amate/db/roles';

export class ServiceError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400, readonly candidates?: unknown[]) { super(message); }
}

const identitySchema = z.object({
  sub: z.string().min(1), documentId: z.string().min(1), workspaceId: z.string().min(1),
  role: z.enum(workspaceRoles), name: z.string().max(200),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#687ca0'),
  agentClientId: z.string().min(1).max(2048).optional(),
  applicationService: z.literal(true).optional(),
  companionHighlight: z.literal(true).optional(),
  companionWriter: z.literal(true).optional(),
  databaseDisplay: z.literal(true).optional(),
  scribaApproval: z.object({ exchangeId: z.uuid(), proposalId: z.uuid() }).optional(),
  exp: z.number(), iat: z.number(),
});

export interface Identity {
  userId: string; documentId: string; workspaceId: string;
  role: Role; name: string; color: string; expiresAt: number;
  agentClientId?: string;
  companionHighlight?: true; applicationService?: true; databaseDisplay?: true; companionWriter?: true;
  scribaApproval?: ScribaApproval;
}

export async function verifyToken(token: string, documentId: string): Promise<Identity> {
  const secret = process.env.COLLABORATION_SECRET;
  if (!secret || secret.length < 32) throw new ServiceError('configuration', 'COLLABORATION_SECRET requiere 32 caracteres.', 503);
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'], audience: 'amate-collab', maxTokenAge: '5m',
    });
    const claims = identitySchema.parse(payload);
    if (claims.documentId !== documentId || claims.exp - claims.iat > 300) throw new Error('Invalid claims');
    return {
      userId: claims.sub, documentId, workspaceId: claims.workspaceId,
      role: claims.role, name: claims.name, color: claims.color, expiresAt: claims.exp,
      ...(claims.applicationService && { applicationService: true as const }),
      ...(claims.companionHighlight && !claims.agentClientId && { companionHighlight: true as const }),
      ...(claims.companionWriter && !claims.agentClientId && !claims.scribaApproval && { companionWriter: true as const }),
      ...(claims.scribaApproval && { scribaApproval: claims.scribaApproval }),
      ...(claims.agentClientId ? { agentClientId: claims.agentClientId } : {}),
      ...(claims.databaseDisplay && !claims.agentClientId ? { databaseDisplay: true } : {}),
    };
  } catch { throw new ServiceError('unauthorized', 'La sesión de colaboración caducó o no es válida.', 401); }
}

const permissionInvalidationSchema = z.object({
  sub: z.string().min(1).max(200), workspaceId: z.string().min(1).max(200),
  iss: z.literal('amate-web'), aud: z.literal('amate-permissions'),
  iat: z.number().int(), exp: z.number().int(),
}).strict();

/** Dedicated server-to-server capability: it cannot authenticate a document session. */
export async function verifyPermissionInvalidationToken(token: string, workspaceId: string): Promise<{ userId: string }> {
  const secret = process.env.COLLABORATION_SECRET;
  if (!secret || secret.length < 32) throw new ServiceError('configuration', 'COLLABORATION_SECRET requiere 32 caracteres.', 503);
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'], audience: 'amate-permissions', issuer: 'amate-web', maxTokenAge: '60s',
    });
    const claims = permissionInvalidationSchema.parse(payload);
    if (claims.workspaceId !== workspaceId || claims.exp <= claims.iat || claims.exp - claims.iat > 60) throw new Error('Invalid claims');
    // A caller can have just removed its own membership. The dedicated signed
    // capability authorizes revalidation only; it never grants document access.
    return { userId: claims.sub };
  } catch { throw new ServiceError('unauthorized', 'La autorización de invalidación caducó o no es válida.', 401); }
}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The token identifies the caller; the database remains the permission authority. */
export async function authorize(identity: Identity, write = false, database: Database | Transaction = getDb(), lock = false) {
  if (identity.expiresAt <= Date.now() / 1000) throw new ServiceError('unauthorized', 'La sesión caducó.', 401);
  if (identity.scribaApproval && !await activeScribaApproval(database, identity.scribaApproval, identity.workspaceId, identity.documentId, identity.userId, lock)) throw new ServiceError('forbidden', 'La aprobación ya no está vigente.', 403);
  // Membership of the workspace, or a share on this page or one of its ancestors.
  // While persisting, the granting rows stay locked so revocation and deletion cannot race a write.
  const role = await resolveDocumentRole(database, { documentId: identity.documentId, workspaceId: identity.workspaceId, userId: identity.userId, pageOnly: true, allowScribaMemory: !identity.agentClientId && !identity.companionWriter }, lock);
  if (!role || !hasRole(role, write ? 'editor' : 'viewer')) {
    throw new ServiceError('forbidden', 'No tienes permiso para esta operación.', 403);
  }
  if (identity.agentClientId) {
    const permission = database.select({ disabled: oauthClient.disabled, scopes: oauthConsent.scopes, workspaceIds: oauthWorkspaceGrant.workspaceIds })
      .from(oauthClient)
      .innerJoin(oauthConsent, and(eq(oauthConsent.clientId, oauthClient.clientId), eq(oauthConsent.userId, identity.userId)))
      .innerJoin(oauthWorkspaceGrant, and(eq(oauthWorkspaceGrant.clientId, oauthClient.clientId), eq(oauthWorkspaceGrant.userId, identity.userId)))
      .where(eq(oauthClient.clientId, identity.agentClientId));
    const [grant] = await (lock ? permission.for('share') : permission);
    if (!grant || grant.disabled || !grant.workspaceIds.includes(identity.workspaceId) || !grant.scopes.includes(write ? 'documents:write' : 'documents:read')
        || (identity.applicationService && !grant.scopes.includes('documents:read'))) {
      throw new ServiceError('forbidden', 'La autorización del agente ya no es válida.', 403);
    }
  }
  return role;
}
