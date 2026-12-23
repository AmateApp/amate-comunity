import { createServer } from 'node:http';
import { once } from 'node:events';

// Exercise the actual S3 client, including signing, serialization and credential reuse.
export async function s3Files(prefix: string, accessKeyId: string) {
  const objects = new Map<string, Buffer>();
  let offline = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const key = url.pathname.slice('/test-bucket/'.length);
    const list = url.searchParams.get('prefix');
    if (offline || !req.headers.authorization?.includes('Credential=' + accessKeyId + '/') ||
        !url.pathname.startsWith('/test-bucket') || !(list ?? key).startsWith(prefix)) {
      res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
    } else if (req.method === 'GET' && list) {
      const matches = Array.from(objects.keys()).filter(name => name.startsWith(list));
      res.setHeader('Content-Type', 'application/xml');
      res.end('<ListBucketResult><IsTruncated>false</IsTruncated>' +
        matches.map(name => '<Contents><Key>' + name + '</Key></Contents>').join('') + '</ListBucketResult>');
    } else if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      objects.set(key, Buffer.concat(chunks));
      res.end();
    } else if (req.method === 'DELETE') {
      objects.delete(key);
      res.writeHead(204).end();
    } else res.writeHead(400).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  return {
    objects,
    endpoint: 'http://127.0.0.1:' + address.port,
    offline: (value: boolean) => { offline = value; },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}
