import { createHash } from 'node:crypto';
import { get, list } from '@vercel/blob';
import { getObject, listObjects, putObject } from '@amate/storage/s3';
import { MAX_IMAGE_BYTES } from '../src/lib/image-policy';

const copy = process.argv.includes('--copy');
let cursor: string | undefined,
  matched = 0,
  missing = 0,
  copied = 0;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
do {
  const page = await list({ prefix: 'images/', cursor, limit: 1000 });
  for (const blob of page.blobs) {
    if (!blob.pathname.startsWith('images/') || blob.size > MAX_IMAGE_BYTES)
      throw new Error('Unexpected source object');
    const source = await get(blob.pathname, { access: 'private' });
    if (!source || source.statusCode !== 200) throw new Error('Unreadable source object');
    const bytes = new Uint8Array(await new Response(source.stream).arrayBuffer());
    if (bytes.length !== blob.size) throw new Error('Source length changed');
    const exists = (await listObjects(blob.pathname)).blobs.some((item) => item.pathname === blob.pathname);
    if (!exists) {
      missing++;
      if (!copy) continue;
      await putObject(blob.pathname, bytes, source.blob.contentType);
      copied++;
    }
    const target = await getObject(blob.pathname);
    if (
      !target ||
      target.blob.contentType !== source.blob.contentType ||
      digest(bytes) !== digest(new Uint8Array(await new Response(target.stream).arrayBuffer()))
    )
      throw new Error('Destination content or type differs from source');
    matched++;
  }
  cursor = page.hasMore ? page.cursor : undefined;
} while (cursor);
console.log(JSON.stringify({ verified: matched, missingAtStart: missing, copied }));
if (!copy && missing) process.exitCode = 1;
