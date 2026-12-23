import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { AppError } from '../errors';

const api = 'https://api.notion.com/v1/';
const version = '2026-03-11';
export const notionCallback = '/api/notion/oauth';
export const oauthAvailable = () => Boolean(process.env.NOTION_CLIENT_ID && process.env.NOTION_CLIENT_SECRET);
export const reconnect = () => new AppError('notion_auth', 'Vuelve a conectar tu espacio de Notion.', 409);
const unavailable = () => new AppError('notion_unavailable', 'Notion no respondió. Vuelve a intentarlo.', 503);

async function call(path: string, authorization: string, body?: unknown, signal?: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(api + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: authorization, 'Notion-Version': version, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
      cache: 'no-store', redirect: 'error',
    }).catch(() => { signal?.throwIfAborted(); throw unavailable(); });
    if (response.ok) return response.json() as Promise<unknown>;
    await response.body?.cancel();
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after') ?? 1);
      if (attempt === 0 && seconds >= 0 && seconds <= 60) {
        await delay(Math.max(100, seconds * 1000), undefined, { signal });
        continue;
      }
      throw new AppError('notion_limit', 'Notion alcanzó su límite de peticiones. Reintenta en unos minutos.', 429);
    }
    if (response.status === 401 || (path === 'oauth/token' && response.status === 400)) throw reconnect();
    if ([403, 404].includes(response.status))
      throw new AppError('notion_access', 'Comprueba que compartiste esta página con la conexión de Notion y que tiene permiso de lectura.', 403);
    throw unavailable();
  }
}

export async function exchangeToken(body: { grant_type: 'authorization_code'; code: string; redirect_uri: string } | { grant_type: 'refresh_token'; refresh_token: string }) {
  if (!oauthAvailable()) throw new AppError('notion_config', 'Falta configurar la conexión OAuth de Notion.', 503);
  const basic = Buffer.from(process.env.NOTION_CLIENT_ID + ':' + process.env.NOTION_CLIENT_SECRET).toString('base64');
  const response = await call('oauth/token', 'Basic ' + basic, body);
  return z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), workspace_id: z.uuid().optional(),
    workspace_name: z.string().nullish() }).parse(response);
}

export const withBearer = (token: string, path: string, body?: unknown, signal?: AbortSignal) =>
  call(path, 'Bearer ' + token, body, signal);

const pageSchema = z.object({
  object: z.literal('page'), id: z.uuid(), in_trash: z.boolean().optional(), archived: z.boolean().optional(),
  properties: z.record(z.string(), z.object({ type: z.string(), title: z.array(z.object({ plain_text: z.string() })).optional() })),
  parent: z.object({ page_id: z.uuid().optional() }),
});
function pageInfo(page: z.infer<typeof pageSchema>) {
  const title = Object.values(page.properties).find(p => p.type === 'title')?.title?.map(t => t.plain_text).join('') ?? '';
  return { id: page.id, title: title.trim().slice(0, 200), parentId: page.parent.page_id ?? null };
}
export type NotionPage = ReturnType<typeof pageInfo>;
function linkedPageId(query: string) {
  let candidate = query;
  if (query.startsWith('https://')) {
    let url: URL;
    try { url = new URL(query); } catch { return; }
    if (!/(^|\.)notion\.(so|site|com)$/i.test(url.hostname)) return;
    candidate = url.pathname.match(/([a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\/?$/i)?.[1] ?? '';
  }
  candidate = candidate.replace(/^([a-f\d]{8})([a-f\d]{4})([a-f\d]{4})([a-f\d]{4})([a-f\d]{12})$/i, '$1-$2-$3-$4-$5').toLowerCase();
  return z.uuid().safeParse(candidate).data;
}
export async function findPages(token: string, query: string, cursor?: string, signal?: AbortSignal) {
  const id = linkedPageId(query);
  if (id) {
    const page = pageSchema.parse(await withBearer(token, 'pages/' + id, undefined, signal));
    return { pages: page.in_trash || page.archived ? [] : [pageInfo(page)], nextCursor: null };
  }
  const data = await withBearer(token, 'search', { filter: { property: 'object', value: 'page' }, page_size: 60,
    ...(query && { query }), ...(cursor && { start_cursor: cursor }) }, signal);
  const list = z.object({ results: z.array(pageSchema), next_cursor: z.string().nullable() }).parse(data);
  return { pages: list.results.filter(p => !p.in_trash && !p.archived).map(pageInfo), nextCursor: list.next_cursor };
}

const markdownResult = z.object({ markdown: z.string(), truncated: z.boolean(), unknown_block_ids: z.array(z.uuid()) });
const incomplete = () => new AppError('notion_incomplete', 'Notion devolvió una página incompleta. Revisa el acceso a sus bloques y reintenta.', 422);
export const maxMarkdownBytes = 2 * 1024 * 1024;
export const tooLarge = () => new AppError('notion_size', 'La página supera el límite de 2 MiB de Amate.', 413);
export async function readPage(token: string, pageId: string, signal: AbortSignal) {
  let bytes = 0;
  const seen = new Set<string>();
  async function markdown(id: string): Promise<string> {
    if (seen.has(id)) throw incomplete();
    seen.add(id);
    const data = markdownResult.parse(await withBearer(token, 'pages/' + id + '/markdown?markdown_version=v2', undefined, signal));
    bytes += Buffer.byteLength(data.markdown);
    if (bytes > maxMarkdownBytes) throw tooLarge();
    if (!data.truncated && !data.unknown_block_ids.length) return data.markdown;
    if (!data.unknown_block_ids.length) throw incomplete();
    let full = data.markdown;
    for (const child of data.unknown_block_ids) {
      const marker = Array.from(full.matchAll(/<unknown\b[^>]*\/>/gi)).find(([tag]) => tag.replaceAll('-', '').toLowerCase().includes(child.replaceAll('-', '').toLowerCase()));
      if (!marker) throw incomplete();
      const subtree = await markdown(child);
      full = full.slice(0, marker.index) + subtree + full.slice(marker.index + marker[0].length);
    }
    return full;
  }
  const [page, content] = await Promise.all([
    withBearer(token, 'pages/' + pageId, undefined, signal).then(data => pageSchema.parse(data)), markdown(pageId),
  ]);
  if (page.in_trash || page.archived || page.id !== pageId) throw new AppError('notion_page', 'La página ya no está disponible en Notion.', 404);
  return { ...pageInfo(page), markdown: content };
}
