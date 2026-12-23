import { mcpResourceScopes } from '@/lib/mcp-policy';
import { getAuth, appUrl, mcpResource } from '@/lib/auth';
export const runtime = 'nodejs';
export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join('/');
  const issuer = `${appUrl.replace(/\/$/, '')}/api/auth`;
  if (path === 'oauth-protected-resource' || path === 'oauth-protected-resource/mcp') {
    return Response.json({ resource: mcpResource, authorization_servers: [issuer], scopes_supported: mcpResourceScopes, bearer_methods_supported: ['header'] }, {headers:{'Access-Control-Allow-Origin':'*'}});
  }
  if (['oauth-authorization-server', 'oauth-authorization-server/api/auth', 'openid-configuration', 'openid-configuration/api/auth'].includes(path)) {
    const url = new URL(request.url);
    url.pathname = '/api/auth/.well-known/oauth-authorization-server';
    return getAuth().handler(new Request(url, request));
  }
  return new Response('Not found', { status: 404 });
}
