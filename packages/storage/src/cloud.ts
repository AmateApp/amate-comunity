import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand, GetPublicAccessBlockCommand, ListObjectsV2Command,
  PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';

export type CloudTarget = { bucket: string; region: string; workspaceId: string };

// Never inherit the credentials or the bucket of the installation's private
// object store. Only the operator can override the regional S3 endpoint.
export function cloudFiles(target: CloudTarget, credentials: { accessKeyId: string; secretAccessKey: string }) {
  const endpoint = process.env.AMATE_CLOUD_S3_ENDPOINT || undefined;
  const client = new S3Client({
    // The SDK annotates credentials with telemetry. Keep the persisted pair immutable.
    region: target.region, credentials: { ...credentials }, endpoint, forcePathStyle: !!endpoint,
    maxAttempts: 2, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = target.bucket;
  const root = 'amate/' + target.workspaceId + '/';
  const deadline = () => ({ abortSignal: AbortSignal.timeout(12000) });
  async function write(path: string, value: Uint8Array | string, type: string) {
    await client.send(new PutObjectCommand({ Bucket, Key: root + path, Body: value, ContentType: type }), deadline());
  }
  async function list(path: string) {
    const prefix = root + path;
    const result = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: cursor }), deadline());
      for (const item of page.Contents ?? []) {
        if (!item.Key?.startsWith(prefix)) throw new Error('Unexpected object prefix');
        result.add(item.Key.slice(root.length));
      }
      if (page.IsTruncated && (!page.NextContinuationToken || cursor === page.NextContinuationToken))
        throw new Error('Incomplete cloud listing');
      cursor = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (cursor);
    return result;
  }
  async function remove(path: string) {
    await client.send(new DeleteObjectCommand({ Bucket, Key: root + path }), deadline());
  }
  async function verify() {
    if (!endpoint) {
      const { PublicAccessBlockConfiguration: block } = await client.send(new GetPublicAccessBlockCommand({ Bucket }), deadline());
      if (!block?.BlockPublicAcls || !block.IgnorePublicAcls || !block.BlockPublicPolicy || !block.RestrictPublicBuckets)
        throw new Error('Private bucket required');
    }
    const key = '.check-' + randomUUID();
    await write(key, 'Amate', 'text/plain');
    try {
      if (!(await list(key)).has(key)) throw new Error('Unable to list test object');
    } finally {
      await remove(key);
    }
  }
  return { write, list, remove, verify, close: () => client.destroy() };
}
