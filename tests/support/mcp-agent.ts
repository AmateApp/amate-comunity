import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from '@playwright/test';

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Agent fixtures require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
type Workspace = { id: string; name: string };
type Rpc = { result?: { content?: { type: string; text?: string }[]; isError?: boolean }; error?: unknown };
async function api<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(url(path));
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

export async function rpcResult(response: APIResponse): Promise<Rpc> {
  const body = await response.text();
  expect(response.ok(), body).toBeTruthy();
  if (!response.headers()['content-type']?.includes('text/event-stream')) return JSON.parse(body) as Rpc;
  const messages = body.split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5).trim()) as Rpc);
  const result = messages.find(message => message.result || message.error);
  expect(result, body).toBeDefined();
  return result!;
}

// Each agent obtains its own real, consented OAuth client. Its display name is
// resolved by the MCP server, independently of clientInfo and tool arguments.
export async function authorizeAgent(context: BrowserContext, transport: APIRequestContext, workspace: Workspace, name: string, address: number,
  options: { requestedScopes?: string[]; registeredScopes?: string[]; clientId?: string } = {}) {
  const resource = await api<{ resource: string; authorization_servers: string[] }>(transport, '/.well-known/oauth-protected-resource/mcp');
  const issuer = new URL(resource.authorization_servers[0]);
  const discovery = new URL(`/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/, '')}`, issuer.origin);
  const metadataResponse = await transport.get(discovery.toString());
  expect(metadataResponse.ok(), await metadataResponse.text()).toBeTruthy();
  const metadata = await metadataResponse.json() as { registration_endpoint: string; authorization_endpoint: string; token_endpoint: string };
  const scope = options.requestedScopes?.join(' ') ?? 'documents:read documents:write offline_access';
  const callback = 'http://127.0.0.1:9876/block-editors/callback';
  const logoUrl = 'https://avatars.example.test/codex.png';
  if (name === 'Codex') await context.route(logoUrl, route => route.fulfill({ path: 'apps/web/public/brand/icon-192.png', contentType: 'image/png' }));
  let clientId = options.clientId;
  if (!clientId) {
    const registration = await transport.post(metadata.registration_endpoint, { headers: { 'X-Forwarded-For': `198.51.100.${address}` }, data: {
      client_name: name, ...(name === 'Codex' ? { logo_uri: logoUrl } : {}), redirect_uris: [callback], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      scope: options.registeredScopes?.join(' ') ?? scope, application_type: 'native',
    } });
    expect(registration.ok(), await registration.text()).toBeTruthy();
    clientId = (await registration.json() as { client_id: string }).client_id;
  }
  const verifier = randomBytes(32).toString('base64url');
  const state = randomUUID();
  const authorize = new URL(metadata.authorization_endpoint);
  authorize.search = new URLSearchParams({
    client_id: clientId, redirect_uri: callback, response_type: 'code',
    scope,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state, resource: resource.resource,
  }).toString();
  const consent = await context.newPage();
  await context.route(`${callback}**`, route => route.fulfill({ contentType: 'text/plain', body: 'OAuth callback received' }));
  let returnedPage: Page | undefined;
  try {
    await consent.goto(authorize.toString());
    await expect(consent).toHaveURL(/\/consent\?/);
    await expect(consent.getByLabel(workspace.name, { exact: true })).toBeEnabled();
    await consent.getByLabel(workspace.name, { exact: true }).check();
    const callbackPromise = context.waitForEvent('page');
    await consent.getByRole('button', { name: 'Autorizar', exact: true }).click();
    returnedPage = await callbackPromise;
    await expect(returnedPage).toHaveURL(/127\.0\.0\.1:9876\/block-editors\/callback\?/);
    const returned = new URL(returnedPage.url());
    expect(returned.searchParams.get('state')).toBe(state);
    const code = returned.searchParams.get('code');
    expect(code).toBeTruthy();
    const response = await transport.post(metadata.token_endpoint, { form: {
      grant_type: 'authorization_code', client_id: clientId, code: code!,
      redirect_uri: callback, code_verifier: verifier, resource: resource.resource,
    } });
    expect(response.ok(), await response.text()).toBeTruthy();
    const token = await response.json() as { access_token: string };
    expect(token.access_token).toBeTruthy();
    function call(toolName: string, args: Record<string, unknown>) {
      return transport.post(url('/mcp'), {
        headers: {
          Authorization: `Bearer ${token.access_token}`, Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': toolName,
        },
        data: { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'Untrusted display name', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
          name: toolName, arguments: args,
        }},
      });
    }
    return {
      clientId, call,
      async tool<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
        const rpc = await rpcResult(await call(toolName, args));
        expect(rpc.error).toBeUndefined();
        expect(rpc.result?.isError).not.toBe(true);
        const content = rpc.result?.content?.find(item => item.type === 'text')?.text;
        expect(content).toBeTruthy();
        return JSON.parse(content!) as T;
      },
    };
  } finally {
    await returnedPage?.close();
    await consent.close();
    await context.unroute(`${callback}**`);
  }
}
