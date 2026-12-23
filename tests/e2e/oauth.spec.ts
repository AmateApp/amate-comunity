import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { registerTestAccount } from '../support/email-accounts';
import { authenticatorCode } from '../support/authenticator';
import type { AppReceipt, AppSnapshot, AppSource } from '../../packages/editor/src/application';
import { test, expect, request as apiRequest, type APIResponse, type Page, type Route } from '@playwright/test';
const webUrl=process.env.WEB_URL;
if (!webUrl) throw new Error('WEB_URL is required for the live OAuth/MCP test. Start Amate with its database migrated and set WEB_URL explicitly.');
const url=(path:string)=>new URL(path,webUrl).toString();

const origin=new URL(webUrl).origin;
// MCP 2026-07-28 carries protocol negotiation on every request.
const mcpMeta={
  'io.modelcontextprotocol/protocolVersion':'2026-07-28',
  'io.modelcontextprotocol/clientInfo':{name:'amate-e2e',version:'0.1.0'},
  'io.modelcontextprotocol/clientCapabilities':{},
};
// Required HTTP mirrors of each request body; these tools declare no x-mcp-header parameters.
function rpcHeaders(method:string,name?:string):Record<string,string> {
  return { 'MCP-Protocol-Version':'2026-07-28','Mcp-Method':method,Accept:'application/json, text/event-stream',...(name?{'Mcp-Name':name}:{}) };
}
type Rpc={result?:{tools?:{name:string}[];content?:{type:string;text?:string}[];[key:string]:unknown};error?:unknown};
async function rpcResult(response:APIResponse):Promise<Rpc> {
  const body=await response.text();
  expect(response.ok(),body).toBeTruthy();
  if(response.headers()['content-type']?.includes('text/event-stream')) {
    const messages=body.split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5).trim()) as Rpc);
    const result=messages.find(message=>message.result||message.error);
    expect(result,body).toBeDefined(); return result!;
  }
  return JSON.parse(body) as Rpc;
}

async function waitForColdConsentHydration(page:Page,authorizeUrl:string,selectedName:string,excludedName:string) {
  let releaseScripts:()=>void=()=>{};
  const scriptsReleased=new Promise<void>(resolve=>{releaseScripts=resolve;});
  let heldScripts=0;
  const continuations: Promise<void>[] = [];
  const nextScript=(candidate:URL)=>candidate.origin===origin&&candidate.pathname.startsWith('/_next/static/')&&candidate.pathname.endsWith('.js');
  const holdScript=async(route:Route)=>{
    heldScripts++;
    const continuation = scriptsReleased.then(() => route.continue());
    continuations.push(continuation);
    await continuation;
  };
  await page.route(nextScript,holdScript);
  try {
    // A fresh page performs a full SSR navigation. RSC/client navigation could
    // wait for a missing chunk before showing the form and miss this race.
    await page.goto(authorizeUrl,{waitUntil:'commit'});
    await expect(page).toHaveURL(/\/consent\?/);
    await expect(page.getByRole('heading',{name:'Autorizar acceso'})).toBeVisible();
    await expect.poll(()=>heldScripts).toBeGreaterThan(0);
    const workspaces=page.getByRole('group',{name:'Espacios permitidos'});
    await expect(workspaces).toHaveAttribute('disabled','');
    await expect(page.getByLabel(selectedName,{exact:true})).toBeDisabled();
    await expect(page.getByLabel(excludedName,{exact:true})).toBeDisabled();
    await expect(page.getByRole('button',{name:'Denegar',exact:true})).toBeDisabled();
    await expect(page.getByRole('button',{name:'Autorizar',exact:true})).toBeDisabled();
    // The browser must ignore even a native click while the React handler is
    // unavailable; selection cannot look checked while application state is empty.
    await page.getByLabel(selectedName,{exact:true}).evaluate(element=>(element as HTMLInputElement).click());
    await expect(page.getByLabel(selectedName,{exact:true})).not.toBeChecked();
  } finally {
    releaseScripts();
    await Promise.all(continuations);
    await page.unroute(nextScript,holdScript);
  }
  await expect(page.getByRole('group',{name:'Espacios permitidos'})).toBeEnabled();
  await expect(page.getByLabel(selectedName,{exact:true})).toBeEnabled();
}

test('OAuth PKCE binds MCP access to selected workspaces and revocation takes effect immediately',async({page,request})=>{
  test.setTimeout(120_000);
  const clientIp='203.0.113.210';
  await page.context().setExtraHTTPHeaders({'X-Forwarded-For':clientIp});
  const agent=await apiRequest.newContext({extraHTTPHeaders:{'X-Forwarded-For':clientIp}});
  let consentPage:Page|undefined;
  try {
  const suffix=randomUUID(); const email=`oauth-${suffix}@example.test`; const password=`Amate-oauth-${suffix}!`;
  await registerTestAccount(request,{name:'Agente temporal',email,password});
  const mfaHeaders={Origin:origin,'X-Forwarded-For':clientIp};
  const setup=await request.post(url('/api/auth/two-factor/enable'),{headers:mfaHeaders,data:{password}});
  expect(setup.ok()).toBeTruthy();
  const secret=new URL((await setup.json()).totpURI).searchParams.get('secret')!;
  const enrolled=await request.post(url('/api/auth/two-factor/verify-totp'),{headers:mfaHeaders,data:{code:authenticatorCode(secret)}});
  expect(enrolled.ok()).toBeTruthy();
  async function workspace(name:string) {
    const response=await request.post(url('/api/workspaces'),{headers:{Origin:origin,'X-Forwarded-For':clientIp},data:{name}});
    expect(response.ok(),await response.text()).toBeTruthy();return await response.json() as {id:string;name:string};
  }
  const selected=await workspace(`Permitido ${suffix}`);
  const excluded=await workspace(`Privado ${suffix}`);
  const unauthorized=await agent.post(url('/mcp'),{headers:rpcHeaders('tools/list'),data:{jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:mcpMeta}}});
  expect(unauthorized.status()).toBe(401);
  expect(unauthorized.headers()['www-authenticate']).toContain('resource_metadata');
  const resourceResponse=await agent.get(url('/.well-known/oauth-protected-resource/mcp'));
  expect(resourceResponse.ok()).toBeTruthy();
  const resource=await resourceResponse.json() as {resource:string;authorization_servers:string[];scopes_supported:string[]};
  expect(resource.resource).toBe(url('/mcp'));
  expect(resource.scopes_supported).toEqual(['documents:read','documents:write','documents:delete']);
  const issuer=new URL(resource.authorization_servers[0]);
  const discovery=new URL(`/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/,'')}`,issuer.origin);
  const metadataResponse=await agent.get(discovery.toString());
  expect(metadataResponse.ok(),await metadataResponse.text()).toBeTruthy();
  const metadata=await metadataResponse.json() as {registration_endpoint:string;authorization_endpoint:string;token_endpoint:string};
  expect(metadata.registration_endpoint).toBeTruthy();
  const callback='http://127.0.0.1:9876/oauth/callback';
  const registration=await agent.post(metadata.registration_endpoint,{data:{client_name:'Amate automated test',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope:'documents:read documents:write offline_access',application_type:'native'}});
  expect(registration.ok(),await registration.text()).toBeTruthy();
  const client=await registration.json() as {client_id:string};
  const verifier=randomBytes(32).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const state=randomUUID();
  const authorize=new URL(metadata.authorization_endpoint);
  authorize.search=new URLSearchParams({client_id:client.client_id,redirect_uri:callback,response_type:'code',scope:'documents:read documents:write offline_access',code_challenge:challenge,code_challenge_method:'S256',state,resource:resource.resource}).toString();
  await page.route(`${callback}**`,route=>route.fulfill({contentType:'text/plain',body:'OAuth callback received'}));
  await page.goto(authorize.toString());
  await expect(page).toHaveURL(/\/sign-in\?/);
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Iniciar sesión',exact:true}).click();
  await expect(page).toHaveURL(/\/two-factor\?/);
  expect(await (await page.request.get(url('/api/auth/get-session'))).json()).toBeNull();
  await page.getByRole('button', { name: 'Usar un código de recuperación' }).click();
  await page.getByRole('button', { name: 'Usar la aplicación de autenticación' }).click();
  await page.getByLabel('Código del autenticador').fill(authenticatorCode(secret));
  await page.getByRole('button',{name:'Verificar código',exact:true}).click();
  await expect(page).toHaveURL(/\/consent\?/);
  await expect(page.getByRole('heading', { name: 'Autorizar acceso' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: selected.name, exact: true })).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: excluded.name, exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Autorizar', exact: true })).toBeDisabled();
  consentPage=await page.context().newPage();
  await consentPage.context().route(`${callback}**`,route=>route.fulfill({contentType:'text/plain',body:'OAuth callback received'}));
  await waitForColdConsentHydration(consentPage,authorize.toString(),selected.name,excluded.name);
  await consentPage.getByLabel(selected.name,{exact:true}).check();
  await expect(consentPage.getByLabel(excluded.name,{exact:true})).not.toBeChecked();
  await expect(consentPage.getByRole('button',{name:'Autorizar',exact:true})).toBeEnabled();
  const callbackPagePromise = consentPage.context().waitForEvent('page');
  await consentPage.getByRole('button',{name:'Autorizar',exact:true}).click();
  const callbackPage = await callbackPagePromise;
  await expect(callbackPage).toHaveURL(new RegExp('127\\.0\\.0\\.1:9876/oauth/callback\\?'));
  await expect(consentPage.getByRole('heading', { name: 'Comprobando la conexión…' })).toBeVisible();
  await expect(consentPage.getByRole('button', { name: 'Autorizar', exact: true })).toHaveCount(0);
  const returned=new URL(callbackPage.url());
  expect(returned.searchParams.get('state')).toBe(state);
  expect(returned.searchParams.get('code')).toBeTruthy();
  const statusBody = { oauthQuery: new URL(consentPage.url()).search.slice(1), code: returned.searchParams.get('code')! };
  const pending = await request.post(url('/api/oauth/connection'), { headers: { Origin: origin }, data: statusBody });
  expect(pending.ok()).toBeTruthy();
  expect(await pending.json()).toEqual({ connected: false });
  const foreignStatus = await request.post(url('/api/oauth/connection'), { headers: { Origin: 'https://untrusted.example' }, data: statusBody });
  expect(foreignStatus.status()).toBe(403);
  const unsignedStatus = await request.post(url('/api/oauth/connection'), { headers: { Origin: origin }, data: { ...statusBody, oauthQuery: 'client_id=forged' } });
  expect(unsignedStatus.status()).toBe(400);
  const tokenResponse=await agent.post(metadata.token_endpoint,{form:{grant_type:'authorization_code',client_id:client.client_id,code:returned.searchParams.get('code')!,redirect_uri:callback,code_verifier:verifier,resource:resource.resource}});
  expect(tokenResponse.ok(),await tokenResponse.text()).toBeTruthy();
  const token=await tokenResponse.json() as {access_token:string;refresh_token?:string};
  expect(token.access_token).toBeTruthy();
  await expect(consentPage.getByRole('heading', { name: 'Tu asistente ya está conectado' })).toBeVisible();
  await expect(consentPage.getByText('La autorización se completó. Ya puedes cerrar esta página y volver a tu asistente.')).toBeVisible();
  await expect(consentPage.getByRole('link', { name: 'Reintentar entrega al asistente' })).toHaveCount(0);
  const wrongCode = await request.post(url('/api/oauth/connection'), { headers: { Origin: origin }, data: { ...statusBody, code: 'another-attempt' } });
  expect(await wrongCode.json()).toEqual({ connected: false });
  const anonymousStatus = await agent.post(url('/api/oauth/connection'), { headers: { Origin: origin }, data: statusBody });
  expect(anonymousStatus.status()).toBe(401);
  await consentPage.setViewportSize({ width: 390, height: 844 });
  expect(await consentPage.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await consentPage.screenshot({ path: test.info().outputPath('connected-mobile.png') });
  await callbackPage.close();
  const headers={Authorization:`Bearer ${token.access_token}`};
  const invoke=(name:string,args:Record<string,unknown>={})=>agent.post(url('/mcp'),{headers:{...headers,...rpcHeaders('tools/call',name)},data:{jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{_meta:mcpMeta,name,arguments:args}}});
  const toolList={jsonrpc:'2.0',id:randomUUID(),method:'tools/list',params:{_meta:mcpMeta}};
  const foreignOrigin=await agent.post(url('/mcp'),{headers:{...headers,...rpcHeaders('tools/list'),Origin:'https://untrusted.example'},data:toolList});
  expect(foreignOrigin.status()).toBe(403);
  const sameOrigin=await rpcResult(await agent.post(url('/mcp'),{headers:{...headers,...rpcHeaders('tools/list'),Origin:origin},data:toolList}));
  expect(sameOrigin.error).toBeUndefined();
  expect(sameOrigin.result?.tools?.some(tool => tool.name.includes('workflow'))).toBe(false);
  expect(sameOrigin.result?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining([
    'query_temporal_memory', 'create_highlight', 'list_document_highlights', 'update_highlight', 'delete_highlight',
    'read_application_pattern', 'create_application_draft', 'read_application_draft', 'update_application_draft', 'application_diagnostics',
  ]));
  expect(sameOrigin.result?.tools?.map(tool => tool.name)).not.toContain('publish_application');
  const tampered=await agent.post(url('/mcp'),{headers:{...rpcHeaders('tools/list'),Authorization:`Bearer ${token.access_token}tampered`},data:{jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:mcpMeta}}});
  expect(tampered.status()).toBe(401);
  const listed=await rpcResult(await invoke('list_workspaces'));
  expect(listed.error).toBeUndefined();
  const workspaces=JSON.parse(listed.result!.content![0].text!) as {id:string}[];
  expect(workspaces.map(workspace=>workspace.id)).toEqual([selected.id]);
  type DocumentResult={id:string;kind:'page'|'folder';parentId:string|null;markdown:string;sections:unknown[];revision:string;metadataRevision:number};
  async function documentTool<T>(name:string,args:Record<string,unknown>):Promise<T> {
    const rpc=await rpcResult(await invoke(name,args));
    expect(rpc.error).toBeUndefined();
    expect(rpc.result?.isError).not.toBe(true);
    const text=rpc.result!.content!.find(item=>item.type==='text')!.text!;
    return JSON.parse(text) as T;
  }
  async function rejectedDocumentTool(name:string,args:Record<string,unknown>,code:string) {
    const rpc=await rpcResult(await invoke(name,args));
    expect(rpc.error).toBeUndefined();
    expect(rpc.result).toMatchObject({isError:true});
    expect(JSON.parse(rpc.result!.content!.find(item=>item.type==='text')!.text!)).toMatchObject({code});
  }
  const folder=await documentTool<DocumentResult>('create_document',{workspaceId:selected.id,title:'Carpeta MCP',kind:'folder'});
  const subfolder=await documentTool<DocumentResult>('create_document',{workspaceId:selected.id,parentId:folder.id,title:'Subcarpeta MCP',kind:'folder',navigationLabel:{text:'🧩',color:'#b9d8ff'}});
  const markdown='# Página MCP\n\nContenido conservado dentro de una carpeta.';
  const document=await documentTool<DocumentResult>('create_document',{workspaceId:selected.id,title:'Página MCP',markdown});
  expect(folder).toMatchObject({kind:'folder',markdown:'',sections:[],revision:'0',metadataRevision:0});
  expect(subfolder).toMatchObject({kind:'folder',parentId:folder.id,markdown:'',sections:[]});
  expect(document).toMatchObject({kind:'page',metadataRevision:0});
  const documents=await documentTool<{id:string;kind:string;parentId:string|null}[]>('list_documents',{workspaceId:selected.id});
  expect(documents).toEqual(expect.arrayContaining([
    expect.objectContaining({id:folder.id,kind:'folder',parentId:null}),
    expect.objectContaining({id:subfolder.id,kind:'folder',parentId:folder.id,navigationLabel:{text:'🧩',color:'#b9d8ff'}}),
    expect.objectContaining({id:document.id,kind:'page',parentId:null}),
  ]));
  const temporalURL = '/api/documents/' + document.id + '/temporal';
  const temporalSource = await (await page.request.get(url(temporalURL + '/source'))).json();
  const { blockId, blockHash, text: quote } = temporalSource.paragraphs[0];
  const confirmation = await page.request.post(url(temporalURL), { headers: { Origin: origin }, data: {
    kind: 'set', name: 'Archivo', value: 'Conservado', validFrom: '2025-01-01', expectedTopicRevision: 0, operationId: randomUUID(),
    blockId, blockHash, expectedContentRevision: temporalSource.revision, quote, quoteStart: 0,
  } });
  expect(confirmation.ok()).toBe(true);
  const temporalEvent = await confirmation.json();
  const labelUpdate = { id: subfolder.id, navigationLabel: { text: 'API', color: '#c3edd8' }, expectedRevision: 0, operationId: randomUUID() };
  const labelResult = await documentTool('set_navigation_label', labelUpdate);
  expect(labelResult).toMatchObject({ navigationLabel: labelUpdate.navigationLabel, metadataRevision: 1 });
  expect(await documentTool('set_navigation_label', labelUpdate)).toEqual(labelResult);
  const folderRead=await documentTool<DocumentResult>('read_document',{id:folder.id});
  expect(folderRead).toMatchObject({kind:'folder',markdown:'',sections:[],revision:String(folderRead.metadataRevision)});
  await rejectedDocumentTool('edit_document',{id:folder.id,expectedRevision:folderRead.revision,markdown:'# No es una página',operationId:randomUUID()},'folder_content');
  await rejectedDocumentTool('create_document',{workspaceId:selected.id,title:'Carpeta con Markdown inválido',kind:'folder',markdown:''},'folder_content');
  const move=await documentTool<{revision:number;kind:string;parentId:string}>('move_document',{id:document.id,parentId:subfolder.id,expectedRevision:document.metadataRevision,operationId:randomUUID()});
  expect(move).toMatchObject({revision:1,kind:'page',parentId:subfolder.id});
  const movedRead=await documentTool<DocumentResult>('read_document',{id:document.id});
  expect(movedRead).toMatchObject({kind:'page',parentId:subfolder.id,metadataRevision:1});
  expect(movedRead.markdown).toContain('Contenido conservado dentro de una carpeta.');
  await page.goto(url('/app?workspace=' + selected.id + '&document=' + document.id));
  expect(await documentTool('query_temporal_memory', { workspaceId: selected.id, query: 'archivo', folderId: folder.id }))
    .toMatchObject({ results: [{ documentId: document.id, entries: [{ eventId: temporalEvent.eventId, quote, value: 'Conservado' }] }] });
  await page.locator('.ink-filter').click();
  await page.locator('.ink-presets').getByRole('button', { name: 'Todos' }).click();
  await page.keyboard.press('Escape');
  const ink = { documentId: document.id, color: '#9FCBE3', selector: { exact: 'Contenido conservado' },
    expectedContentRevision: movedRead.revision, operationId: randomUUID() };
  const createdMark = await documentTool<{ highlightId: string }>('create_highlight', ink);
  await expect(page.locator('.amate-ink')).toHaveText(ink.selector.exact);
  expect(await documentTool('create_highlight', ink)).toEqual(createdMark);
  expect(await documentTool('list_document_highlights', { documentId: document.id })).toMatchObject({
    items: [{ author: { kind: 'agent', source: 'oauth', clientId: client.client_id }, annotationRevision: 1 }],
  });
  const target = { documentId: document.id, highlightId: createdMark.highlightId };
  const spoof = await page.request.post(url('/api/documents/' + document.id + '/highlights'), {
    headers: { Origin: origin }, data: { action: 'delete', highlightId: target.highlightId, operationId: randomUUID(), expectedAnnotationRevision: 1 },
  });
  expect(spoof.status()).toBe(403);
  await documentTool('update_highlight', { ...target, expectedAnnotationRevision: 1, operationId: randomUUID(), color: '#C9B8E8' });
  await documentTool('delete_highlight', { ...target, expectedAnnotationRevision: 2, operationId: randomUUID() });
  await expect(page.locator('.amate-ink')).toHaveCount(0);
  const pattern = await documentTool<AppSource>('read_application_pattern', { pattern: 'calculator', language: 'es' });
  const source = { ...pattern, title: 'Calculadora MCP' };
  const createApp = { id: document.id, expectedRevision: movedRead.revision, operationId: randomUUID(), source };
  const app = await documentTool<AppReceipt>('create_application_draft', createApp);
  expect(app.versionId).toEqual(expect.any(String));
  expect(await documentTool('create_application_draft', createApp)).toEqual(app);
  const withApp = await documentTool<DocumentResult>('read_document', { id: document.id });
  expect(withApp.revision).toBe(app.revision);
  expect(withApp.markdown.match(/```amate-app/g)).toHaveLength(1);
  expect(withApp.markdown).toContain(app.applicationId);
  expect(withApp.markdown).toContain('Contenido conservado dentro de una carpeta.');
  const appTarget = { id: document.id, applicationId: app.applicationId };
  expect(await documentTool<AppSnapshot>('read_application_draft', appTarget)).toMatchObject({ draftId: app.draftId, blockId: app.blockId, source });
  const updateApp = { ...appTarget, expectedDraft: app.draftId, operationId: randomUUID(), source: { ...source, title: 'Calculadora actualizada' } };
  const updatedApp = await documentTool<AppReceipt>('update_application_draft', updateApp);
  expect(updatedApp.draftId).not.toBe(app.draftId);
  const savedPage = await documentTool<DocumentResult>('read_document', { id:document.id });
  expect(savedPage.revision).toBe(updatedApp.revision);
  expect(savedPage.markdown).toContain(updatedApp.versionId!);
  expect(savedPage.markdown).toContain(updateApp.source.title);
  expect(await documentTool('update_application_draft', updateApp)).toEqual(updatedApp);
  await rejectedDocumentTool('update_application_draft', { ...updateApp, operationId: randomUUID() }, 'conflict');
  expect(await documentTool('application_diagnostics', appTarget)).toMatchObject({ draftId: updatedApp.draftId, compilerMessages: null });
  await rejectedDocumentTool('create_document',{workspaceId:excluded.id,title:'Fuera del consentimiento',kind:'folder'},'not_found');
  const excludedFolderResponse=await request.post(url('/api/documents'),{headers:{Origin:origin,'X-Forwarded-For':clientIp},data:{workspaceId:excluded.id,title:'Carpeta privada excluida',kind:'folder'}});
  expect(excludedFolderResponse.ok()).toBeTruthy();
  const excludedFolder=await excludedFolderResponse.json() as {id:string};
  await rejectedDocumentTool('read_document',{id:excludedFolder.id},'not_found');
  await rejectedDocumentTool('create_application_draft', { ...createApp, id: excludedFolder.id, operationId: randomUUID() }, 'not_found');
  // The official SDK also negotiates 2025 clients on this endpoint without
  // server-side sessions; authentication and workspace grants are identical.
  const legacyHeaders={...headers,Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'};
  const legacyRpc=(method:string,params:Record<string,unknown>={})=>agent.post(url('/mcp'),{headers:legacyHeaders,data:{jsonrpc:'2.0',id:randomUUID(),method,params}});
  const initializeResponse=await legacyRpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'amate-e2e-legacy',version:'0.1.0'}});
  expect(initializeResponse.headers()['mcp-session-id']).toBeUndefined();
  const initialized=await rpcResult(initializeResponse);
  expect(initialized.result?.protocolVersion).toBe('2025-11-25');
  expect(initialized.result?.serverInfo).toMatchObject({name:'amate'});
  const ready=await agent.post(url('/mcp'),{headers:legacyHeaders,data:{jsonrpc:'2.0',method:'notifications/initialized'}});
  expect(ready.status()).toBe(202);
  const legacyTools=await rpcResult(await legacyRpc('tools/list'));
  expect(legacyTools.result?.tools).toEqual(expect.arrayContaining([expect.objectContaining({name:'list_workspaces'}),expect.objectContaining({name:'edit_section'})]));
  const legacyWorkspaces=await rpcResult(await legacyRpc('tools/call',{name:'list_workspaces',arguments:{}}));
  expect(JSON.parse(legacyWorkspaces.result!.content![0].text!)).toEqual(workspaces);
  const legacyForbidden=await rpcResult(await legacyRpc('tools/call',{name:'list_documents',arguments:{workspaceId:excluded.id}}));
  expect(legacyForbidden.result).toMatchObject({isError:true});

  const forbidden=await rpcResult(await invoke('list_documents',{workspaceId:excluded.id}));
  expect(forbidden.result).toMatchObject({isError:true});
  const noDelete=await invoke('delete_document',{id:randomUUID(),expectedRevision:0,operationId:randomUUID()});
  expect(noDelete.status()).toBe(403);
  expect(noDelete.headers()['www-authenticate']).toContain('documents:delete');
  const consentsResponse=await request.get(url('/api/auth/oauth2/get-consents'));
  expect(consentsResponse.ok()).toBeTruthy();
  const consents=await consentsResponse.json() as {id:string;clientId:string}[];
  const consent=consents.find(consent=>consent.clientId===client.client_id);
  expect(consent).toBeDefined();
  const revoked=await request.post(url('/api/auth/oauth2/delete-consent'),{headers:{Origin:origin,'X-Forwarded-For':clientIp},data:{id:consent!.id}});
  expect(revoked.ok(),await revoked.text()).toBeTruthy();
  expect((await invoke('create_highlight', ink)).status()).toBe(403);
  expect((await invoke('query_temporal_memory', { workspaceId: selected.id, documentId: document.id })).status()).toBe(403);
  expect((await invoke('list_document_highlights', { documentId: document.id })).status()).toBe(403);
  expect((await invoke('list_workspaces')).status()).toBe(403);
  expect((await legacyRpc('tools/call',{name:'list_workspaces',arguments:{}})).status()).toBe(403);
  } finally { await consentPage?.close(); await agent.dispose(); }
});
