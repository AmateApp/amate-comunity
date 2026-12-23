import { createServer } from 'node:http';
/** Owned loopback Blob API. Exercises the real SDK without using any storage quota. */
export async function createBlobApi(port = 8030, maxPageSize = 1000) {
  const files = new Map<string, { bytes: Buffer; type: string }>();
  const server = createServer(async (request, response) => {
    const json = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    try {
      const url = new URL(request.url!, 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/health') return json(200, { ready: true });
      if (request.headers.authorization !== 'Bearer vercel_blob_rw_brandingtest_disposable') return json(401, { error: { code: 'forbidden', message: 'Disposable token required' } });
      if (url.pathname.startsWith('/objects/')) {
        const file = files.get(decodeURIComponent(url.pathname.slice('/objects/'.length)));
        if (!file) return json(404, {});
        response.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.bytes.length }); return response.end(file.bytes);
      }
      if (request.method === 'PUT' && url.pathname === '/blob/') {
        const pathname = url.searchParams.get('pathname')!;
        if (!/^images\/[a-f0-9-]{36}\//.test(pathname)) return json(400, {});
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) { size += chunk.length; if (size > 5 * 1024 * 1024) { request.destroy(); return; } chunks.push(Buffer.from(chunk)); }
        const type = String(request.headers['x-content-type'] ?? 'image/png');
        files.set(pathname, { bytes: Buffer.concat(chunks), type });
        return json(200, { url: `https://brandingtest.private.blob.vercel-storage.com/${pathname}`, pathname, contentType: type, contentDisposition: 'inline', etag: 'test-etag' });
      }
      if (request.method === 'POST' && url.pathname === '/blob/delete') {
        const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const { urls } = JSON.parse(Buffer.concat(chunks).toString()) as { urls: string[] };
        urls.forEach(path => files.delete(path)); return json(200, {});
      }
      if (request.method === 'GET' && url.pathname === '/blob') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const after = url.searchParams.get('cursor') ?? '';
        const paths = [...files.keys()].filter(path => path.startsWith(prefix) && path > after).sort();
        const entries = paths.slice(0, Math.min(maxPageSize, Number(url.searchParams.get('limit') ?? 1000)));
        return json(200, { blobs: entries.map(pathname => ({ pathname, url: `https://brandingtest.private.blob.vercel-storage.com/${pathname}`,
          size: files.get(pathname)!.bytes.length, uploadedAt: new Date().toISOString() })), hasMore: paths.length > entries.length, cursor: entries.at(-1) });
      }
      json(404, {});
    } catch { json(500, { error: { code: 'test_storage_error' } }); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing test Blob address');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
export function configureBlobTestEnv(url: string) {
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Blob test API must be loopback');
  delete process.env.VERCEL_OIDC_TOKEN; delete process.env.BLOB_STORE_ID;
  process.env.BLOB_TEST_URL = url;
  process.env.VERCEL_BLOB_API_URL = `${url}/blob`;
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_brandingtest_disposable';
  const preload = new URL('./blob-test-transport.mjs', import.meta.url).pathname;
  if (!process.env.NODE_OPTIONS?.includes(preload)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`.trim();
}
