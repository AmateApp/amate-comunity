import { z } from 'zod';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { getDb, schema } from '@amate/db';
import { getAuth, appUrl } from '@/lib/auth';
import { service } from '@/lib/service';
import { mcpWorkspaces } from '@/lib/usage/resources';
import { oauthScopes, tokenScopes } from '@/lib/mcp-policy';
export const runtime = 'nodejs';
const bodySchema = z.object({oauthQuery:z.string().min(1).max(20000),accept:z.boolean(),workspaceIds:z.array(z.string().min(1).max(200)).max(1000)});
export async function POST(request:Request) {
  if (request.headers.get('origin') !== new URL(appUrl).origin) return Response.json({error:'Origen no permitido'},{status:403});
  const auth = getAuth();
  const session = await auth.api.getSession({headers:request.headers});
  if (!session) return Response.json({error:'Inicia sesión'},{status:401});
  const parsed = bodySchema.safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return Response.json({error:'Solicitud inválida'},{status:400});
  const {oauthQuery,accept,workspaceIds} = parsed.data;
  const {secret} = await auth.$context;
  if (!await verifyOAuthQueryParams(oauthQuery,secret)) return Response.json({error:'Solicitud inválida o vencida'},{status:400});
  const query = new URLSearchParams(oauthQuery);
  const clientId = query.get('client_id');
  if (!clientId) return Response.json({error:'Cliente no válido'},{status:400});
  const requested = tokenScopes(query.get('scope'));
  let granted: string[] = [];
  if (accept) {
    if (requested.some(scope => !oauthScopes.includes(scope))) return Response.json({error:'Selecciona permisos válidos para este asistente.'},{status:400});
    const workspaces = await service.listWorkspaces({userId:session.user.id});
    const allowed = new Set(await mcpWorkspaces(workspaces.map(workspace=>workspace.id)));
    granted = [...new Set(workspaceIds)];
    if (!granted.length || granted.some(id=>!allowed.has(id))) return Response.json({error:'Espacios no permitidos'},{status:403});
  }
  const internalHeaders = new Headers(request.headers);
  internalHeaders.set('Content-Type','application/json');
  internalHeaders.set('Accept','application/json');
  internalHeaders.delete('content-length');
  const response = await auth.handler(new Request(`${appUrl}/api/auth/oauth2/consent`,{method:'POST',headers:internalHeaders,body:JSON.stringify({accept,oauth_query:oauthQuery})}));
  const payload = await response.json();
  if (accept && response.ok && typeof payload.url === 'string' && new URL(payload.url,appUrl).searchParams.has('code')) {
    await getDb().insert(schema.oauthWorkspaceGrant).values({id:crypto.randomUUID(),userId:session.user.id,clientId,workspaceIds:granted}).onConflictDoUpdate({target:[schema.oauthWorkspaceGrant.userId,schema.oauthWorkspaceGrant.clientId],set:{workspaceIds:granted,updatedAt:new Date()}});
  }
  const forwardedHeaders = new Headers({'Cache-Control':'no-store'});
  for (const cookie of response.headers.getSetCookie()) forwardedHeaders.append('Set-Cookie',cookie);
  return Response.json(payload,{status:response.status,headers:forwardedHeaders});
}
