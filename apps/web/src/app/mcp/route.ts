import { requireMcpAuth } from '@better-auth/mcp';
import { createInsufficientScopeError } from 'better-auth/oauth2';
import { requestedToolName, missingMcpScopes, effectiveScopes } from '@/lib/mcp-policy';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { and, eq } from 'drizzle-orm';
import { getDb, schema } from '@amate/db';
import { appUrl, getAuth, mcpResource } from '@/lib/auth';
import { buildDocumentServer } from '@/lib/mcp-tools';
import { mcpWorkspaces } from '@/lib/usage/resources';
export const runtime = 'nodejs';
export const maxDuration = 120;
export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== new URL(appUrl).origin) {
    return Response.json({ error: 'Invalid origin' }, { status: 403 });
  }
  return requireMcpAuth(getAuth(), async (request, claims) => {
  if (typeof claims.sub !== 'string' || typeof claims.client_id !== 'string') return Response.json({error:'invalid_token'}, {status:401});
  const [grant] = await getDb().select().from(schema.oauthWorkspaceGrant).where(and(eq(schema.oauthWorkspaceGrant.userId, claims.sub), eq(schema.oauthWorkspaceGrant.clientId, claims.client_id))).limit(1);
  if (!grant) return Response.json({error:'Workspace consent required'}, {status:403});
  const [consent] = await getDb().select({id:schema.oauthConsent.id,scopes:schema.oauthConsent.scopes}).from(schema.oauthConsent).where(and(eq(schema.oauthConsent.userId,claims.sub),eq(schema.oauthConsent.clientId,claims.client_id))).limit(1);
  const [client] = await getDb().select({disabled:schema.oauthClient.disabled}).from(schema.oauthClient).where(eq(schema.oauthClient.clientId,claims.client_id)).limit(1);
  if (!consent || !client || client.disabled) return Response.json({error:'Authorization revoked'}, {status:403});
  const scopes = effectiveScopes(claims.scope,consent.scopes);
  const name = requestedToolName(await request.clone().json().catch(()=>null));
  const missing = missingMcpScopes(name, scopes);
  // A client may use the challenge verbatim when it reauthorizes. Keep its existing grants and include every dependency.
  if (missing.length) throw createInsufficientScopeError([...new Set([...scopes, ...missing])]);
  const userId = claims.sub;
  const agentClientId = claims.client_id;
  // Only the verified OAuth client identifies an agent; tool arguments never do.
  const allowedWorkspaceIds = await mcpWorkspaces(grant.workspaceIds);
  if (!allowedWorkspaceIds.length) return Response.json({error:'No authorized workspaces are available'}, {status:403});
  const handler = createMcpHandler(() => buildDocumentServer({userId,agentClientId,allowedWorkspaceIds}, scopes), {legacy:'stateless'});
  return handler.fetch(request);
}, { resource:mcpResource, challengeScopes:['documents:read'], jwksUrl: process.env.AMATE_MCP_JWKS_URL })(request);
}
