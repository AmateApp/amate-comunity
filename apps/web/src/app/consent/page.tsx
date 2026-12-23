import { oauthScopes } from '@/lib/mcp-policy';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { getAuth } from '@/lib/auth';
import { service } from '@/lib/service';
import { ConsentForm } from './consent-form';
export const dynamic = 'force-dynamic';
export default async function Consent({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const values = await searchParams;
  const query = new URLSearchParams();
  for (const [key,value] of Object.entries(values)) {
    if (typeof value === 'string') query.append(key,value);
    else if (Array.isArray(value)) for (const entry of value) query.append(key,entry);
  }
  const auth = getAuth();
  const { secret } = await auth.$context;
  if (!await verifyOAuthQueryParams(query.toString(),secret)) return <main className="p-10">Solicitud de autorización inválida o vencida.</main>;
  const session = await auth.api.getSession({headers:await headers()});
  if (!session) redirect(`/sign-in?${query.toString()}`);
  const clientId = query.get('client_id');
  const scopes = (query.get('scope') || '').split(' ').filter(Boolean);
  if (!clientId || scopes.some((scope)=>!oauthScopes.includes(scope))) return <main className="p-10">Permisos no admitidos.</main>;
  let requestedClaims: string[] = [];
  try {
    const claims = JSON.parse(query.get('claims') || '{}') as {userinfo?:Record<string,unknown>;id_token?:Record<string,unknown>};
    requestedClaims = [...new Set([...Object.keys(claims.userinfo || {}), ...Object.keys(claims.id_token || {})])];
  } catch { return <main className="p-10">Solicitud de atributos inválida.</main>; }
  const accessible = await service.listWorkspaces({userId:session.user.id});
  const workspaces = accessible.map(({ id, name }) => ({ id, name }));
  return <ConsentForm oauthQuery={query.toString()} clientId={clientId} scopes={scopes} requestedClaims={requestedClaims} workspaces={workspaces} />;
}
