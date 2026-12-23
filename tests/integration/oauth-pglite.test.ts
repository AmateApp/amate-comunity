import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '../../packages/db/src/schema';
import { effectiveScopes } from '../../apps/web/src/lib/mcp-policy';
const webRequire=createRequire(new URL('../../apps/web/package.json',import.meta.url));
const {betterAuth}=await import(webRequire.resolve('better-auth'));
const {drizzleAdapter}=await import(webRequire.resolve('@better-auth/drizzle-adapter'));
const {jwt}=await import(webRequire.resolve('better-auth/plugins'));
const {mcp}=await import(webRequire.resolve('@better-auth/mcp'));
const {cimd}=await import(webRequire.resolve('@better-auth/cimd'));
const {fetchClientMetadataResource}=await import(webRequire.resolve('@better-auth/cimd/node'));
const appUrl='http://localhost:3000',mcpResource=`${appUrl}/mcp`;
const {createLocalJWKSet,jwtVerify}=await import(webRequire.resolve('jose'));
const database=new PGlite();
const db=drizzle(database,{schema});
// Fresh production plugins are required: CIMD mutates provider init state.
// The real handlers and PostgreSQL persistence execute without mocks.
let auth: ReturnType<typeof betterAuth>;
function makeAuth() {return betterAuth({baseURL:appUrl,basePath:'/api/auth',secret:'amate-isolated-integration-secret-32-chars-minimum',database:drizzleAdapter(db,{provider:'pg',schema}),emailAndPassword:{enabled:true,minPasswordLength:12},trustedOrigins:[appUrl],plugins:[jwt(),mcp({loginPage:'/sign-in',consentPage:'/consent',resource:mcpResource,scopes:['openid','profile','email','offline_access','documents:read','documents:write','documents:delete'],refreshTokenReuseInterval:0,allowDynamicClientRegistration:true,allowUnauthenticatedClientRegistration:true,clientRegistrationDefaultApplicationType:'infer'}),cimd({fetchClientMetadataResource,metadataProfile:'mcp-2026-07-28'})]});}
const cookies=new Map<string,string>();
async function call(path:string,body?:Record<string,unknown>,authenticated=false,form=false) {
  const headers=new Headers({Origin:new URL(appUrl).origin,Accept:'application/json'});
  if(authenticated) headers.set('Cookie',[...cookies].map(([key,value])=>`${key}=${value}`).join('; '));
  if(body) headers.set('Content-Type',form?'application/x-www-form-urlencoded':'application/json');
  const response=await auth.handler(new Request(new URL(path,appUrl),{method:body?'POST':'GET',headers,body:body?(form?new URLSearchParams(body as Record<string,string>).toString():JSON.stringify(body)):undefined}));
  if(authenticated) for(const cookie of response.headers.getSetCookie()) {
    const pair=cookie.split(';')[0],separator=pair.indexOf('=');cookies.set(pair.slice(0,separator),pair.slice(separator+1));
  }
  return response;
}
async function success(response:Response) {const data=await response.json();expect(response.ok,JSON.stringify(data)).toBe(true);return data;}
beforeAll(async()=>{await migrate(db,{migrationsFolder:fileURLToPath(new URL('../../packages/db/migrations/',import.meta.url))});auth=makeAuth();},60_000);
afterAll(async()=>{await database.close();});
describe('real OAuth provider with PostgreSQL WASM persistence',()=>{
  it('completes DCR, signed login, PKCE, JWT verification, refresh rotation and revocation',async()=>{
    const suffix=randomUUID(),email=`oauth-pglite-${suffix}@example.test`,password=`Integration-${suffix}!`;
    await success(await call('/api/auth/sign-up/email',{email,password,name:'Disposable OAuth user'}));
    const metadata=await success(await call('/api/auth/.well-known/oauth-authorization-server'));
    expect(metadata.issuer).toBe(`${appUrl}/api/auth`);
    expect(metadata.code_challenge_methods_supported).toContain('S256');
    const callback='http://127.0.0.1:9876/oauth/callback';
    const client=await success(await call(metadata.registration_endpoint,{client_name:'PGlite integration client',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],application_type:'native',scope:'documents:read documents:write offline_access'}));
    const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url'),state=randomUUID();
    const authorize=new URL(metadata.authorization_endpoint);
    authorize.search=new URLSearchParams({client_id:client.client_id,redirect_uri:callback,response_type:'code',scope:'documents:read documents:write offline_access',state,code_challenge:challenge,code_challenge_method:'S256',resource:mcpResource}).toString();
    const loginRedirect=await success(await call(authorize.toString()));
    const loginUrl=new URL(loginRedirect.url,appUrl);
    expect(loginUrl.pathname).toBe('/sign-in');expect(loginUrl.searchParams.has('sig')).toBe(true);
    const login=await success(await call('/api/auth/sign-in/email',{email,password,oauth_query:loginUrl.search.slice(1)},true));
    const consentUrl=new URL(login.url,appUrl);
    expect(consentUrl.pathname).toBe('/consent');expect(consentUrl.searchParams.get('client_id')).toBe(client.client_id);
    const tampered=new URL(consentUrl);tampered.searchParams.set('scope','documents:delete');
    const invalidConsent=await call('/api/auth/oauth2/consent',{accept:true,oauth_query:tampered.search.slice(1)},true);
    expect(invalidConsent.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(schema.oauthConsent)).toEqual([]);
    const consent=await success(await call('/api/auth/oauth2/consent',{accept:true,oauth_query:consentUrl.search.slice(1)},true));
    const returned=new URL(consent.url);expect(returned.origin).toBe(new URL(callback).origin);expect(returned.searchParams.get('state')).toBe(state);
    const code=returned.searchParams.get('code');expect(code).toBeTruthy();
    const tokenRequest={grant_type:'authorization_code',client_id:client.client_id,code:code!,redirect_uri:callback,code_verifier:verifier,resource:mcpResource};
    const token=await success(await call(metadata.token_endpoint,tokenRequest,false,true));
    expect(token.access_token).toBeTruthy();expect(token.refresh_token).toBeTruthy();
    const jwks=await success(await call('/api/auth/jwks'));
    const verified=await jwtVerify(token.access_token,createLocalJWKSet(jwks),{issuer:metadata.issuer,audience:mcpResource});
    expect(verified.payload.client_id).toBe(client.client_id);expect(verified.payload.scope).toContain('documents:write');
    const refreshed=await success(await call(metadata.token_endpoint,{grant_type:'refresh_token',client_id:client.client_id,refresh_token:token.refresh_token,resource:mcpResource},false,true));
    expect(refreshed.refresh_token).toBeTruthy();expect(refreshed.refresh_token).not.toBe(token.refresh_token);
    // Code replay revokes its token family, so check it after exercising refresh.
    expect((await call(metadata.token_endpoint,tokenRequest,false,true)).status).toBeGreaterThanOrEqual(400);
    const consents=await success(await call('/api/auth/oauth2/get-consents',undefined,true));
    const current=consents.find((consent:{clientId:string})=>consent.clientId===client.client_id);expect(current).toBeDefined();
    await success(await call('/api/auth/oauth2/update-consent',{id:current.id,update:{scopes:['documents:read']}},true));
    const updated=await db.select().from(schema.oauthConsent);
    expect(effectiveScopes(verified.payload.scope,updated[0].scopes)).toEqual(['documents:read']);
    const removed=await call('/api/auth/oauth2/delete-consent',{id:current.id},true);expect(removed.ok).toBe(true);
    expect(await db.select().from(schema.oauthConsent)).toEqual([]);expect(effectiveScopes(verified.payload.scope,undefined)).toEqual([]);
  },60_000);
});
